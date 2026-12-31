// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).
import type { StopReasonDef, ThreadStopReason } from "./thread-stops.js";

export function defineStopReason<const D extends StopReasonDef>(d: D): D {
	return d;
}

export const STOP_REASONS: Readonly<Record<ThreadStopReason, StopReasonDef>> = {
	interrupted: defineStopReason({
		how: "interrupted from outside",
		wakes: true,
		tellsHuman: "never",
		status: "interrupted",
	}),
	crashed: defineStopReason({
		how: "its agent process ended",
		wakes: true,
		tellsHuman: "never",
		status: "failed",
	}),
	error: defineStopReason({
		how: "failed with an error",
		wakes: true,
		tellsHuman: "never",
		status: "failed",
	}),
	provider_failure: defineStopReason({
		how: "its provider refused it",
		wakes: true,
		tellsHuman: "never",
		status: "blocked",
	}),
	// A wake would not help: the user meant it, and must not see it restarted.
	user_stop: defineStopReason({
		how: "stopped by the user",
		wakes: false,
		tellsHuman: "never",
		status: "stopped",
	}),
	// A wake would hit the same limit.
	usage_limit: defineStopReason({
		how: "hit a usage limit and resumes at its reset",
		wakes: false,
		tellsHuman: "once_per_limit",
		status: "limited",
	}),
	// A wake would fail the same way until someone frees space.
	disk_full: defineStopReason({
		how: "had no disk space for its worktree",
		wakes: false,
		tellsHuman: "never",
		status: "blocked",
	}),
	// Only a person decides whether to continue without the work that was in it.
	folder_gone: defineStopReason({
		how: "its worktree folder was deleted",
		wakes: false,
		tellsHuman: "never",
		status: "blocked",
	}),
	// The same repository would stop it again until someone looks.
	repo_failed: defineStopReason({
		how: "one of its repositories could not be opened",
		wakes: false,
		tellsHuman: "never",
		status: "blocked",
	}),
};

/** The text a run whose agent process died ends with (engine `acp-client`). */
const CRASH = /^harness exited early/;

/**
 * An agent that exited on its own sign-in, from words that say so: a path, a token name or a
 * status code alone in its stderr is not one. Dispatch does not continue such an exit.
 */
const SIGNED_OUT =
	/not (logged|signed) in|(log|sign) ?in (again|first)|run \S+ \/?login|auth(entication)?[ _]required|failed to authenticate|(session|token|credentials?|sign-in) (has |have )?expired/i;

export function agentSignedOut(error: string | null | undefined): boolean {
	return SIGNED_OUT.test(error ?? "");
}

/** The reason an ended run stopped, or null for a normal finish or a run still going. */
export function stopReasonOf(r: {
	status: string;
	endReason: string | null;
	error?: string | null;
}): ThreadStopReason | null {
	if (r.status === "cancelled") return "user_stop";
	if (r.status !== "failed") return null;
	if (r.endReason === "limited") return "usage_limit";
	if (r.endReason === "blocked") return "provider_failure";
	if (
		r.endReason === "disk_full" ||
		r.endReason === "folder_gone" ||
		r.endReason === "repo_failed"
	)
		return r.endReason;
	if (r.endReason === "interrupted") return "interrupted";
	return r.error && CRASH.test(r.error) ? "crashed" : "error";
}

/** The end PrismaLens writes for a follow-up that its own stop cut off, before any reason it was not resumed. */
export const FOLLOW_UP_CUT =
	"PrismaLens stopped before the follow-up finished.";

/** PrismaLens's own stop ended the turn: the agent did not fail, and nothing needs sending again. */
export function isOwnStop(message: string): boolean {
	return message.startsWith(FOLLOW_UP_CUT);
}
