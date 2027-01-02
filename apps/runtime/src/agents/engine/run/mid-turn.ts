// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../clock.js";
import { AcpRpcError, type PromptPart } from "../runner/acp-client.js";
import type { SteerLine } from "./run-thread.js";
import { lifecycleOf } from "./sdk-init.js";
import {
	afterGive,
	afterSign,
	afterTurn,
	atWork,
	begun,
	gaveUp,
	giving,
	kept,
	mayGive,
	NOT_STEERING,
	recalled,
	type Steering,
	type SteerStep,
	stopped,
	stored,
	type Tells,
} from "./steering.js";

/** An agent answers this at once; one that doesn't may still have taken the message. */
const STEER_TIMEOUT_MS = 30_000;
/** How long the end of a turn waits for that answer: one on its way still says whether it was taken. */
const LAST_ANSWER_MS = 2_000;

/** What the queue tells a run whose agent can take messages while it works. */
export interface LineListener {
	/** What waits has changed. */
	changed(): void;
	/** Keeps a message the agent has from being read, so a Send now can have it back; false when it may have been. */
	recall(id: string): boolean;
	/** That Send now did not stop the turn: the agent may read it after all. */
	keep(id: string): void;
}

/** The queue, for messages that reach the agent inside the turn under way. */
export interface MidTurnQueue {
	/** Commits the next message to the turn under way, or null when none may go in it. */
	claim(): Promise<SteerLine | null>;
	/** Stored before the agent is called with it: from here on only the agent can say it was not read. */
	giving(id: string, turnId: number): Promise<void>;
	/** The agent holds it, unread. */
	took(id: string): Promise<void>;
	/** The model was given it. */
	read(id: string): Promise<void>;
	/** The model was not given it: it waits again, in its old place. */
	back(id: string): Promise<void>;
	listen(listener: LineListener): () => void;
}

/** Resolves `promise` once the turn under way ends or is stopped. */
function turnOver(): { promise: Promise<void>; resolve: () => void } {
	let resolve = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

/**
 * Hands the queue's messages to an agent while it works, one at a time and in order. What the turn's
 * end finds unread goes back to the queue; what the agent never told of stays handed over.
 */
export class MidTurn {
	private state: Steering = NOT_STEERING;
	/** The message the agent has, and those read and not yet stored as read. */
	private readonly lines = new Map<string, SteerLine>();
	private gives = 0;
	private pumping: Promise<void> | null = null;
	private again = false;
	private over = turnOver();
	private stored: Promise<void> = Promise.resolve();
	private readonly unlisten: () => void;

	constructor(
		private readonly opts: {
			queue: MidTurnQueue;
			tells: Tells;
			/** A question is open: what is sent then waits for its answer. */
			asking: () => boolean;
			parts: (line: SteerLine) => PromptPart[];
			steer: (
				parts: PromptPart[],
				timeoutMs: number,
			) => Promise<"injected" | "promptRequired">;
			/** Puts the reading of a message among what the agent does, where it happened. */
			onRead: (messageId: string) => void;
		},
	) {
		this.unlisten = opts.queue.listen({
			changed: () => this.pump(),
			recall: (id) => {
				const { next, free } = recalled(this.state, id);
				this.state = next;
				return free;
			},
			keep: (id) => {
				const read = this.take(kept(this.state, id));
				if (read) this.opts.onRead(read);
			},
		});
	}

	close(): void {
		this.stop();
		this.unlisten();
	}

	/** The prompt of this turn went out. */
	begin(turnId: number): void {
		this.state = begun(this.state, turnId);
		this.over = turnOver();
	}

	/** The agent did something. */
	working(): void {
		const next = atWork(this.state);
		if (!next) return;
		this.state = next;
		this.pump();
	}

	/** The turn is being stopped: nothing more goes in, and nothing read from here on is acted on. */
	stop(): void {
		this.state = stopped(this.state);
		this.over.resolve();
	}

	/** A question was answered. */
	answered(): void {
		this.pump();
	}

	/** One of Claude Code's own messages. */
	notified(params: unknown): void {
		const told = lifecycleOf(params);
		if (told?.state !== "queued" && told?.state !== "started") return;
		const read = this.take(
			afterSign(this.state, this.opts.tells, {
				lifecycle: told.state,
				uuid: told.id,
			}),
		);
		if (read) this.opts.onRead(read);
	}

	/** The agent reported a model request's usage. Returns the message that request was given. */
	async usage(): Promise<SteerLine | null> {
		const read = this.take(
			afterSign(this.state, this.opts.tells, { usage: true }),
		);
		return read ? this.taken(read) : null;
	}

	/** The message just read, for its row. */
	async taken(messageId: string): Promise<SteerLine | null> {
		const line =
			(this.state.read.includes(messageId) && this.lines.get(messageId)) ||
			null;
		if (line) {
			await this.opts.queue.read(messageId);
			this.state = stored(this.state, messageId);
			this.lines.delete(messageId);
		}
		return line;
	}

	/** The agent's turn ended. Returns the message it may have read without a word of it. */
	async end(): Promise<SteerLine | null> {
		this.stop();
		await this.pumping;
		await this.stored;
		const { next, back, mayHaveRead } = afterTurn(this.state);
		this.state = next;
		if (mayHaveRead) {
			const line = this.lines.get(mayHaveRead) ?? null;
			this.lines.delete(mayHaveRead);
			await this.opts.queue.read(mayHaveRead);
			return line;
		}
		if (back) {
			this.lines.delete(back);
			await this.opts.queue.back(back);
		}
		return null;
	}

	/** Takes a step: stores what the agent now holds, and hands over the next message once one was read. */
	private take(step: SteerStep): string | null {
		this.state = step.next;
		// Unstored, a restart counts it as given.
		if (step.took)
			this.stored = this.opts.queue.took(step.took).catch(() => {});
		if (step.read) this.pump();
		return step.read ?? null;
	}

	private pump(): void {
		this.again = true;
		this.pumping ??= this.run().finally(() => {
			this.pumping = null;
		});
	}

	private async run(): Promise<void> {
		while (this.again) {
			this.again = false;
			const { turn } = this.state;
			if (turn === null || !mayGive(this.state, this.opts.asking())) continue;
			const line = await this.opts.queue.claim().catch(() => null);
			if (line?.id) await this.give(line, line.id, turn);
		}
	}

	private async give(
		line: SteerLine,
		id: string,
		turnId: number,
	): Promise<void> {
		let parts: PromptPart[] | null = null;
		try {
			parts = this.opts.parts(line);
		} catch {
			// An unreadable file fails its own turn, which says so.
		}
		if (parts && this.state.turn === turnId)
			await this.opts.queue.giving(id, turnId).catch(() => {
				parts = null;
			});
		if (!parts || this.state.turn !== turnId) {
			this.state = gaveUp(this.state, turnId);
			return this.opts.queue.back(id);
		}
		const gave = { nth: ++this.gives, turn: turnId };
		this.lines.set(id, line);
		this.state = giving(this.state, id, gave.nth);
		const answer = await Promise.race([
			this.opts.steer(parts, STEER_TIMEOUT_MS).catch((e: unknown) =>
				// Only the agent's own refusal says it has nothing.
				e instanceof AcpRpcError ? ("refused" as const) : null,
			),
			this.over.promise
				.then(() => clock.sleep(LAST_ANSWER_MS))
				.then(() => null),
		]);
		const step = afterGive(this.state, gave, this.opts.tells, answer);
		this.take(step);
		if (step.back) {
			this.lines.delete(step.back);
			await this.opts.queue.back(step.back);
		}
	}
}
