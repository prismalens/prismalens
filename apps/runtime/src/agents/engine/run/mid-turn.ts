// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../clock.js";
import { AcpRpcError, type PromptPart } from "../runner/acp-client.js";
import type { SteerLine } from "./run-thread.js";
import { lifecycleOf } from "./sdk-init.js";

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

interface Given {
	line: SteerLine;
	/** The agent said it holds the message: unread until it says otherwise. */
	held: boolean;
	/** Claude Code's own id for it. */
	uuid?: string;
	/** A Send now wants it back; `read` when the agent read it since. */
	recalled?: "unread" | "read";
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
	private turnId: number | null = null;
	/** The agent works on the prompt: before its first sign it may hold no turn to put a message in. */
	private atWork = false;
	/** The one message the agent has and has not read. */
	private given: Given | null = null;
	/** Read, and not yet stored as read. */
	private readonly readLines = new Map<string, SteerLine>();
	private pumping: Promise<void> | null = null;
	private again = false;
	private over = turnOver();
	private stored: Promise<void> = Promise.resolve();
	private readonly unlisten: () => void;

	constructor(
		private readonly opts: {
			queue: MidTurnQueue;
			tells: "lifecycle" | "usage";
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
			recall: (id) => this.recall(id),
			keep: (id) => this.keep(id),
		});
	}

	close(): void {
		this.stop();
		this.unlisten();
	}

	/** The prompt of this turn went out. */
	begin(turnId: number): void {
		this.turnId = turnId;
		this.atWork = false;
		this.over = turnOver();
	}

	/** The agent did something. */
	working(): void {
		if (this.turnId === null || this.atWork) return;
		this.atWork = true;
		this.pump();
	}

	/** The turn is being stopped: nothing more goes in, and nothing read from here on is acted on. */
	stop(): void {
		this.turnId = null;
		this.over.resolve();
	}

	/** A question was answered. */
	answered(): void {
		this.pump();
	}

	/** One of Claude Code's own messages. */
	notified(params: unknown): void {
		const { given } = this;
		const told = lifecycleOf(params);
		if (this.opts.tells !== "lifecycle" || !given || !told) return;
		if (told.state === "queued" && !given.uuid) {
			given.uuid = told.id;
			this.holds(given);
		} else if (told.state === "started" && told.id === given.uuid) {
			const id = this.read();
			if (id) this.opts.onRead(id);
		}
	}

	/** The agent reported a model request's usage. Returns the message that request was given. */
	async usage(): Promise<SteerLine | null> {
		const id =
			this.opts.tells === "usage" && this.given?.held ? this.read() : null;
		return id ? this.taken(id) : null;
	}

	/** The message just read, for its row. */
	async taken(messageId: string): Promise<SteerLine | null> {
		const line = this.readLines.get(messageId) ?? null;
		if (line) {
			await this.opts.queue.read(messageId);
			this.readLines.delete(messageId);
		}
		return line;
	}

	/** The agent's turn ended. Returns the message it may have read without a word of it. */
	async end(): Promise<SteerLine | null> {
		this.stop();
		await this.pumping;
		await this.stored;
		const { given } = this;
		this.given = null;
		if (!given?.line.id) return null;
		if (!given.held) {
			await this.opts.queue.read(given.line.id);
			return given.line;
		}
		await this.opts.queue.back(given.line.id);
		return null;
	}

	private recall(id: string): boolean {
		if (this.readLines.has(id)) return false;
		if (this.given?.line.id !== id) return true;
		if (!this.given.held) return false;
		this.given.recalled ??= "unread";
		return true;
	}

	private keep(id: string): void {
		const { given } = this;
		if (given?.line.id !== id || !given.recalled) return;
		const { recalled } = given;
		given.recalled = undefined;
		if (recalled === "read" && this.read()) this.opts.onRead(id);
	}

	private holds(given: Given): void {
		const { id } = given.line;
		if (given.held || !id) return;
		given.held = true;
		// Unstored, a restart counts it as given.
		this.stored = this.opts.queue.took(id).catch(() => {});
	}

	private read(): string | null {
		const id = this.given?.line.id;
		if (this.turnId === null || !this.given || !id) return null;
		if (this.given.recalled) {
			this.given.recalled = "read";
			return null;
		}
		this.readLines.set(id, this.given.line);
		this.given = null;
		this.pump();
		return id;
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
			const { turnId } = this;
			if (turnId === null || !this.atWork || this.given || this.opts.asking())
				continue;
			const line = await this.opts.queue.claim().catch(() => null);
			if (line?.id) await this.give(line, line.id, turnId);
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
		if (parts && this.turnId === turnId)
			await this.opts.queue.giving(id, turnId).catch(() => {
				parts = null;
			});
		if (!parts || this.turnId !== turnId) {
			if (this.turnId === turnId) this.turnId = null;
			return this.opts.queue.back(id);
		}
		const given: Given = { line, held: false };
		this.given = given;
		const answer = await Promise.race([
			this.opts.steer(parts, STEER_TIMEOUT_MS).catch((e: unknown) =>
				// Only the agent's own refusal says it has nothing.
				e instanceof AcpRpcError ? ("refused" as const) : null,
			),
			this.over.promise
				.then(() => clock.sleep(LAST_ANSWER_MS))
				.then(() => null),
		]);
		if (this.given !== given || given.held || answer === null) return;
		if (answer === "injected") {
			if (this.opts.tells === "usage") this.holds(given);
			return;
		}
		this.given = null;
		if (this.turnId === turnId) this.turnId = null;
		await this.opts.queue.back(id);
	}
}
