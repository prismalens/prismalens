// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../clock.js";
import type { MidTurnPort, SteerLine } from "./investigate.js";

/**
 * A message that enters a turn while the agent works. Claude Code cuts off whatever can't move to
 * the background, a sentence or a file edit included, so its turn says when a message may go in.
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
	/** The main session's open tool calls, each with whether it can move to the background. */
	private readonly open = new Map<string, boolean>();

	/** `moves`: whether a tool of this name can go on in the background. */
	constructor(private readonly moves: (tool: string) => boolean) {}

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
			this.open.set(id, tool !== null && this.moves(tool));
		else if (tool !== null && this.open.has(id))
			this.open.set(id, this.moves(tool));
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

	/** Every tool that runs can move to the background, and one does run. */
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

interface OnItsWay {
	line: SteerLine & { id: string };
	/** The agent's own id for it, once it said so. */
	named: string | null;
	fate: "open" | "read" | "unused";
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
	private unrecorded: SteerLine[] = [];
	/** What runs in the background, and the part of it that a message moved there. */
	private background = new Set<string>();
	private readonly moved = new Set<string>();
	/** How many of the tools a message found running are still to be named. */
	private moving = 0;
	private busy = false;
	private followUp: ReturnType<typeof clock.setTimeout> | null = null;

	constructor(
		private readonly port: MidTurnPort,
		private readonly agent: {
			moves: (tool: string) => boolean;
			/** False: no turn took it. */
			steer: (line: SteerLine) => Promise<boolean>;
			/** {@link rows}, {@link atWork} or {@link keepsOpen} may answer anew. */
			changed: () => void;
			/** Nothing waits for an answer, and the run goes on. */
			free: () => boolean;
		},
	) {
		this.gate = new MidTurnGate(agent.moves);
		this.unasked = port.onAsked(() => {
			this.asked = true;
			this.look();
			// Between turns nothing goes in: the session kept open ends its wait and claims it.
			if (this.turnId === null) this.agent.changed();
		});
	}

	note(update: Record<string, unknown>): void {
		if (!this.gate.note(update)) return;
		this.stopTimer();
		this.timer = clock.setTimeout(() => {
			this.timer = null;
			this.look();
		}, QUIET_MS);
	}

	signal(s: ClaudeSignal): void {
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
					// Not handed to this turn once more on its own: it goes first after it.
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
		this.unrecorded.push(m.line);
		this.agent.changed();
	}

	/** The messages to record since the last call: read, or in a turn that ended without a word on them. */
	rows(): SteerLine[] {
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
			changed: () => {},
		};
		// Storing it took time: the agent may write, ask or be done by now.
		if (this.turnId !== turnId || !this.open()) {
			await this.port.unused(m.line.id);
			this.asked = true;
			return;
		}
		this.taken.push(m);
		this.moving = this.gate.running;
		let took: boolean | null;
		try {
			took = await this.agent.steer(line);
		} catch {
			// The agent may have it: only what it says next can tell.
			took = null;
		}
		if (took === false) {
			this.taken.splice(this.taken.indexOf(m), 1);
			this.moving = 0;
			await this.port.unused(m.line.id);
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
