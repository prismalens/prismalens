// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `conductRun` has exactly two ports: a live sink that may drop
 * and a durable store that must be complete. It drives one investigation and
 * classifies the outcome; the API owns concurrency above it.
 */
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import {
	isCancelledError,
	type RunInvestigationOptions,
	runInvestigation,
} from "./investigate.js";
import { isShutdown } from "./permission.js";
import { injectedSecrets, redactEvent } from "./redact.js";

export type InvestigationSink = (event: CanonicalEvent) => void | Promise<void>;

export interface InvestigationStore {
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
	opts: RunInvestigationOptions,
	io: { sink: InvestigationSink; store: InvestigationStore },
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
	try {
		for await (const raw of runInvestigation(opts)) {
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
	} catch (err) {
		const msg = String((err as { message?: unknown } | null)?.message ?? err);
		await io.store.fail(msg);
		return { runId, error: msg, failureKind: "error" };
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
