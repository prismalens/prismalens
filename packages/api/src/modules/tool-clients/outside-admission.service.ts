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
} from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import { date } from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	DispatchService,
	type FollowUpBefore,
	FollowUpRefused,
} from "../../infrastructure/dispatch/dispatch.service.js";
import { appOf } from "../../infrastructure/dispatch/message-origin.js";
import {
	followUpBlockedReason,
	InvestigationsService,
} from "../investigations/investigations.service.js";
import { isSettled } from "../threads/settled.js";
import { ThreadsService } from "../threads/threads.service.js";
import {
	may,
	type Refusal,
	type ToolClientAction,
	type ToolClientTarget,
} from "./grant.js";
import type { AppCall } from "./outside-door.js";
import { record, type Tx } from "./tool-clients.service.js";

const logger = new Logger({ context: "OutsideAdmission" });

/** Turns one app may have running at once. */
export const RUNNING_MAX = 4;
const REQUEST_DAYS = 30;
const OFF_REASON = "The app that asked for this was disconnected.";

export interface AppStart {
	/** Null: a thread with no project. */
	projectId: string | null;
	text: string;
	title?: string;
	/** Where it works; absent is the project's remembered choice. */
	workIn?: "worktree" | "checkout";
	agent?: string;
	model?: string | null;
	effort?: string | null;
	/** Absent: the person's own default, or the app's limit when that is lower. */
	level?: AccessLevel;
}

export interface AppSend {
	threadId: string;
	text: string;
	/** Goes on with a settled thread. */
	reopen?: boolean;
}

export type Admitted =
	/** `replayed`: this request was admitted before, and nothing was done now. */
	{ state: "started"; threadId: string; replayed: boolean };

export type NotAdmitted =
	| {
			code:
				| Refusal
				| "limit_reached"
				| "busy"
				| "settled"
				| "request_id_conflict";
	  }
	/** What the person's own start or message would have been told. */
	| { code: "refused"; message: string };

/** Ends the admission's transaction with nothing written. */
class Stopped extends Error {
	constructor(readonly answer: Admitted | NotAdmitted) {
		super("not admitted");
	}
}

/** What a send clears from its thread, kept to put back when no agent takes it. */
interface Rest extends Omit<FollowUpBefore, "updatedAt"> {
	settled: { at: string; teardownAt: string | null } | null;
}

interface Request {
	app: AppCall;
	tool: "start" | "send";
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
		private readonly investigations: InvestigationsService,
		private readonly harness: HarnessService,
	) {}

	async start(
		app: AppCall,
		args: AppStart,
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
		args: AppSend,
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
				if (isLive(row.status)) throw new Stopped({ code: "busy" });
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
						// Its settling can still be undone, and would end what now runs.
						await tx.investigation.update({
							where: { id: threadId },
							data: { teardownAt: null },
						});
					},
				},
			);
			if (!resumed) throw new Stopped({ code: "busy" });
			return { state: "started", threadId, replayed: false };
		});
	}

	/** Threads whose turn this app set off and that run now. */
	async running(clientId: string): Promise<string[]> {
		return this.prisma.$transaction((tx) => runningOf(tx, clientId, null));
	}

	/**
	 * Cancels what a disconnected app queued and no agent has taken. Read from the stored state, so
	 * it is also right at a start after a stop between the two. A person's own Resume stands.
	 */
	async cancelQueued(): Promise<void> {
		const jobs = await this.prisma.job.findMany({
			where: { status: "pending" },
			select: { investigationId: true, payload: true },
		});
		for (const { investigationId: id, payload } of jobs) {
			const data = jobOf(payload);
			const clientId = data && appOf(data);
			if (!clientId || data.resume?.restart?.by === "operator") continue;
			if (await this.stillIn(clientId, id)) continue;
			if (!(await this.dispatch.cancelPendingJob(id))) continue;
			if (await this.dispatch.restoreFollowUp(id, OFF_REASON, "stopped"))
				await this.putBack(clientId, id);
			else await this.investigations.cancelPending(id);
		}
	}

	/** What the cancelled message had cleared: the person's Resume of a cut turn, and a settling. */
	private async putBack(clientId: string, threadId: string): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const request = await tx.toolClientRequest.findFirst({
				where: { toolClientId: clientId, targetId: threadId, tool: "send" },
				orderBy: { createdAt: "desc" },
				select: { result: true },
			});
			if (!request?.result) return;
			const { settled, ...rest } = JSON.parse(request.result) as Rest;
			const row = await tx.investigation.findUnique({
				where: { id: threadId },
				select: { status: true, settledAt: true },
			});
			if (!row || isLive(row.status)) return;
			// The cancelled message's line is newer than the settling, so the settling counts from now.
			const again = settled && row.settledAt?.toISOString() === settled.at;
			await tx.investigation.update({
				where: { id: threadId },
				data: {
					...rest,
					...(again
						? {
								settledAt: date(),
								teardownAt: settled.teardownAt && new Date(settled.teardownAt),
							}
						: {}),
					updatedAt: date(),
				},
			});
		});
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
				finishedAt: { lt: oldest },
				OR: [
					{ targetId: null },
					{ targetId: { notIn: live.map((r) => r.id) } },
				],
			},
		});
	}

	/** Whether the sign-in that set off this thread's turn still holds. */
	private async stillIn(clientId: string, threadId: string): Promise<boolean> {
		const [client, request] = await Promise.all([
			this.prisma.toolClient.findUnique({
				where: { id: clientId },
				select: { offAt: true, signInId: true },
			}),
			this.prisma.toolClientRequest.findFirst({
				where: { toolClientId: clientId, targetId: threadId },
				orderBy: { createdAt: "desc" },
				select: { signInId: true },
			}),
		]);
		return !!client && !client.offAt && client.signInId === request?.signInId;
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

function requestOf(
	app: AppCall,
	tool: Request["tool"],
	key: string,
	args: object,
): Request {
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
	const client = await tx.toolClient.findUnique({
		where: { id: app.clientId },
	});
	if (!client) throw new Stopped({ code: "off" });
	const verdict = may(client, app.signInId, action, target, date());
	if (!verdict.ok) throw new Stopped({ code: verdict.code });
}

/** The last word on one request, in the transaction that queues its turn. */
async function admitIn(
	tx: Tx,
	request: Request,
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

/** The thread's project and stored level; one that isn't there is refused as one out of reach is. */
async function targetOf(tx: Tx, threadId: string): Promise<ToolClientTarget> {
	const row = await tx.investigation.findFirst({
		where: { id: threadId },
		select: { repositoryId: true, accessLevel: true },
	});
	if (!row) throw new Stopped({ code: "not_found" });
	return {
		projectId: row.repositoryId,
		level: AccessLevelSchema.safeParse(row.accessLevel).data ?? null,
	};
}

async function runningOf(
	tx: Tx,
	clientId: string,
	except: string | null,
): Promise<string[]> {
	const live = await tx.investigation.findMany({
		where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
		select: { id: true },
	});
	const jobs = await tx.job.findMany({
		where: { investigationId: { in: live.map((r) => r.id) } },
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
