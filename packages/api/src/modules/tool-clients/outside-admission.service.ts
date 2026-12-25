// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import { HttpException, Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/agent-host";
import { HARNESS_IDS, type HarnessId } from "@prismalens/config/harness";
import {
	AccessLevelSchema,
	InvestigationJobDataSchema,
	LIVE_WORKFLOW_STATUSES,
	type MessageOrigin,
	StartThreadSchema,
	type StopResultSchema,
} from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import type { z } from "zod";
import { date, now, sleep } from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { readPreview } from "../../core/previews/preview-state.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	APP_GONE,
	DispatchService,
	type FollowUpBefore,
	FollowUpRefused,
	limitResumes,
} from "../../infrastructure/dispatch/dispatch.service.js";
import {
	appOf,
	pressedByPerson,
} from "../../infrastructure/dispatch/message-origin.js";
import {
	passOf,
	QUEUE_PREVIEW,
	usesPass,
} from "../../infrastructure/queue/thread-queue.js";
import {
	followUpBlockedReason,
	InvestigationsService,
} from "../investigations/investigations.service.js";
import { stopThread } from "../investigations/stop-thread.js";
import type {
	Admitted,
	BusyWhy,
	NotAdmitted,
	SendArgs,
	StartArgs,
} from "../thread-tools/caller.js";
import { LISTED } from "../thread-tools/thread-facts.service.js";
import { LIVE_SUB_STATES } from "../threads/pr-subscriptions/ends.js";
import { isSettled } from "../threads/settled.js";
import { ThreadsService } from "../threads/threads.service.js";
import { may, type ToolClientAction, type ToolClientTarget } from "./grant.js";
import type { AppCall } from "./outside-door.js";
import { record, type Tx } from "./tool-clients.service.js";

const logger = new Logger({ context: "OutsideAdmission" });

/** Turns one app may have running at once. */
export const RUNNING_MAX = 4;
const REQUEST_DAYS = 30;
const STOP_MS = 10_000;
const STOP_LOOK_MS = 200;
const MAY_NOT = "The app that asked for this may no longer do it.";
const TURNED_OFF = "Connected apps is turned off, so this didn't run.";

type StopResult = z.infer<typeof StopResultSchema>;

/** Ends the admission's transaction with nothing written. */
class Stopped extends Error {
	constructor(readonly answer: Admitted | NotAdmitted) {
		super("not admitted");
	}
}

/**
 * Why an idle thread takes no message from this app now; null when it does. A hold lets through the
 * app's first message after its own Stop.
 */
async function heldFrom(
	tx: Tx,
	{ clientId }: AppCall,
	threadId: string,
): Promise<BusyWhy | null> {
	const row = await tx.investigation.findUniqueOrThrow({
		where: { id: threadId },
		select: {
			pausedAt: true,
			pausedBy: true,
			pausedCause: true,
			pausedPass: true,
		},
	});
	if (row.pausedAt) {
		if (row.pausedPass === passOf({ kind: "app", id: clientId })) return null;
		const by = row.pausedBy
			? (JSON.parse(row.pausedBy) as MessageOrigin).kind
			: null;
		return by === "person" && row.pausedCause === "stop"
			? "stopped_by_user"
			: "stopped";
	}
	const waiting = await tx.queueItem.count({
		where: { investigationId: threadId, state: "waiting" },
	});
	if (waiting) return "messages_wait";
	const on = (await readPreview(tx, QUEUE_PREVIEW)) === "on";
	return on && (await limitResumes(tx, threadId)) ? "usage_limit" : null;
}

/** What a send clears from its thread, kept to put back when no agent takes it. */
interface Rest extends Omit<FollowUpBefore, "updatedAt"> {
	settled: { at: string; teardownAt: string | null } | null;
}

export interface Request {
	app: AppCall;
	tool: string;
	key: string;
	argsHash: string;
}

/**
 * Starts and sends of outside apps. What decides one is read, and its request row written, in the
 * transaction that queues the turn: so a request counts once, whatever is cut in between.
 */
@Injectable()
export class OutsideAdmission {
	constructor(
		private readonly prisma: PrismaService,
		private readonly threads: ThreadsService,
		private readonly dispatch: DispatchService,
		private readonly harness: HarnessService,
		private readonly investigations: InvestigationsService,
	) {
		this.dispatch.appRefusal = turnRefusal;
		this.dispatch.takeBackQueued = () => this.cancelQueued();
	}

	async start(
		app: AppCall,
		args: StartArgs,
		requestId: string,
	): Promise<Admitted | NotAdmitted> {
		const request = requestOf(app, "start", requestId, args);
		return this.once(request, null, async () => {
			const threadId = randomUUID();
			const agent = HARNESS_IDS.find((id) => id === args.agent);
			if (args.agent && !agent)
				throw new Stopped({
					code: "refused",
					message: `No agent "${args.agent}". Use one of: ${HARNESS_IDS.join(", ")}.`,
				});
			const level = args.level ?? (await this.levelFor(app, agent));
			const target = { projectId: args.projectId, level };
			await this.prisma.$transaction((tx) => decide(tx, app, "start", target));
			const input = StartThreadSchema.safeParse({
				subject: args.projectId
					? { kind: "project", repositoryId: args.projectId }
					: { kind: "none" },
				attemptId: threadId,
				text: args.text,
				...(agent ? { harness: agent } : {}),
				...(args.model !== undefined ? { model: args.model } : {}),
				...(args.effort !== undefined ? { effort: args.effort } : {}),
				accessLevel: level,
				...(args.workIn ? { workIn: args.workIn } : {}),
				rememberWorkIn: false,
			});
			if (!input.success)
				throw new Stopped({
					code: "refused",
					message: input.error.issues[0]?.message ?? "This can't be started.",
				});
			await this.threads.start(input.data, undefined, undefined, {
				origin: await this.originOf(app),
				admit: async (tx, id) => {
					await admitIn(tx, request, id, target);
					await tx.investigation.update({
						where: { id },
						data: {
							toolClientId: app.clientId,
							...(args.title ? { title: args.title, titleSetBy: "agent" } : {}),
						},
					});
				},
			});
			return { state: "started", threadId, replayed: false };
		});
	}

	async send(
		app: AppCall,
		args: SendArgs,
		requestId: string,
	): Promise<Admitted | NotAdmitted> {
		const request = requestOf(app, "send", requestId, args);
		return this.once(request, args.threadId, async () => {
			const { threadId } = args;
			await this.prisma.$transaction(async (tx) => {
				await decide(tx, app, "send", await targetOf(tx, threadId));
				const row = await tx.investigation.findUniqueOrThrow({
					where: { id: threadId },
				});
				if (isLive(row.status))
					throw new Stopped({
						code: "busy",
						why: row.awaitingApprovalAt ? "asking" : "working",
					});
				const why = await heldFrom(tx, app, threadId);
				if (why) throw new Stopped({ code: "busy", why });
				const blocked = followUpBlockedReason(row);
				if (blocked) throw new Stopped({ code: "refused", message: blocked });
			});
			const resumed = await this.dispatch.resumeInvestigation(
				threadId,
				{ text: args.text, origin: await this.originOf(app) },
				"queue",
				"chat",
				[],
				{},
				undefined,
				{
					admit: async (tx, level, before) => {
						const target = await targetOf(tx, threadId);
						const row = await tx.investigation.findUniqueOrThrow({
							where: { id: threadId },
							select: {
								settledAt: true,
								lastActivityAt: true,
								teardownAt: true,
							},
						});
						const settled = isSettled({ ...row, updatedAt: before.updatedAt });
						await admitIn(
							tx,
							request,
							threadId,
							// The turn runs at `level`; the thread may have been raised since that was read.
							{ ...target, level: higher(target.level, level ?? null) },
							restOf(before, settled ? row : null),
						);
						if (!args.reopen && settled) throw new Stopped({ code: "settled" });
						const why = await heldFrom(tx, app, threadId);
						if (why) throw new Stopped({ code: "busy", why });
						await usesPass(tx, threadId, { kind: "app", id: app.clientId });
						// Its settling can still be undone, and would end what now runs.
						await tx.investigation.update({
							where: { id: threadId },
							data: { teardownAt: null },
						});
					},
				},
			);
			if (!resumed) throw new Stopped({ code: "busy", why: "working" });
			return { state: "started", threadId, replayed: false };
		});
	}

	/** Threads whose turn this app set off, queued ones too: what its limit counts. */
	async running(clientId: string): Promise<string[]> {
		return this.prisma.$transaction((tx) => runningOf(tx, clientId, null));
	}

	/** Those an agent has taken: what a Disconnect leaves running. */
	async taken(clientId: string): Promise<string[]> {
		return this.prisma.$transaction((tx) =>
			runningOf(tx, clientId, null, true),
		);
	}

	/** Stops the turns this app set off that run now, at the person's word; waits 10 s for them to end. */
	async stopRunning(clientId: string): Promise<StopResult[]> {
		const ids = await this.taken(clientId);
		await Promise.all(
			ids.map(async (id) => {
				const row = await this.prisma.investigation.findUnique({
					where: { id },
					select: { id: true, status: true },
				});
				if (row)
					await stopThread(this.investigations, this.dispatch, row, null);
			}),
		);
		const until = now() + STOP_MS;
		let left = await this.taken(clientId);
		while (left.some((id) => ids.includes(id)) && now() < until) {
			await sleep(STOP_LOOK_MS);
			left = await this.taken(clientId);
		}
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: ids } },
			select: {
				id: true,
				title: true,
				wakes: {
					where: { state: "pending", stoppedAt: null },
					select: { kind: true },
				},
				cronJobs: {
					where: {
						stoppedAt: null,
						OR: [
							{ nextAt: { not: null }, pausedAt: null },
							{ pendingSince: { not: null } },
						],
					},
					select: { id: true },
				},
				treeWaits: { select: { targetId: true } },
				prSubscriptions: {
					where: { state: { in: [...LIVE_SUB_STATES] }, stoppedAt: null },
					select: { id: true },
				},
			},
		});
		return rows.map((r) => {
			const pr = r.wakes.filter((w) => w.kind.startsWith("pr_")).length;
			return {
				thread: { id: r.id, title: r.title ?? "" },
				result: left.includes(r.id) ? "not_stopped" : "stopped",
				wakes: [
					...(r.wakes.length > pr || r.cronJobs.length
						? (["timer"] as const)
						: []),
					...(pr || r.prSubscriptions.length
						? (["pull_request"] as const)
						: []),
					...(r.treeWaits.length ? (["thread"] as const) : []),
				],
			};
		});
	}

	/**
	 * Cancels what an app queued, no agent has taken, and its sign-in or limits no longer allow.
	 * Read from the stored state, so it is also right at a start after a stop between the two. A
	 * person's own Resume or Retry now stands.
	 */
	async cancelQueued(): Promise<void> {
		const jobs = await this.prisma.job.findMany({
			where: { status: "pending" },
			select: { investigationId: true, payload: true },
		});
		for (const { investigationId: id, payload } of jobs) {
			const data = jobOf(payload);
			const clientId = data && appOf(data);
			if (!clientId || pressedByPerson(data.resume)) continue;
			// One that fails stays queued, and the dispatcher asks again before it runs; the others still end.
			try {
				const refused = await this.prisma.$transaction((tx) =>
					turnRefusal(tx, clientId, id),
				);
				if (!refused) continue;
				// A continuation of a turn the agent had taken: what that turn cleared stays cleared.
				const own = !data.resume?.restart && !data.app;
				await this.dispatch.withdrawQueued(
					id,
					refused,
					own ? (tx) => putBack(tx, clientId, id) : undefined,
				);
			} catch (e) {
				logger.error("Could not cancel a queued turn", e);
			}
		}
	}

	/** Finished requests of threads that rest, past their age. A key used again after that is new. */
	async prune(): Promise<void> {
		const oldest = new Date(date().getTime() - REQUEST_DAYS * 86_400_000);
		const live = await this.prisma.investigation.findMany({
			where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
			select: { id: true },
		});
		await this.prisma.toolClientRequest.deleteMany({
			where: {
				AND: [
					{
						OR: [
							{ finishedAt: { lt: oldest } },
							{ finishedAt: null, createdAt: { lt: oldest } },
						],
					},
					{
						OR: [
							{ targetId: null },
							{ targetId: { notIn: live.map((r) => r.id) } },
						],
					},
				],
			},
		});
	}

	private async once(
		request: Request,
		threadId: string | null,
		act: () => Promise<Admitted>,
	): Promise<Admitted | NotAdmitted> {
		const before = await this.prisma.$transaction((tx) => earlier(tx, request));
		if (before) return before;
		let answer: NotAdmitted;
		try {
			return await act();
		} catch (error) {
			const refused = refusalOf(error);
			if (!refused) throw error;
			if ("state" in refused) return refused;
			answer = refused;
		}
		// The same request may have been admitted meanwhile, and this one refused for its turn.
		const meanwhile = await this.prisma.$transaction((tx) =>
			earlier(tx, request),
		);
		if (meanwhile) return meanwhile;
		await this.noteRefusal(request.app, answer, threadId);
		return answer;
	}

	/** After the transaction, which a refusal rolls back. */
	private async noteRefusal(
		{ clientId }: AppCall,
		{ code }: NotAdmitted,
		threadId: string | null,
	): Promise<void> {
		if (
			code === "busy" ||
			code === "settled" ||
			code === "refused" ||
			code === "request_id_conflict"
		)
			return;
		await this.prisma
			.$transaction((tx) =>
				record(
					tx,
					clientId,
					{
						what: "denied",
						reason: code,
						by: "app",
						threadId: code === "not_found" ? null : threadId,
					},
					date(),
				),
			)
			.catch((e) => logger.warn("Could not record a refusal", e));
	}

	private async originOf({ clientId }: AppCall): Promise<MessageOrigin> {
		const client = await this.prisma.toolClient.findUnique({
			where: { id: clientId },
			select: { name: true },
		});
		return {
			kind: "app",
			id: clientId,
			...(client ? { name: client.name } : {}),
		};
	}

	private async levelFor(
		{ clientId }: AppCall,
		harness: HarnessId | undefined,
	): Promise<AccessLevel> {
		const chosen = await this.harness.resolveSelection(
			harness ? { harness } : {},
			{ personStarted: true },
		);
		if (!chosen.runnable)
			throw new Stopped({ code: "refused", message: chosen.reason });
		const [{ accessLevel }, client] = await Promise.all([
			this.harness.effectiveChoice(chosen.harness),
			this.prisma.toolClient.findUnique({
				where: { id: clientId },
				select: { level: true },
			}),
		]);
		const limit = AccessLevelSchema.safeParse(client?.level).data;
		if (!limit) return accessLevel;
		return rank(accessLevel) < rank(limit) ? accessLevel : limit;
	}
}

const isLive = (status: string): boolean =>
	LIVE_WORKFLOW_STATUSES.some((s) => s === status);

const restOf = (
	{ cutTurnId, cutCause, error, endedNote }: FollowUpBefore,
	settled: { settledAt: Date | null; teardownAt: Date | null } | null,
): Rest => ({
	cutTurnId,
	cutCause,
	error,
	endedNote,
	settled: settled?.settledAt
		? {
				at: settled.settledAt.toISOString(),
				teardownAt: settled.teardownAt?.toISOString() ?? null,
			}
		: null,
});

const rank = (level: AccessLevel): number => ACCESS_LEVELS.indexOf(level);

/** Null, an unknown level, is above all: it counts as full access. */
function higher(
	a: AccessLevel | null,
	b: AccessLevel | null,
): AccessLevel | null {
	if (a === null || b === null) return null;
	return rank(a) > rank(b) ? a : b;
}

export function requestOf<T extends string>(
	app: AppCall,
	tool: T,
	key: string,
	args: object,
): Request & { tool: T } {
	const given = Object.entries(args)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : 1));
	const argsHash = createHash("sha256")
		.update(JSON.stringify([tool, given]))
		.digest("hex");
	return { app, tool, key, argsHash };
}

/** What this request was answered before, or null. Nothing is told to a sign-in that ended. */
async function earlier(
	tx: Tx,
	{ app, key, argsHash }: Request,
): Promise<Admitted | NotAdmitted | null> {
	const row = await tx.toolClientRequest.findUnique({
		where: { toolClientId_key: { toolClientId: app.clientId, key } },
	});
	if (!row) return null;
	const client = await tx.toolClient.findUnique({
		where: { id: app.clientId },
	});
	if (!client || may(client, app.signInId, "read", null, date()).ok === false)
		return { code: "off" };
	if (row.argsHash !== argsHash || !row.targetId)
		return { code: "request_id_conflict" };
	return { state: "started", threadId: row.targetId, replayed: true };
}

async function decide(
	tx: Tx,
	app: AppCall,
	action: ToolClientAction,
	target: ToolClientTarget,
): Promise<void> {
	if (!(await switchedOn(tx))) throw new Stopped({ code: "off" });
	const client = await tx.toolClient.findUnique({
		where: { id: app.clientId },
	});
	if (!client) throw new Stopped({ code: "off" });
	const verdict = may(client, app.signInId, action, target, date());
	if (!verdict.ok) throw new Stopped({ code: verdict.code });
}

/** Throws when the switch can't be read, so what is queued waits: nobody turned it off. */
async function switchedOn(tx: Tx): Promise<boolean> {
	const state = await readPreview(tx, "connected-apps");
	if (state === "unreadable")
		throw new Error("the switch of connected apps can't be read");
	return state === "on";
}

/** The last word on one request, in the transaction that queues its turn. */
async function admitIn(
	tx: Tx,
	request: Request & { tool: "start" | "send" },
	threadId: string,
	target: ToolClientTarget,
	rest?: Rest,
): Promise<void> {
	const { app, tool, key, argsHash } = request;
	const before = await earlier(tx, request);
	if (before) throw new Stopped(before);
	await decide(tx, app, tool, target);
	if ((await runningOf(tx, app.clientId, threadId)).length >= RUNNING_MAX)
		throw new Stopped({ code: "limit_reached" });
	const now = date();
	await tx.toolClientRequest.create({
		data: {
			toolClientId: app.clientId,
			signInId: app.signInId,
			key,
			tool,
			argsHash,
			targetId: threadId,
			state: "done",
			...(rest ? { result: JSON.stringify(rest) } : {}),
			createdAt: now,
			finishedAt: now,
		},
	});
	const what = tool === "start" ? "started" : "sent";
	await record(tx, app.clientId, { what, by: "app", threadId }, now);
}

/** The thread's project and stored level; one no list shows is refused as one that isn't there. */
async function targetOf(tx: Tx, threadId: string): Promise<ToolClientTarget> {
	const row = await tx.investigation.findFirst({
		where: { AND: [{ id: threadId }, LISTED] },
		select: { repositoryId: true, accessLevel: true },
	});
	if (!row) throw new Stopped({ code: "not_found" });
	return {
		projectId: row.repositoryId,
		level: AccessLevelSchema.safeParse(row.accessLevel).data ?? null,
	};
}

/** Why the turn an app set off in this thread may not run now, or null: the switch, its sign-in and its limits as they are. */
async function turnRefusal(
	tx: Tx,
	clientId: string,
	threadId: string,
): Promise<string | null> {
	if (!(await switchedOn(tx))) return TURNED_OFF;
	const client = await tx.toolClient.findUnique({ where: { id: clientId } });
	const request = await tx.toolClientRequest.findFirst({
		where: {
			toolClientId: clientId,
			targetId: threadId,
			tool: { in: ["start", "send"] },
		},
		orderBy: { createdAt: "desc" },
		select: { signInId: true },
	});
	const thread = await tx.investigation.findUnique({
		where: { id: threadId },
		select: { repositoryId: true, accessLevel: true },
	});
	const job = await tx.job.findUnique({
		where: { investigationId: threadId },
		select: { payload: true },
	});
	if (!client || !request || !thread) return APP_GONE;
	const stored = AccessLevelSchema.safeParse(thread.accessLevel).data ?? null;
	const queued = job && jobOf(job.payload)?.accessLevel;
	const target = {
		projectId: thread.repositoryId,
		level: queued ? higher(stored, queued) : stored,
	};
	const verdict = may(client, request.signInId, "send", target, date());
	if (verdict.ok) return null;
	return verdict.code === "off" ? APP_GONE : MAY_NOT;
}

/** What the cancelled message had cleared: the person's Resume of a cut turn, and a settling. */
async function putBack(
	tx: Tx,
	clientId: string,
	threadId: string,
): Promise<void> {
	const request = await tx.toolClientRequest.findFirst({
		where: { toolClientId: clientId, targetId: threadId, tool: "send" },
		orderBy: { createdAt: "desc" },
		select: { result: true },
	});
	if (!request?.result) return;
	const { settled, ...rest } = JSON.parse(request.result) as Rest;
	const row = await tx.investigation.findUniqueOrThrow({
		where: { id: threadId },
		select: { settledAt: true },
	});
	const again = settled && row.settledAt?.toISOString() === settled.at;
	await tx.investigation.update({
		where: { id: threadId },
		data: {
			...rest,
			// The cancelled message's own line is newer than the settling, which counts from now.
			...(again
				? {
						settledAt: date(),
						teardownAt: settled.teardownAt && new Date(settled.teardownAt),
					}
				: {}),
			updatedAt: date(),
		},
	});
}

async function runningOf(
	tx: Tx,
	clientId: string,
	except: string | null,
	taken = false,
): Promise<string[]> {
	const live = await tx.investigation.findMany({
		where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
		select: { id: true },
	});
	const jobs = await tx.job.findMany({
		where: {
			investigationId: { in: live.map((r) => r.id) },
			...(taken ? { status: { not: "pending" } } : {}),
		},
		select: { investigationId: true, payload: true },
	});
	return jobs.flatMap(({ investigationId: id, payload }) => {
		const data = id === except ? null : jobOf(payload);
		return data && appOf(data) === clientId ? [id] : [];
	});
}

function jobOf(payload: string) {
	try {
		return InvestigationJobDataSchema.parse(JSON.parse(payload));
	} catch {
		return null;
	}
}

/** Null: a fault of ours, not a refusal. */
function refusalOf(error: unknown): Admitted | NotAdmitted | null {
	if (error instanceof Stopped) return error.answer;
	if (error instanceof ORPCError)
		return error.status >= 500
			? null
			: error.code === "NOT_FOUND"
				? { code: "not_found" }
				: { code: "refused", message: error.message };
	if (error instanceof FollowUpRefused)
		return { code: "refused", message: error.message };
	if (error instanceof HttpException && error.getStatus() < 500)
		return { code: "refused", message: error.message };
	return null;
}
