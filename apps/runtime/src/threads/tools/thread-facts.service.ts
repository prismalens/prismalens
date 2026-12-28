// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	failureLine,
	HOST_STOP_WORDS,
	isWorkflowLive,
	PrChecksSchema,
	STALL_AFTER_MS,
	type ThreadStatus,
	type ThreadStatusInfo,
} from "@prismalens/wire";
import { sanitizeUntrustedLine } from "../../agents/engine/index.js";
import * as clock from "../../host/clock.js";
import {
	type Failure,
	fail,
	isFailure,
} from "../../integrations/harness/index.js";
import { shownFullName } from "../../projects/repositories/serialize-repository.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import type { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { SIDE_QUESTION } from "../side-question.js";
import {
	type ThreadStatusService,
	turnStartOf,
} from "../thread-status.service.js";
import type { ThreadsService } from "../threads.service.js";
import { threadIdOf, threadLink } from "../tree/tree-text.js";
import type { ThreadCaller, ThreadTarget } from "./caller.js";
import { levelOf } from "./level.js";

const THREAD_ROW = {
	id: true,
	title: true,
	status: true,
	repositoryId: true,
	repository: { select: { fullName: true, url: true, sourceKind: true } },
	scheduleId: true,
	parentId: true,
	createdAt: true,
	startedAt: true,
	completedAt: true,
	updatedAt: true,
	lastActivityAt: true,
	settledAt: true,
	archivedAt: true,
	awaitingApprovalAt: true,
	autoPause: true,
	lastTurnOutcome: true,
	limitResetsAt: true,
	lastVisitedAt: true,
	autoResume: true,
	autoSettle: true,
	harness: true,
	model: true,
	accessLevel: true,
	error: true,
	cutTurnId: true,
} as const satisfies Prisma.ThreadSelect;
export type ThreadRow = Prisma.ThreadGetPayload<{
	select: typeof THREAD_ROW;
}>;

/** A thread as it stands: its one status, since when, and why in a few words. */
export interface ThreadFact {
	row: ThreadRow;
	info: ThreadStatusInfo;
	since: Date | null;
	why: string | null;
	settled: boolean;
	/** Working with no sign of life for longer than what it does explains. */
	quiet: boolean;
}

/** A tool call the turn under way still waits on. */
interface OpenStep {
	name: string;
	at: Date;
}

/** Hidden from every list: side questions, deleted threads, and the threads of a project the user removed. */
export const LISTED: Prisma.ThreadWhereInput = {
	deleteAt: null,
	AND: [
		{ OR: [{ role: null }, { role: { not: SIDE_QUESTION } }] },
		{ OR: [{ repositoryId: null }, { repository: { removedAt: null } }] },
	],
};

/** Its last turn was cut, whatever status outranks that. */
export const wasCut = ({ row, info }: Pick<ThreadFact, "row" | "info">) =>
	info.status === "interrupted" ||
	(!!row.cutTurnId && !isWorkflowLive(row.status));

/** A thread that has nothing more to report by itself. */
const ENDED: ReadonlySet<ThreadStatus> = new Set(["done", "failed", "stopped"]);
export const hasEnded = (f: ThreadFact) => ENDED.has(f.info.status);
/** Working as it should: nothing to tell anyone. */
export const isPlainWork = (f: ThreadFact) =>
	f.info.status === "working" && !f.quiet;

/** Ids one query names: SQLite takes 999 values in all, and a caller's own scope needs some. */
const IDS_AT_ONCE = 300;
const TITLE_CHARS = 80;
const WHY_CHARS = 160;
/** A long build or test run records nothing until it ends, so an open step counts as quiet only after this. */
export const LONG_STEP_MS = 30 * 60_000;
/** Records of a turn looked through for its open step. */
const STEP_LOOKBACK = 200;
/** What a turn that was cut leaves unknown; said wherever its status is. */
export const CUT_WORDS =
	"its turn was cut, and what it was last told may already have been acted on";

const CUT_BY: Record<string, string> = {
	restart: "PrismaLens restarted",
	agent_exit: "its agent exited",
	sign_in: "its agent has to sign in",
	sleep: "this computer slept",
};

const cut = (text: string, n: number) =>
	text.length > n ? `${text.slice(0, n - 1)}…` : text;

/** `2026-12-24T10:32Z`. */
export const at = (d: Date) => `${d.toISOString().slice(0, 16)}Z`;

export function ago(ms: number): string {
	const min = Math.floor(Math.max(0, ms) / 60_000);
	if (min < 1) return "under 1 min";
	if (min < 60) return `${min} min`;
	const h = Math.floor(min / 60);
	return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

export const shortId = (id: string) => id.slice(0, 8);

export const titleOf = (row: { title: string | null }) =>
	`"${cut(sanitizeUntrustedLine(row.title ?? "") || "Untitled", TITLE_CHARS)}"`;

export const activityOf = (r: {
	lastActivityAt: Date | null;
	updatedAt: Date;
}) => r.lastActivityAt ?? r.updatedAt;

export const targetOf = (row: {
	repositoryId: string | null;
	accessLevel: string | null;
}): ThreadTarget => ({
	projectId: row.repositoryId,
	level: levelOf(row.accessLevel),
});

function whyOf(
	row: ThreadRow,
	info: ThreadStatusInfo,
	now: Date,
	step: OpenStep | undefined,
): string | null {
	switch (info.status) {
		case "approval":
			return "waits for the user's approval";
		case "question":
			return "waits for the user's answer";
		case "blocked":
			if (info.host) return HOST_STOP_WORDS[info.host];
			if (info.paused)
				return "automatic updates are paused until the user acts";
			return info.mode
				? failureLine({ mode: info.mode }, row.harness ?? undefined)
				: "its agent's account stopped it";
		case "limited":
			return [
				failureLine(
					{ mode: info.mode ?? "usage_limit" },
					row.harness ?? undefined,
				),
				row.limitResetsAt ? `resets ${at(row.limitResetsAt)}` : null,
			]
				.filter(Boolean)
				.join(", ");
		case "interrupted":
			return `${CUT_BY[info.cause ?? "restart"]}: ${CUT_WORDS}`;
		case "failed":
			if (info.checks)
				return `checks fail on ${info.checks.number ? `PR #${info.checks.number}` : "its pull request"}`;
			return row.error
				? cut(sanitizeUntrustedLine(row.error), WHY_CHARS)
				: null;
		case "waiting": {
			const on = info.waitingOn;
			if (on?.kind === "pr")
				return `waits for ${on.number ? `PR #${on.number}` : "a pull request"}`;
			if (on?.kind === "command")
				return `waits for its command: ${cut(sanitizeUntrustedLine(on.command), WHY_CHARS)}`;
			if (on?.kind === "wake") return `wakes itself ${at(new Date(on.at))}`;
			if (on?.kind === "cron")
				return `next scheduled prompt ${on.nextAt ? at(new Date(on.nextAt)) : on.schedule}`;
			return null;
		}
		case "working": {
			if (step)
				return `a step has run for ${ago(now.getTime() - step.at.getTime())}: ${cut(sanitizeUntrustedLine(step.name), WHY_CHARS)}`;
			if (info.quietSince)
				return `no sign from its agent for ${ago(now.getTime() - Date.parse(info.quietSince))}`;
			return row.status === "pending" ? "not started yet" : null;
		}
		default:
			return null;
	}
}

/** What the thread tools say about threads, read once for every tool. */
export class ThreadFacts {
	constructor(
		private readonly prisma: PrismaService,
		private readonly statuses: ThreadStatusService,
		private readonly threads: ThreadsService,
	) {}

	/** The rows this caller may know of now, newest activity first. */
	async rows(
		caller: ThreadCaller,
		where: Prisma.ThreadWhereInput,
		/** Absent reads every match. */
		take?: number,
	): Promise<ThreadRow[]> {
		const found = await this.prisma.thread.findMany({
			where: { AND: [LISTED, await caller.visible(), where] },
			orderBy: [
				{ lastActivityAt: { sort: "desc", nulls: "last" } },
				{ updatedAt: "desc" },
			],
			take,
			select: THREAD_ROW,
		});
		return found.sort(
			(a, b) =>
				activityOf(b).getTime() - activityOf(a).getTime() ||
				(a.id < b.id ? -1 : 1),
		);
	}

	/** One thread by link, id, its first 8 characters or `starter`. */
	async find(caller: ThreadCaller, key: string): Promise<ThreadRow | Failure> {
		const said = key.trim();
		const starter = said.toLowerCase() === "starter" && caller.starter;
		const id = starter ? await starter() : threadIdOf(said);
		if (starter && !id)
			return fail(
				"invalid_input",
				"No thread started this one.",
				"Pass a thread's link from pl_thread_list instead.",
			);
		if (id && id === caller.self)
			return fail(
				"invalid_input",
				"That is this thread itself.",
				"Name another thread.",
			);
		const short = /^[0-9a-f]{8}$/i.test(said) ? said.toLowerCase() : null;
		const found =
			id || short
				? await this.rows(
						caller,
						{ id: id ?? { startsWith: short as string } },
						5,
					)
				: [];
		if (found.length > 1)
			return fail(
				"ambiguous",
				`${short} fits ${found.length} threads: ${found.map((r) => `${titleOf(r)} (${caller.link(threadLink(r))})`).join(", ")}.`,
				"Call again with the link of the one you mean.",
			);
		return (
			found[0] ??
			fail(
				"not_found",
				`No thread "${cut(sanitizeUntrustedLine(said), 60)}" that you can read.`,
				"Pass a link or id from pl_thread_list.",
			)
		);
	}

	/** Several threads by name, each once, and a line for each name that found none. */
	async findAll(
		caller: ThreadCaller,
		keys: readonly string[],
	): Promise<{ rows: ThreadRow[]; failures: Failure[] }> {
		const rows = new Map<string, ThreadRow>();
		const failures: Failure[] = [];
		for (const key of new Set(keys)) {
			const found = await this.find(caller, key);
			if (isFailure(found)) failures.push(found);
			else rows.set(found.id, found);
		}
		return { rows: [...rows.values()], failures };
	}

	async of(rows: ThreadRow[], now = clock.date()): Promise<ThreadFact[]> {
		const out: ThreadFact[] = [];
		for (let i = 0; i < rows.length; i += IDS_AT_ONCE)
			out.push(...(await this.some(rows.slice(i, i + IDS_AT_ONCE), now)));
		return out;
	}

	private async some(rows: ThreadRow[], now: Date): Promise<ThreadFact[]> {
		const ids = rows.map((r) => r.id);
		const active = rows.map((r) => ({ ...r, lastActivityAt: activityOf(r) }));
		const [statuses, asked, jobs] = await Promise.all([
			this.statuses.statuses(active, now),
			this.prisma.toolAsk.findMany({
				where: { threadId: { in: ids }, status: "open" },
				orderBy: { openedAt: "desc" },
				select: { threadId: true, openedAt: true },
			}),
			this.prisma.job.findMany({
				where: { threadId: { in: ids } },
				select: {
					threadId: true,
					status: true,
					runAt: true,
					claimedAt: true,
					finishedAt: true,
				},
			}),
		]);
		// Ordered newest first, so the oldest open ask is the one kept: how long the user has been waited for.
		const askedAt = new Map(asked.map((a) => [a.threadId, a.openedAt]));
		const ran = new Map(jobs.map((j) => [j.threadId, j]));
		const settled = await this.threads.settledOf(active, statuses, now);
		return Promise.all(
			rows.map(async (row) => {
				const info = statuses.get(row.id) ?? { status: "done" as const };
				const step = info.quietSince ? await this.openStep(row.id) : undefined;
				const quietAt = info.quietSince
					? new Date(
							Date.parse(info.quietSince) +
								(step ? LONG_STEP_MS : STALL_AFTER_MS),
						)
					: null;
				const quiet = !!quietAt && quietAt <= now;
				return {
					row,
					info,
					since: quiet
						? quietAt
						: sinceOf(row, info, askedAt.get(row.id), ran.get(row.id), now),
					why:
						[
							whyOf(row, info, now, step),
							info.status !== "interrupted" && wasCut({ row, info })
								? CUT_WORDS
								: null,
						]
							.filter(Boolean)
							.join("; ") || null,
					settled: settled.has(row.id),
					quiet,
				};
			}),
		);
	}

	/** The longest-running call of this thread's turn that has no result yet. */
	private async openStep(threadId: string): Promise<OpenStep | undefined> {
		const rows = await this.prisma.$queryRaw<{ event: string }[]>`
			SELECT event FROM thread_events
			WHERE threadId = ${threadId} AND foldedBy IS NULL
				AND json_extract(event, '$.kind') IN ('agent_step', 'tool_result', 'turn_input')
			ORDER BY ordinal DESC LIMIT ${STEP_LOOKBACK}`;
		const ended = new Set<string>();
		const open = new Map<string, OpenStep>();
		for (const { event } of rows) {
			const e = safeParseJsonObject(event) as CanonicalEvent | null;
			if (e?.kind === "turn_input") break;
			if (e?.kind === "tool_result") ended.add(e.result.toolCallId);
			if (e?.kind !== "agent_step") continue;
			for (const c of e.toolCalls)
				if (!ended.has(c.toolCallId))
					// Read newest first: the newest record names the call, the oldest dates it.
					open.set(c.toolCallId, {
						name: open.get(c.toolCallId)?.name ?? c.name,
						at: new Date(e.ts),
					});
		}
		return [...open.values()].sort((a, b) => +a.at - +b.at)[0];
	}

	/** Those of `ids` that the caller may still know of and `where` allows. */
	async among(
		caller: ThreadCaller,
		ids: readonly string[],
		where: Prisma.ThreadWhereInput = {},
	): Promise<ThreadRow[]> {
		const out: ThreadRow[] = [];
		for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
			const some = ids.slice(i, i + IDS_AT_ONCE);
			out.push(
				...(await this.rows(
					caller,
					{ AND: [{ id: { in: some } }, where] },
					some.length,
				)),
			);
		}
		return out;
	}

	/** The facts of these threads that the caller may still know of, in the order given. */
	async byIds(caller: ThreadCaller, ids: readonly string[]) {
		const rows = await this.among(caller, ids);
		const facts = new Map((await this.of(rows)).map((f) => [f.row.id, f]));
		return ids.flatMap((id) => facts.get(id) ?? []);
	}

	/** One line per thread, for a list or a wait. */
	async lines(caller: ThreadCaller, facts: ThreadFact[]): Promise<string[]> {
		const ids = facts.map((f) => f.row.id);
		const [branches, prs] = await Promise.all([
			this.branches(ids),
			this.pullRequests(ids),
		]);
		return facts.map((f) =>
			[
				`${shortId(f.row.id)} ${titleOf(f.row)}`,
				statusLine(f),
				...(f.settled ? ["settled"] : []),
				...(f.row.archivedAt ? ["archived"] : []),
				...(caller.audience === "outside" && f.row.repository
					? [
							`project ${sanitizeUntrustedLine(shownFullName(f.row.repository))}`,
						]
					: []),
				...(branches.get(f.row.id) ?? []),
				...(prs.get(f.row.id) ?? []),
				caller.link(threadLink(f.row)),
			].join(" · "),
		);
	}

	private async branches(ids: string[]): Promise<Map<string, string[]>> {
		const rows = await this.prisma.thread.findMany({
			where: { id: { in: ids } },
			select: { id: true, workspace: true },
		});
		return new Map(
			rows.map((r) => {
				const repos = safeParseJsonObject(r.workspace)?.repos;
				const names = (Array.isArray(repos) ? repos : []).flatMap((repo) => {
					const branch = (repo as { branch?: unknown } | null)?.branch;
					return typeof branch === "string" && branch ? [branch] : [];
				});
				const unique = [...new Set(names)];
				return [r.id, unique.length ? [`branch ${unique.join(", ")}`] : []];
			}),
		);
	}

	/** Each thread's newest pull request, as last stored. */
	private async pullRequests(ids: string[]): Promise<Map<string, string[]>> {
		const rows = await this.prisma.pullRequest.findMany({
			where: { threadId: { in: ids } },
			orderBy: { createdAt: "asc" },
			select: {
				threadId: true,
				number: true,
				state: true,
				checks: true,
			},
		});
		return new Map(
			rows.map((r) => {
				const checks = PrChecksSchema.safeParse(safeParseJsonObject(r.checks));
				return [
					r.threadId,
					[
						`PR #${r.number} ${r.state}${checks.success ? `, checks ${checks.data.state}` : ""}`,
					],
				];
			}),
		);
	}
}

/** "working since 2026-12-24T10:32Z (4 min): not started yet". */
export function statusLine(f: ThreadFact, now = clock.now()): string {
	const since = f.since
		? ` since ${at(f.since)} (${ago(now - f.since.getTime())})`
		: "";
	return `${f.info.status}${since}${f.why ? `: ${f.why}` : ""}`;
}

function sinceOf(
	row: ThreadRow,
	info: ThreadStatusInfo,
	askedAt: Date | undefined,
	job:
		| {
				status: string;
				runAt: Date;
				claimedAt: Date | null;
				finishedAt: Date | null;
		  }
		| undefined,
	now: Date,
): Date | null {
	if (info.status === "approval" || info.status === "question")
		return askedAt ?? row.awaitingApprovalAt ?? activityOf(row);
	if (info.status === "working") {
		// `startedAt` is the first turn's: a queued message counts from when it was queued.
		const turn = job ? turnStartOf(job, now) : null;
		return turn ?? job?.claimedAt ?? row.startedAt ?? row.createdAt;
	}
	// A stopped follow-up puts back the end of the turn before it, so the job says when this one ended.
	const ends = [row.completedAt, job?.finishedAt].filter((d) => !!d);
	return ends.length
		? new Date(Math.max(...ends.map((d) => d.getTime())))
		: activityOf(row);
}
