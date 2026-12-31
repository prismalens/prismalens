// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `conductRun` has exactly two ports for events: a live sink that may drop
 * and a durable store that must be complete. Text still being written goes
 * to a third, which only shows it. It drives one thread and
 * classifies the outcome; the API owns concurrency above it.
 */
import type { CanonicalEvent } from "@prismalens/wire/schemas";
import {
	LiveTextPacer,
	type LiveTextSink,
	liveTextSink,
	withHeldText,
} from "./live-text.js";
import { isShutdown } from "./permission.js";
import { injectedSecrets, redactEvent } from "./redact.js";
import {
	isCancelledError,
	type RunThreadOptions,
	runThread,
} from "./run-thread.js";

export type ThreadSink = (event: CanonicalEvent) => void | Promise<void>;

export interface ThreadStore {
	create(): Promise<void>;
	append(event: CanonicalEvent): Promise<void>;
	/** The run ended its turn. */
	finish(): Promise<void>;
	fail(error: string): Promise<void>;
	flush?(): Promise<void>;
}

export interface ConductedOutcome {
	runId: string;
	error: string | null;
	failureKind: "none" | "error" | "cancelled";
}

export async function conductRun(
	opts: RunThreadOptions,
	io: {
		sink: ThreadSink;
		store: ThreadStore;
		/** Takes the reply's text so far; the async context's sink when absent. */
		liveText?: LiveTextSink;
	},
): Promise<ConductedOutcome> {
	const { runId } = opts;
	await io.store.create();
	let lastError: string | null = null;
	let cancelled = false;
	// What the agent may echo of its own credentials never reaches the stream or the record (#1020).
	const secrets = injectedSecrets(
		{ ...(opts.hostEnv ?? process.env), ...(opts.env ?? {}) },
		[opts.gateway?.token],
	);
	// The reply as it is written, paced and scrubbed like its events; shown, never stored.
	const out = io.liveText ?? liveTextSink();
	const pacer = out ? new LiveTextPacer(out, secrets) : null;
	const drive = async (): Promise<void> => {
		for await (const raw of runThread(opts)) {
			const event = redactEvent(raw, secrets);
			// PrismaLens closing is not the person's stop: the turn records no end, and boot marks it cut.
			if (
				event.kind === "error" &&
				isCancelledError(event.message) &&
				isShutdown(opts.signal)
			) {
				lastError = event.message;
				cancelled = true;
				continue;
			}
			await io.sink(event);
			await io.store.append(event);
			if (event.kind === "error") {
				lastError = event.message;
				if (isCancelledError(event.message)) cancelled = true;
			}
		}
	};
	try {
		await withHeldText(pacer ? (held) => pacer.take(held) : undefined, drive);
	} catch (err) {
		const msg = String((err as { message?: unknown } | null)?.message ?? err);
		await io.store.fail(msg);
		return { runId, error: msg, failureKind: "error" };
	} finally {
		pacer?.stop();
	}
	if (cancelled) {
		await io.store.flush?.();
		return { runId, error: lastError, failureKind: "cancelled" };
	}
	if (lastError === null) {
		// A follow-up answers in the stream; a first turn also closes the record.
		if (opts.resume) await io.store.flush?.();
		else await io.store.finish();
		return { runId, error: null, failureKind: "none" };
	}
	await io.store.fail(lastError);
	return { runId, error: lastError, failureKind: "error" };
}
