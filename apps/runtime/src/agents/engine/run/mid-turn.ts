// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PromptPart } from "../runner/acp-client.js";
import { AcpTimeoutError } from "../runner/reopen-refusal.js";
import type { SteerLine } from "./run-thread.js";

/** An agent answers this at once; one that doesn't may still have taken the message. */
const STEER_TIMEOUT_MS = 30_000;

/** The queue, for messages that reach the agent inside the turn under way. */
export interface MidTurnQueue {
	/** Commits the next message to that turn, or null when none may go in it. */
	claim(turnId: number): Promise<SteerLine | null>;
	/** The model was given it. */
	read(id: string): Promise<void>;
	/** The model was not given it: it waits again, in its old place. */
	back(id: string): Promise<void>;
	/** Called when what waits has changed. */
	onChange(changed: () => void): () => void;
}

/** What became of one message, as Claude Code tells it. */
function lifecycleOf(params: unknown): { id: string; state: string } | null {
	const m = (params as { message?: Record<string, unknown> } | null)?.message;
	return m?.type === "command_lifecycle" &&
		typeof m.command_uuid === "string" &&
		typeof m.state === "string"
		? { id: m.command_uuid, state: m.state }
		: null;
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
	private given: {
		line: SteerLine;
		taken: boolean;
		/** Claude Code's own id for it. */
		uuid?: string;
		/** Nobody can say whether it was read. */
		unsure?: true;
	} | null = null;
	private readonly readLines = new Map<string, SteerLine>();
	private pumping: Promise<void> | null = null;
	private again = false;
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
		this.unlisten = opts.queue.onChange(() => this.pump());
	}

	close(): void {
		this.turnId = null;
		this.unlisten();
	}

	/** The prompt of this turn went out. */
	begin(turnId: number): void {
		this.turnId = turnId;
		this.atWork = false;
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
		if (told.state === "queued") given.uuid ??= told.id;
		else if (told.state === "started" && told.id === given.uuid) {
			const id = this.read();
			if (id) this.opts.onRead(id);
		}
	}

	/** The agent reported a model request's usage. Returns the message that request was given. */
	async usage(): Promise<SteerLine | null> {
		const id =
			this.opts.tells === "usage" && this.given?.taken ? this.read() : null;
		return id ? this.taken(id) : null;
	}

	/** The message just read, for its row. */
	async taken(messageId: string): Promise<SteerLine | null> {
		const line = this.readLines.get(messageId) ?? null;
		if (line) {
			this.readLines.delete(messageId);
			await this.opts.queue.read(messageId);
		}
		return line;
	}

	/** The agent's turn ended. Returns the message it may have read without a word of it. */
	async end(): Promise<SteerLine | null> {
		this.turnId = null;
		await this.pumping;
		const { given } = this;
		this.given = null;
		if (!given?.line.id) return null;
		if (given.unsure || (this.opts.tells === "lifecycle" && !given.uuid)) {
			await this.opts.queue.read(given.line.id);
			return given.line;
		}
		await this.opts.queue.back(given.line.id);
		return null;
	}

	private read(): string | null {
		const id = this.given?.line.id;
		if (this.turnId === null || !this.given || !id) return null;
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
			const line = await this.opts.queue.claim(turnId).catch(() => null);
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
		if (!parts || this.turnId !== turnId) {
			if (this.turnId === turnId) this.turnId = null;
			return this.opts.queue.back(id);
		}
		const given: NonNullable<typeof this.given> = { line, taken: false };
		this.given = given;
		try {
			const outcome = await this.opts.steer(parts, STEER_TIMEOUT_MS);
			given.taken = outcome === "injected";
		} catch (e) {
			if (e instanceof AcpTimeoutError) given.unsure = true;
		}
		// Read already, or held by the agent.
		if (this.given !== given || given.taken || given.unsure) return;
		this.given = null;
		if (this.turnId === turnId) this.turnId = null;
		await this.opts.queue.back(id);
	}
}
