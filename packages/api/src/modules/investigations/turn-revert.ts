// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RevertChangesResult, RunWorkspace } from "@prismalens/contracts";
import { worktreeRoots } from "../../core/harness/run-worktree.js";
import type { SubscriptionAnswer } from "../gateway/tools/watches.js";
import { revertChanges } from "./worktree-scopes.js";
import { openStore, turnSnapshots } from "./worktree-snapshots.js";

interface ActiveTurn {
	ws: RunWorkspace;
	turnId: number;
	queued?: { turn: number; repo: string; from: string };
}

export const activeTurns = new Map<string, ActiveTurn>();

export async function queueRevert(
	id: string,
	turn?: number,
): Promise<SubscriptionAnswer> {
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
	const snapshots = await openStore(id, 0, repo, worktreeRoots())
		.then(turnSnapshots)
		.catch((): Awaited<ReturnType<typeof turnSnapshots>> => []);
	const match = snapshots.findLast(
		(t) =>
			t.seq < active.turnId &&
			t.start &&
			t.end &&
			(turn === undefined || turn === t.seq),
	);
	if (!match?.start)
		return { error: "not_found", message: "Unknown or incomplete turn.", next };
	if (activeTurns.get(id) !== active)
		return { error: "run_ended", message: "The turn ended.", next };
	if (active.queued && active.queued.turn !== match.seq)
		return {
			error: "limit_reached",
			message: "Another turn is already queued for undo.",
			next: "Wait for the result in the thread.",
		};
	active.queued = { turn: match.seq, repo: repo.name, from: match.start };
	return {
		value: { turn: match.seq, message: "queued, runs when this turn ends" },
	};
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
	const result = await revertChanges(
		active.ws,
		{
			id,
			...pending,
			scope: "turn",
			target: { kind: "turn", seq: pending.turn },
			expect: {},
		},
		{ runId: id, running: false, canWrite: true, agentUndo: true },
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
