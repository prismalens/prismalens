// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../clock.js";
import type { PromptPart } from "../runner/acp-client.js";
import type { MidTurnPort, SteerLine } from "./investigate.js";

/**
 * A message that enters a turn while the agent works. An agent cuts off the words it writes for one,
 * and Claude Code a file edit too, so the turn says when a message may go in.
 */

/** What one of Claude Code's own messages tells about the messages it holds and what it still runs. */
export type ClaudeSignal =
	/** A model request starts, and carries these messages. */
	| { kind: "serving"; ids: string[] }
	/** What became of one message; `cancelled` before `started` means the model never got it. */
	| { kind: "message"; id: string; state: string }
	/** Everything that runs in the background now. */
	| { kind: "background"; ids: string[] }
	| { kind: "session"; state: string };

/** The raw messages {@link claudeSignal} reads, as claude-agent-acp's `emitRawSDKMessages` names them. */
export const CLAUDE_SIGNALS = [
	{ type: "system", subtype: "status" },
	{ type: "command_lifecycle" },
	{ type: "system", subtype: "background_tasks_changed" },
	{ type: "system", subtype: "session_state_changed" },
] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

const strings = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

/** The signal a `_claude/sdkMessage` notification carries, or null for any other message. */
export function claudeSignal(params: unknown): ClaudeSignal | null {
	const m =
		isRecord(params) && isRecord(params.message) ? params.message : null;
	if (!m) return null;
	if (m.type === "command_lifecycle")
		return typeof m.command_uuid === "string" && typeof m.state === "string"
			? { kind: "message", id: m.command_uuid, state: m.state }
			: null;
	if (m.type !== "system") return null;
	switch (m.subtype) {
		case "status":
			return m.status === "requesting"
				? { kind: "serving", ids: strings(m.user_message_uuids) }
				: null;
		case "background_tasks_changed":
			return {
				kind: "background",
				ids: strings(
					(Array.isArray(m.tasks) ? m.tasks : [])
						.filter((t) => isRecord(t) && !t.ambient)
						.map((t) => t.task_id),
				),
			};
		case "session_state_changed":
			return typeof m.state === "string"
				? { kind: "session", state: m.state }
				: null;
		default:
			return null;
	}
}

/** How long the agent must have said nothing new while its tools run. */
export const QUIET_MS = 500;

const OVER = new Set(["completed", "failed", "cancelled"]);

/** Says when a message may enter the turn under way without cutting off what the agent is doing. */
export class MidTurnGate {
	/** The main session's open tool calls, each with whether a message leaves it running. */
	private readonly open = new Map<string, boolean>();

	/** `keeps`: whether a tool of this name goes on when a message comes in; "" when the agent names none. */
	constructor(private readonly keeps: (tool: string) => boolean) {}

	/** An update of the main session; a sub-agent's own must not come here. True when the agent said something new. */
	note(update: Record<string, unknown>): boolean {
		const { sessionUpdate, toolCallId: id } = update;
		if (
			sessionUpdate === "agent_message_chunk" ||
			sessionUpdate === "agent_thought_chunk"
		)
			return true;
		if (sessionUpdate !== "tool_call" && sessionUpdate !== "tool_call_update")
			return false;
		if (typeof id !== "string") return false;
		if (typeof update.status === "string" && OVER.has(update.status)) {
			this.open.delete(id);
			// What follows a result is the agent's next words.
			return true;
		}
		const tool = toolNameOf(update);
		if (sessionUpdate === "tool_call")
			this.open.set(id, this.keeps(tool ?? ""));
		else if (tool !== null && this.open.has(id))
			this.open.set(id, this.keeps(tool));
		return sessionUpdate === "tool_call" || update.rawInput !== undefined;
	}

	/** A turn is over: nothing of it is open. */
	reset(): void {
		this.open.clear();
	}

	/** How many of its tools run. */
	get running(): number {
		return this.open.size;
	}

	/** A message cuts none of the tools that run, and one does run. */
	get clear(): boolean {
		return this.open.size > 0 && ![...this.open.values()].includes(false);
	}
}

function toolNameOf(update: Record<string, unknown>): string | null {
	const meta = isRecord(update._meta) ? update._meta.claudeCode : null;
	return isRecord(meta) && typeof meta.toolName === "string"
		? meta.toolName
		: null;
}

/** How long the agent has, once a turn is over, to say what became of a message it was given. */
const FATE_MS = 5_000;
/** The agent names a message this soon after it took it. */
const NAMED_MS = 2_000;
/** How long the session stays open after the last command it was kept for: the agent goes on by itself within a second. */
const FOLLOW_UP_MS = 10_000;

/** A message to record; `wentOn`: its agent went on after it, which is all that agent can tell. */
export type JoinedLine = SteerLine & { wentOn?: true };

interface OnItsWay {
	line: SteerLine & { id: string };
	/** The agent's own id for it, once it said so. */
	named: string | null;
	fate: "open" | "read" | "went-on" | "unused";
	/** It answered that the turn has it. */
	took: boolean;
	/** The agent took it, and what it was doing then is over: what it says next comes from a request that held it. */
	due: boolean;
	/** The id of the agent's words when it went in. */
	after: string | null;
	changed: () => void;
}

/** One turn at a time, the messages that enter it, each after the last one's fate or name is known. */
export class MidTurn {
	private readonly gate: MidTurnGate;
	private readonly unasked: () => void;
	private turnId: number | null = null;
	private asked = false;
	private timer: ReturnType<typeof clock.setTimeout> | null = null;
	private going: Promise<void> | null = null;
	private taken: OnItsWay[] = [];
	/** What the agent said it won't use, on its way back to the line. */
	private returning: Promise<void> = Promise.resolve();
	private unrecorded: JoinedLine[] = [];
	/** What runs in the background, and the part of it that a message moved there. */
	private background = new Set<string>();
	private readonly moved = new Set<string>();
	/** How many of the tools a message found running are still to be named. */
	private moving = 0;
	private busy = false;
	/** The message id of the agent's last words. */
	private words: string | null = null;
	private followUp: ReturnType<typeof clock.setTimeout> | null = null;

	constructor(
		private readonly port: MidTurnPort,
		private readonly agent: {
			keeps: (tool: string) => boolean;
			tells: "named" | "went-on" | "new-id";
			/** It takes pictures. */
			images: boolean;
			/** The message with its files read; throws when one can't be. */
			parts: (line: SteerLine) => PromptPart[];
			/** False: no turn took it. */
			steer: (parts: PromptPart[]) => Promise<boolean>;
			/** {@link rows}, {@link atWork} or {@link keepsOpen} may answer anew. */
			changed: () => void;
			/** Nothing waits for an answer, and the run goes on. */
			free: () => boolean;
			/** The turn was told to stop. */
			stopped: () => boolean;
		},
	) {
		this.gate = new MidTurnGate(agent.keeps);
		this.unasked = port.onAsked(() => {
			this.asked = true;
			this.look();
			// Between turns nothing goes in: the session kept open ends its wait and claims it.
			if (this.turnId === null) this.agent.changed();
		}, agent);
	}

	note(update: Record<string, unknown>): void {
		if (update.sessionUpdate === "usage_update" && !this.agent.stopped())
			for (const m of this.taken) if (m.took) m.due = true;
		const id = typeof update.messageId === "string" ? update.messageId : null;
		if (id) this.words = id;
		if (!this.gate.note(update)) return;
		if (this.agent.tells === "new-id") {
			// The tools it found running end the step that called them; the next step's words have their own id.
			if (!this.gate.running)
				for (const m of this.taken) if (m.took) m.due = true;
			if (id) this.wentOn((m) => m.after !== id);
		} else if (update.sessionUpdate !== "tool_call_update") this.wentOn();
		this.stopTimer();
		this.timer = clock.setTimeout(() => {
			this.timer = null;
			this.look();
		}, QUIET_MS);
	}

	/** The agent said something new: every message a finished request made due is behind it. */
	private wentOn(behind: (m: OnItsWay) => boolean = () => true): void {
		if (this.agent.tells === "named") return;
		for (const m of this.taken)
			if (m.due && m.fate === "open" && behind(m)) {
				m.fate = "went-on";
				this.port.wentOn(m.line.id);
				this.record(m);
				m.changed();
			}
	}

	signal(s: ClaudeSignal): void {
		if (this.agent.tells !== "named") return;
		if (s.kind === "serving") {
			for (const m of this.taken)
				if (m.named && s.ids.includes(m.named) && m.fate === "open") {
					m.fate = "read";
					this.port.read(m.line.id);
					this.record(m);
					m.changed();
				}
		} else if (s.kind === "background") {
			for (const id of s.ids)
				if (!this.background.has(id) && this.moving > 0) {
					this.moving--;
					this.moved.add(id);
				}
			this.background = new Set(s.ids);
			const had = this.moved.size;
			for (const id of this.moved)
				if (!this.background.has(id)) this.moved.delete(id);
			if (had && !this.moved.size) this.waitForMore();
		} else if (s.kind === "session") {
			this.busy = s.state !== "idle";
			if (this.followUp) this.waitForMore();
			this.agent.changed();
		} else {
			const known = this.taken.find((m) => m.named === s.id);
			if (known) {
				if (s.state === "cancelled" && known.fate === "open") {
					known.fate = "unused";
					known.changed();
					this.taken = this.taken.filter((m) => m !== known);
					this.returning = this.returning
						.then(() => this.port.unused(known.line.id))
						.catch(() => {});
				}
				return;
			}
			const next = this.taken.find((m) => m.named === null);
			if (s.state !== "queued" || !next) return;
			next.named = s.id;
			next.changed();
		}
	}

	/** The agent works, also on a turn it started by itself. */
	get atWork(): boolean {
		return this.busy;
	}

	/** Closing the session now would end a command a message moved, or the agent's words on it. */
	get keepsOpen(): boolean {
		return this.moved.size > 0 || this.followUp !== null;
	}

	private waitForMore(): void {
		if (this.followUp) clock.clearTimeout(this.followUp);
		this.followUp = clock.setTimeout(() => {
			if (this.busy) return this.waitForMore();
			this.followUp = null;
			this.agent.changed();
		}, FOLLOW_UP_MS);
	}

	private record(m: OnItsWay): void {
		this.unrecorded.push(
			m.fate === "went-on" ? { ...m.line, wentOn: true } : m.line,
		);
		this.agent.changed();
	}

	/** The messages to record since the last call: read, or in a turn that ended without a word on them. */
	rows(): JoinedLine[] {
		return this.unrecorded.splice(0);
	}

	turnStarted(turnId: number): void {
		this.gate.reset();
		this.turnId = turnId;
		this.moving = 0;
		this.look();
	}

	/** The ids that went into the turn that just ended, once what became of each is known or can't be. */
	async turnEnded(): Promise<string[]> {
		this.turnId = null;
		this.stopTimer();
		await this.going;
		const taken = this.taken;
		if (this.agent.tells === "went-on") {
			// Stopped before a request held it, the agent drops it; ended any other way, nobody can tell.
			for (const m of taken)
				if (m.fate === "open" && m.took && !m.due && this.agent.stopped()) {
					m.fate = "unused";
					await this.port.unused(m.line.id);
				}
		} else if (this.agent.tells === "named")
			await Promise.all(
				taken.map((m) => this.until(m, (x) => x.fate !== "open", FATE_MS)),
			);
		this.taken = [];
		await this.returning;
		for (const m of taken) if (m.fate === "open") this.record(m);
		return taken.filter((m) => m.fate !== "unused").map((m) => m.line.id);
	}

	close(): void {
		this.turnId = null;
		this.stopTimer();
		if (this.followUp) clock.clearTimeout(this.followUp);
		this.followUp = null;
		this.unasked();
	}

	private stopTimer(): void {
		if (this.timer) clock.clearTimeout(this.timer);
		this.timer = null;
	}

	/** Whether one may go in this instant. A pending timer means the agent has just said something. */
	private open(): boolean {
		return (
			this.turnId !== null &&
			this.timer === null &&
			this.gate.clear &&
			this.agent.free()
		);
	}

	/** Hands over the next one if it may go in now; also asked when an answer lets the agent go on. */
	look(): void {
		if (!this.asked || this.going || !this.open()) return;
		this.going = this.hand(this.turnId as number).finally(() => {
			this.going = null;
			this.look();
		});
	}

	private async hand(turnId: number): Promise<void> {
		this.asked = false;
		const line = await this.port.claim(turnId);
		if (!line?.id) return;
		const m: OnItsWay = {
			line: line as OnItsWay["line"],
			named: null,
			fate: "open",
			took: false,
			due: false,
			after: this.words,
			changed: () => {},
		};
		// Storing it took time: the agent may write, ask or be done by now.
		if (this.turnId !== turnId || !this.open()) {
			await this.port.unused(m.line.id);
			this.asked = true;
			return;
		}
		let parts: PromptPart[];
		try {
			parts = this.agent.parts(line);
		} catch {
			// Its file can't be read: it waits for a turn of its own, which says so.
			await this.port.unused(m.line.id);
			return;
		}
		this.taken.push(m);
		this.moving = this.gate.running;
		let took: boolean | null;
		try {
			took = await this.agent.steer(parts);
		} catch {
			// The agent may have it: only what it says next can tell.
			took = null;
		}
		if (took === false) {
			this.taken = this.taken.filter((x) => x !== m);
			this.moving = 0;
			await this.port.unused(m.line.id);
			this.asked = true;
			return;
		}
		m.took = took === true;
		if (this.agent.tells !== "named") {
			this.asked = true;
			return;
		}
		await this.until(m, (x) => x.named !== null, NAMED_MS);
		// The next name must not be taken for this one's.
		if (m.named === null) m.named = "";
		this.asked = true;
	}

	private until(
		m: OnItsWay,
		done: (m: OnItsWay) => boolean,
		ms: number,
	): Promise<void> {
		if (done(m) || m.named === "") return Promise.resolve();
		return new Promise((resolve) => {
			const timer = clock.setTimeout(resolve, ms);
			m.changed = () => {
				if (!done(m)) return;
				clock.clearTimeout(timer);
				resolve();
			};
		});
	}
}
