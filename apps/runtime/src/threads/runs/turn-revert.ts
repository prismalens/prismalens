// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AskAction,
	RevertChangesResult,
	RunWorkspace,
} from "@prismalens/wire";
import { worktreeRoots } from "../../agents/harness/run-worktree.js";
import type { SubscriptionAnswer } from "../../transport/gateway/tools/watches.js";
import { askChanges } from "../asks/ask-changes.js";
import { readScopedChanges, revertChanges } from "./worktree-scopes.js";
import { openStore, turnSnapshots } from "./worktree-snapshots.js";

interface ActiveTurn {
	ws: RunWorkspace;
	turnId: number;
	queued?: { turn: number; repo: string; from: string };
}

export const activeTurns = new Map<string, ActiveTurn>();

type Refused = Extract<SubscriptionAnswer, { error: unknown }>;

/** The completed turn `turn` names, or the last one; read while a turn runs. */
export async function completedTurn(
	id: string,
	turn?: number,
): Promise<
	{ active: ActiveTurn; turn: number; repo: string; from: string } | Refused
> {
	const active = activeTurns.get(id);
	const repo = active?.ws.repos[0];
	const next = "Choose a completed turn in this thread.";
	if (!active || !repo)
		return { error: "disabled", message: "No active worktree.", next };
	if (turn === active.turnId)
		return {
			error: "invalid_input",
			message: "That turn is still running.",
			next,
		};
	const match = await lastTurn(
		id,
		repo,
		(seq) => seq < active.turnId && (turn === undefined || turn === seq),
	);
	if (!match)
		return { error: "not_found", message: "Unknown or incomplete turn.", next };
	return { active, repo: repo.name, ...match };
}

/** A turn as the Changes panel counts it, and the files its undo would put back. */
export async function undoFacts(
	id: string,
	ws: RunWorkspace,
	turn: number,
): Promise<Omit<Extract<AskAction, { kind: "undo_turn" }>, "kind">> {
	const { repos } = await readScopedChanges(
		ws,
		"turn",
		turn,
		{ runId: id, running: true, canWrite: false },
		{ patch: "none" },
	);
	const read = repos.flatMap((r) => (r.state === "ok" ? [r] : []));
	if (!read.length) return {};
	const first = repos[0]?.state === "ok" ? repos[0].scoped?.turns : undefined;
	const place = first?.findIndex((t) => t.seq === turn) ?? -1;
	const files = read.flatMap((r) => {
		// A link or an oversized file is in no snapshot, so an undo leaves it as it is.
		const kept = new Set(r.scoped?.skipped);
		const prefix = repos.length > 1 ? `${r.repo}/` : "";
		return r.files
			.filter((f) => !kept.has(f.path))
			.map((f) => ({ ...f, path: prefix + f.path }));
	});
	return {
		...(place < 0 ? {} : { turn: place + 1 }),
		changes: askChanges(files, {
			whole: read.length === repos.length,
			counted: true,
		}),
	};
}

/** The newest completed turn in the thread's store that `wanted` takes. */
async function lastTurn(
	id: string,
	repo: RunWorkspace["repos"][number],
	wanted: (seq: number) => boolean,
): Promise<{ turn: number; from: string } | null> {
	const snapshots = await openStore(id, 0, repo, worktreeRoots())
		.then(turnSnapshots)
		.catch((): Awaited<ReturnType<typeof turnSnapshots>> => []);
	const match = snapshots.findLast((t) => t.start && t.end && wanted(t.seq));
	return match?.start ? { turn: match.seq, from: match.start } : null;
}

export async function queueRevert(
	id: string,
	turn?: number,
): Promise<SubscriptionAnswer> {
	const match = await completedTurn(id, turn);
	if ("error" in match) return match;
	const { active, ...queued } = match;
	if (activeTurns.get(id) !== active)
		return {
			error: "run_ended",
			message: "The turn ended.",
			next: "Choose a completed turn in this thread.",
		};
	if (active.queued && active.queued.turn !== queued.turn)
		return {
			error: "limit_reached",
			message: "Another turn is already queued for undo.",
			next: "Wait for the result in the thread.",
		};
	active.queued = queued;
	return {
		value: { turn: queued.turn, message: "queued, runs when this turn ends" },
	};
}

/** Undoes a completed turn at once, for a thread with no turn running; null when that turn is not in its store. */
export async function revertCompleted(
	id: string,
	ws: RunWorkspace,
	turn: number,
	running: boolean,
) {
	const repo = ws.repos[0];
	const match = repo && (await lastTurn(id, repo, (seq) => seq === turn));
	return match
		? undo(id, ws, { ...match, repo: repo.name }, { running })
		: null;
}

async function undo(
	id: string,
	ws: RunWorkspace,
	pending: NonNullable<ActiveTurn["queued"]>,
	{ running }: { running: boolean },
) {
	const result = await revertChanges(
		ws,
		{
			id,
			...pending,
			scope: "turn",
			target: { kind: "turn", seq: pending.turn },
			expect: {},
		},
		{ runId: id, running, canWrite: true, agentUndo: true },
	).catch(
		(): RevertChangesResult => ({
			state: "refused",
			reason: "unavailable",
			paths: [],
			block: null,
		}),
	);
	return { ...pending, result };
}

export async function finishRevert(
	id: string,
	turnId: number,
	safeToWrite = true,
) {
	const active = activeTurns.get(id);
	if (active?.turnId !== turnId) return;
	activeTurns.delete(id);
	const pending = active.queued;
	if (!pending) return;
	if (!safeToWrite)
		return {
			...pending,
			result: {
				state: "refused",
				reason: "blocked",
				paths: [],
				block: "running",
			} satisfies RevertChangesResult,
		};
	return undo(id, active.ws, pending, { running: false });
}
