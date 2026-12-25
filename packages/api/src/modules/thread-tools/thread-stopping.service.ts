// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import {
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
	type MessageOrigin,
} from "@prismalens/contracts";
import { sanitizeUntrustedLine } from "@prismalens/engine";
import {
	type AskedCall,
	type Failure,
	fail,
	isFailure,
	type ToolContext,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	DispatchService,
	turnIdOf,
} from "../../infrastructure/dispatch/dispatch.service.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { stopThread } from "../investigations/stop-thread.js";
import { PendingActionsService } from "../thread-tree/pending-actions.service.js";
import { threadLink } from "../thread-tree/tree-text.js";
import type { ThreadCaller } from "./caller.js";
import { AGENT_STARTED_ROLE } from "./inside-callers.service.js";
import type { ThreadSets } from "./kept.js";
import { said } from "./said.js";
import {
	shortId,
	ThreadFacts,
	type ThreadRow,
	targetOf,
	titleOf,
} from "./thread-facts.service.js";

export interface StopInput {
	threads?: string[];
	set?: string;
	reason?: string;
	requestId: string;
}

/** How long a stop waits to see the turns end; one that takes longer is answered as `stopping`. */
const CONFIRM_MS = 5_000;
const CONFIRM_EVERY_MS = 200;
const STILL_RUNNING_NAMED = 20;
const REASON_CHARS = 200;

const OUTCOMES = ["stopped", "stopping", "skipped", "refused"] as const;
interface Line {
	outcome: (typeof OUTCOMES)[number];
	/** Empty: a name that found no thread, which `why` says. */
	thread: string;
	why?: string;
}

interface Named {
	/** The threads meant that are running. */
	running: ThreadRow[];
	mine: ReadonlySet<string>;
	lines: Line[];
}

/** `pl_thread_stop`: ends the running turn of each thread named, as the user's Stop does. */
@Injectable()
export class ThreadStopping {
	constructor(
		private readonly prisma: PrismaService,
		private readonly facts: ThreadFacts,
		private readonly investigations: InvestigationsService,
		private readonly dispatch: DispatchService,
		private readonly actions: PendingActionsService,
	) {}

	/** Whether the call stops only threads the caller started, which needs nobody's word. */
	async unasked(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: StopInput,
	): Promise<boolean> {
		const named = await this.named(caller, sets, input);
		// A call that names nothing to stop is answered, not asked about.
		return isFailure(named) || named.running.every((r) => named.mine.has(r.id));
	}

	/** The card for threads the caller did not start, held to the turns that run now. */
	async card(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: StopInput,
	): Promise<AskedCall | Failure> {
		const named = await this.named(caller, sets, input);
		if (isFailure(named)) return named;
		const { running, mine } = named;
		const [only] = running;
		const own = running.filter((r) => mine.has(r.id)).length;
		return {
			title:
				running.length === 1 && only
					? `Stop ${titleOf(only)}`
					: `Stop ${running.length} threads`,
			detail: [
				...(input.reason
					? [sanitizeUntrustedLine(input.reason).slice(0, REASON_CHARS)]
					: []),
				...(running.length > 1
					? running
							.filter((r) => !mine.has(r.id))
							.map((r) => `${titleOf(r)} ${threadLink(r)}`)
					: []),
				...(own && running.length > 1
					? [`And ${own} this thread started.`]
					: []),
			].join("\n"),
			pins: { turns: JSON.stringify(await this.turns(running)) },
		};
	}

	async stop(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: StopInput,
		ctx: Pick<ToolContext, "approved" | "unasked" | "signal">,
	): Promise<ToolOutcome> {
		// The card's row already runs an allowed call once.
		if (ctx.approved)
			return this.act(caller, sets, input, ctx, ctx.approved.turns ?? "{}");
		const [name, ...others] = input.threads ?? [];
		const one =
			name && !others.length ? await this.facts.find(caller, name) : null;
		return caller.once(
			{
				tool: "pl_thread_stop",
				requestId: input.requestId,
				args: input,
				action: "stop",
				...(one && !isFailure(one) ? { threadId: one.id } : {}),
			},
			(bind, bound) => this.act(caller, sets, input, ctx, bound, bind),
		);
	}

	private async named(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: StopInput,
	): Promise<Named | Failure> {
		if (!input.threads?.length === !input.set)
			return fail(
				"invalid_input",
				"Name the threads in `threads`, or pass a `set`: one of the two.",
				"Call again with one of them.",
			);
		const lines: Line[] = [];
		let rows: ThreadRow[];
		if (input.set) {
			const set = sets.get(caller.id, input.set);
			if (!set)
				return fail(
					"not_found",
					"That set is no longer kept.",
					"List the threads again and pass the new `set`.",
				);
			rows = await this.facts.among(caller, set.ids, await caller.mine());
			const others = set.ids.length - rows.length;
			if (others)
				lines.push({
					outcome: "skipped",
					thread: `${others} of the set`,
					why: "not started by you; name them in `threads`",
				});
			if (set.status) {
				const facts = await this.facts.of(rows);
				const left = facts.filter((f) => !set.status?.includes(f.info.status));
				for (const f of left)
					lines.push({
						outcome: "skipped",
						thread: this.name(caller, f.row),
						why: `now ${f.info.status}`,
					});
				const gone = new Set(left.map((f) => f.row.id));
				rows = rows.filter((r) => !gone.has(r.id));
			}
		} else {
			const found = await this.facts.findAll(caller, input.threads ?? []);
			if (found.failures.some((f) => f.failure.error === "not_found"))
				await caller.noteDenied?.("not_found", null);
			if (!found.rows.length) return found.failures[0] as Failure;
			rows = found.rows;
			for (const f of found.failures)
				lines.push({ outcome: "refused", thread: "", why: f.failure.message });
		}
		for (const r of rows)
			if (!isWorkflowLive(r.status))
				lines.push({
					outcome: "skipped",
					thread: this.name(caller, r),
					why: "not running",
				});
		const running = rows.filter((r) => isWorkflowLive(r.status));
		const mine = await this.prisma.investigation.findMany({
			where: {
				AND: [{ id: { in: running.map((r) => r.id) } }, await caller.mine()],
			},
			select: { id: true },
		});
		return { running, mine: new Set(mine.map((m) => m.id)), lines };
	}

	private name(caller: ThreadCaller, r: ThreadRow): string {
		return `${shortId(r.id)} ${titleOf(r)} ${caller.link(threadLink(r))}`;
	}

	/** The turn each thread runs now, by thread. */
	private async turns(
		rows: readonly { id: string }[],
	): Promise<Record<string, string>> {
		const jobs = await this.prisma.job.findMany({
			where: { investigationId: { in: rows.map((r) => r.id) } },
			select: { investigationId: true, payload: true },
		});
		const of = new Map(
			jobs.map((j) => [
				j.investigationId,
				turnIdOf(j.payload, j.investigationId),
			]),
		);
		return Object.fromEntries(rows.map((r) => [r.id, of.get(r.id) ?? "none"]));
	}

	/** Stops the turns in `bound`, or those that run now once `bind` kept them. */
	private async act(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: StopInput,
		ctx: Pick<ToolContext, "approved" | "unasked" | "signal">,
		bound: string | null,
		bind?: (bound: string) => Promise<void>,
	): Promise<ToolOutcome> {
		const named = await this.named(caller, sets, input);
		if (isFailure(named)) return named;
		const { lines, mine } = named;
		const turns = bound
			? (JSON.parse(bound) as Record<string, string>)
			: await this.turns(named.running);
		const asked: ThreadRow[] = [];
		const done: string[] = [];
		const refused = new Map<string, string | Failure>();
		for (const row of named.running) {
			const why = await this.refusal(caller, row, mine.has(row.id), ctx);
			if (why) refused.set(row.id, why);
		}
		const [only] = refused.values();
		const all =
			refused.size > 0 &&
			refused.size === named.running.length &&
			lines.every((l) => l.outcome === "refused");
		// One refusal for everything it named is the answer itself, with its code.
		if (all && !lines.length && isFailureOfAll(refused, only)) return only;
		if (!bound && !all) await bind?.(JSON.stringify(turns));
		for (const row of named.running) {
			const thread = this.name(caller, row);
			const why =
				refused.get(row.id) ??
				// Asked again: stopping the threads before it took time.
				(await this.refusal(caller, row, mine.has(row.id), ctx));
			if (why) {
				lines.push({
					outcome: "refused",
					thread,
					why: typeof why === "string" ? why : why.failure.message,
				});
				continue;
			}
			// A turn that began after the call was allowed is not the one that was meant.
			if ((await this.turns([row]))[row.id] !== turns[row.id]) {
				lines.push({
					outcome: "skipped",
					thread,
					why: "that turn has ended and a newer one runs",
				});
				continue;
			}
			const heard = await stopThread(
				this.investigations,
				this.dispatch,
				row,
				await this.stopper(caller),
			);
			await caller.noteStopped?.(row.id);
			await this.actions.cancelFor(row.id);
			done.push(row.id);
			if (heard === "asked") asked.push(row);
			else lines.push({ outcome: "stopped", thread });
		}
		const slow = await this.stillLive(
			asked.map((r) => r.id),
			ctx.signal,
		);
		for (const r of asked)
			lines.push({
				outcome: slow.has(r.id) ? "stopping" : "stopped",
				thread: this.name(caller, r),
			});
		return said(
			[
				...reported(lines),
				...(await this.startedByThem(caller, done)),
				// Agents that stop a thread to redirect it otherwise forget the second half.
				...(done.length
					? [
							"To give a stopped thread new work, message it with pl_thread_send.",
						]
					: []),
			].join("\n"),
		);
	}

	/** Whose pause it is on the stopped thread. */
	private async stopper(caller: ThreadCaller): Promise<MessageOrigin> {
		const id = caller.id.slice(caller.id.indexOf(":") + 1);
		if (caller.audience === "outside") return { kind: "app", id };
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: { title: true },
		});
		return {
			kind: "thread",
			id,
			...(row?.title ? { name: row.title.slice(0, 200) } : {}),
		};
	}

	private async refusal(
		caller: ThreadCaller,
		row: ThreadRow,
		mine: boolean,
		ctx: Pick<ToolContext, "approved" | "unasked">,
	): Promise<string | Failure | null> {
		if (!mine && ctx.unasked) return "you did not start it";
		// First, so an app that may only look is told that, whoever started the thread.
		const refused = await caller.check("stop", targetOf(row), row.id);
		if (refused) return refused;
		if (
			!mine &&
			caller.audience === "outside" &&
			(await caller.level()) !== "full-access"
		) {
			await caller.noteDenied?.("above_level", row.id);
			return "you did not start it, so only the user can stop it, at its link";
		}
		return null;
	}

	/** The threads still running after a short wait for their turns to end. */
	private async stillLive(
		ids: string[],
		signal: AbortSignal,
	): Promise<ReadonlySet<string>> {
		const until = clock.now() + CONFIRM_MS;
		for (;;) {
			const rows = ids.length
				? await this.prisma.investigation.findMany({
						where: { id: { in: ids } },
						select: { id: true, status: true },
					})
				: [];
			const live = rows.filter((r) => isWorkflowLive(r.status));
			if (!live.length || clock.now() >= until || signal.aborted)
				return new Set(live.map((r) => r.id));
			await clock.sleep(CONFIRM_EVERY_MS);
		}
	}

	private async startedByThem(
		caller: ThreadCaller,
		stopped: string[],
	): Promise<string[]> {
		if (!stopped.length) return [];
		const rows = await this.facts.rows(
			caller,
			{
				AND: [
					{ parentId: { in: stopped }, id: { notIn: stopped } },
					AGENT_STARTED_ROLE,
					{ status: { in: [...LIVE_WORKFLOW_STATUSES] } },
				],
			},
			STILL_RUNNING_NAMED,
		);
		return rows.length
			? [
					"Threads they started that still run:",
					...rows.map((r) => `- ${this.name(caller, r)}`),
				]
			: [];
	}
}

/** Whether every thread was refused by the caller's limits, for the one reason. */
function isFailureOfAll(
	refused: ReadonlyMap<string, string | Failure>,
	first: string | Failure | undefined,
): first is Failure {
	return (
		typeof first === "object" &&
		[...refused.values()].every(
			(r) => typeof r === "object" && r.failure.error === first.failure.error,
		)
	);
}

function reported(lines: Line[]): string[] {
	const counts = OUTCOMES.flatMap((o) => {
		const n = lines.filter((l) => l.outcome === o).length;
		return n ? [`${n} ${o}`] : [];
	});
	return [
		`${counts.join(", ") || "No thread to stop"}.`,
		...lines.map((l) =>
			[
				`- ${l.outcome}`,
				...(l.thread ? [l.thread] : []),
				...(l.why ? [l.why] : []),
			].join(" · "),
		),
	];
}
