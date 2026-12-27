// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import type {
	ThreadBatchAction,
	ThreadBatchCount,
	ThreadBatchFilter,
	ThreadBatchResult,
} from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import {
	type AskedCall,
	type Failure,
	fail,
	isFailure,
	type ToolContext,
	type ToolOutcome,
} from "../../integrations/harness/index.js";
import { ThreadBatchService } from "../thread-batch.service.js";
import type { ThreadCaller } from "./caller.js";
import { InsideCallers } from "./inside-callers.service.js";
import { ThreadFacts } from "./thread-facts.service.js";

export interface BatchInput {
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

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** `pl_thread_batch`: one action on many threads, held to the set counted when it was asked for. */
@Injectable()
export class ThreadBatching {
	constructor(
		private readonly facts: ThreadFacts,
		private readonly callers: InsideCallers,
		private readonly batches: ThreadBatchService,
	) {}

	async card(
		caller: ThreadCaller,
		input: BatchInput,
	): Promise<AskedCall | Failure> {
		const count = await this.count(caller, input);
		if (isFailure(count)) return count;
		const [title = VERB[input.action], ...rest] = cardLines(count);
		return {
			title,
			detail: [input.reason, "", title, ...rest].join("\n"),
			pins: { batchId: count.batchId },
		};
	}

	async run(
		caller: ThreadCaller,
		input: BatchInput,
		ctx: Pick<ToolContext, "approved">,
	): Promise<ToolOutcome> {
		// The card's row already runs an allowed call once.
		if (ctx.approved) return this.apply(ctx.approved.batchId ?? "");
		return caller.once(
			{
				tool: "pl_thread_batch",
				requestId: input.requestId,
				args: input,
				action: "stop",
			},
			async (bind, bound) => {
				if (bound) return this.apply(bound);
				const count = await this.count(caller, input);
				if (isFailure(count)) return count;
				await bind(count.batchId);
				return this.apply(count.batchId);
			},
		);
	}

	private async apply(batchId: string): Promise<ToolOutcome> {
		try {
			return { value: answerOf(await this.batches.apply(batchId)) };
		} catch (e) {
			if (!(e instanceof ORPCError)) throw e;
			return fail(
				"not_found",
				"That count is too old to apply.",
				"Call pl_thread_batch again with a new requestId.",
			);
		}
	}

	/** Counts and fixes the set named, keeping only threads the caller can read and never itself. */
	private async count(
		caller: ThreadCaller,
		input: BatchInput,
	): Promise<ThreadBatchCount | Failure> {
		const callerId = caller.self ?? "";
		const ids: string[] = [];
		for (const name of input.threads ?? []) {
			const row = await this.facts.find(caller, name);
			if (isFailure(row)) return row;
			ids.push(row.id);
		}
		const { startedByMe, quietDays, ...rest } = input.filter ?? {};
		const filter: ThreadBatchFilter = {
			...rest,
			...(startedByMe ? { startedBy: callerId } : {}),
			...(quietDays
				? {
						quietSince: new Date(
							clock.now() - quietDays * DAY_MS,
						).toISOString(),
					}
				: {}),
		};
		const count = await this.batches.count(
			{ action: input.action, ...(input.threads ? { ids } : { filter }) },
			{
				byThread: callerId,
				canRead: (id) => this.callers.canRead(callerId, id),
			},
		);
		return count.threads || count.subagents
			? count
			: fail(
					"not_found",
					"No thread you can read matches.",
					"Check with pl_thread_list, or change the filter.",
				);
	}
}

/** What the person approves: the count, and what a delete would take with it. */
function cardLines(c: ThreadBatchCount): string[] {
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
	return lines;
}

function answerOf(r: ThreadBatchResult) {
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
