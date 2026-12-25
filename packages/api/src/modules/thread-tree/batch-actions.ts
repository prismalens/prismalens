// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import type {
	ThreadBatchAction,
	ThreadBatchCount,
	ThreadBatchFilter,
	ThreadBatchResult,
} from "@prismalens/contracts";
import {
	type Failure,
	fail,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import * as clock from "../../core/clock.js";
import type { ThreadBatchService } from "../threads/thread-batch.service.js";
import type { ActExecutor } from "./pending-actions.service.js";

/** An agent's batch, bound to the set counted at its call: approving it touches that set only. */
export interface BatchArgs {
	batchId: string;
	action: ThreadBatchAction;
	reason: string;
	card: string;
	requestId: string;
}

export interface BatchCall {
	action: ThreadBatchAction;
	threads?: string[];
	filter?: Omit<ThreadBatchFilter, "startedBy" | "quietSince"> & {
		startedByMe?: boolean;
		quietDays?: number;
	};
	reason: string;
	requestId: string;
}

const DAY_MS = 24 * 60 * 60_000;
/** Refused and skipped threads named in one answer. */
const NAMED = 20;
const VERB = {
	stop: "Stop",
	settle: "Settle",
	archive: "Archive",
	delete: "Delete",
} as const;
const DID = {
	stop: "stopped",
	settle: "settled",
	archive: "archived",
	delete: "deleted",
} as const;

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** What the person approves: the count, and what a delete would take with it. */
export function batchCard(c: ThreadBatchCount): string {
	const lines = [
		`${VERB[c.action]} ${plural(c.threads, "thread")}${c.subagents ? ` and ${plural(c.subagents, "sub-agent")}` : ""}.`,
	];
	if (c.sideQuestions)
		lines.push(`Also deletes ${plural(c.sideQuestions, "side question")}.`);
	if (c.running)
		lines.push(
			`${plural(c.running, "thread")} running: ${c.runningThreads.map((r) => r.title ?? "Untitled").join(", ")}${c.running > c.runningThreads.length ? " and more" : ""}.`,
		);
	if (c.waiting)
		lines.push(
			`${plural(c.waiting, "message")} ${c.waiting === 1 ? "is" : "are"} still waiting and will be deleted.`,
		);
	if (c.editing)
		lines.push(`${plural(c.editing, "unfinished edit")} will be lost.`);
	if (c.worktrees.length)
		lines.push(
			`${plural(c.worktrees.length, "folder")} with unsaved work ${c.worktrees.length === 1 ? "stays" : "stay"} on disk.`,
		);
	return lines.join("\n");
}

/** Counts the set an agent named, keeping only threads it can read and never itself. */
export async function bindBatch(
	batches: ThreadBatchService,
	callerId: string,
	call: BatchCall,
	/** The ids behind the links given, or the one that names no readable thread. */
	ids: string[] | undefined,
	canRead: (id: string) => Promise<boolean>,
): Promise<BatchArgs | Failure> {
	const { startedByMe, quietDays, ...rest } = call.filter ?? {};
	const filter: ThreadBatchFilter = {
		...rest,
		...(startedByMe ? { startedBy: callerId } : {}),
		...(quietDays
			? {
					quietSince: new Date(clock.now() - quietDays * DAY_MS).toISOString(),
				}
			: {}),
	};
	try {
		const count = await batches.count(
			{ action: call.action, ...(ids ? { ids } : { filter }) },
			{ byThread: callerId, canRead },
		);
		if (!count.threads && !count.subagents)
			return fail(
				"not_found",
				"No thread you can read matches.",
				"Check with pl_thread_list, or change the filter.",
			);
		return {
			batchId: count.batchId,
			action: call.action,
			reason: call.reason,
			card: batchCard(count),
			requestId: call.requestId,
		};
	} catch (e) {
		if (!(e instanceof ORPCError)) throw e;
		return fail("invalid_input", e.message, "Leave that thread out.");
	}
}

/** The batch tool behind {@link PendingActionsService}: the level decides, never the start setting. */
export function batchExecutor(batches: ThreadBatchService): ActExecutor {
	return {
		byLevel: true,
		check: async (_caller, args) =>
			(await batches.isCounted((args as BatchArgs).batchId))
				? null
				: fail(
						"not_found",
						"That count is too old to apply.",
						"Call pl_thread_batch again with a new requestId.",
					),
		already: async (_caller, args) =>
			!(await batches.isCounted((args as BatchArgs).batchId)),
		run: async (_caller, args): Promise<ToolOutcome> => {
			const got = await batches.apply((args as BatchArgs).batchId);
			return { value: answer(got) };
		},
		describe: (args) => {
			const a = args as BatchArgs;
			return {
				title: a.card.split("\n")[0] ?? VERB[a.action],
				detail: `${a.reason}\n\n${a.card}`,
			};
		},
		done: (args, value) => {
			const { done, left } = value as ReturnType<typeof answer>;
			return `${plural(done, "thread")} ${DID[(args as BatchArgs).action]}${left.length ? `, ${left.length} not` : ""}.`;
		},
	};
}

function answer(r: ThreadBatchResult) {
	const left = r.outcomes.filter((o) => o.outcome !== "done");
	return {
		action: r.action,
		done: r.done,
		left: left.slice(0, NAMED).map((o) => ({
			link: `/threads/${o.id}`,
			outcome: o.outcome,
			reason: o.reason,
		})),
		leftCount: left.length,
		...(r.undoUntil ? { userCanUndoUntil: r.undoUntil } : {}),
	};
}
