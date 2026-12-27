// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { AccessLevelSchema } from "@prismalens/contracts";
import {
	type Failure,
	fail,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { date } from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import type { OnceCall, ThreadCaller } from "../thread-tools/caller.js";
import { projectsOf, type Refusal } from "./grant.js";
import {
	OutsideAdmission,
	type Request,
	RUNNING_MAX,
	requestOf,
} from "./outside-admission.service.js";
import type { AppCall } from "./outside-door.js";
import { record, ToolClientsService } from "./tool-clients.service.js";

const REFUSED: Record<Refusal, Failure> = {
	off: fail(
		"off",
		"The user ended your access.",
		"Stop here, and tell the user they have to connect you again.",
	),
	not_found: fail(
		"not_found",
		"No such thread that you may reach.",
		"Pass a link or id from pl_thread_list.",
	),
	view_only: fail(
		"view_only",
		"The user lets you look, not change anything.",
		"The user can change that in PrismaLens.",
	),
	above_level: fail(
		"above_level",
		"That needs a higher permission level than the user gave you.",
		"pl_catalog names the levels you may use. The user can raise yours in PrismaLens.",
	),
	some_projects: fail(
		"some_projects",
		"Adding a project needs all projects, and the user limited you to some.",
		"Tell the user: in PrismaLens, under Settings, Connected apps, they can set your projects to All projects, or add it themselves.",
	),
};

const CONFLICT = fail(
	"request_id_conflict",
	"That `requestId` was used before with other arguments.",
	"Use a new `requestId` for a new request.",
);

/** What a request row keeps while its act runs, and the answer once it ran. */
interface Kept {
	bound?: string;
	outcome?: ToolOutcome;
}

/** A connected app as the thread tools ask about it: every answer is read from its grant as it is now. */
@Injectable()
export class OutsideCallers {
	/** Acts of this process under way: a request sent twice at once waits for the first. */
	private readonly open = new Map<
		string,
		{ argsHash: string; outcome: Promise<ToolOutcome> }
	>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly clients: ToolClientsService,
		private readonly admission: OutsideAdmission,
	) {}

	/** `origin`: where this app's user opens PrismaLens. */
	of(app: AppCall, origin: string): ThreadCaller {
		const { clientId, signInId } = app;
		return {
			audience: "outside",
			id: `app:${clientId}`,
			visible: async () => {
				const ids = await this.projects(app);
				return ids ? { repositoryId: { in: ids } } : {};
			},
			mine: async () => ({ toolClientId: clientId }),
			projects: async () => {
				const ids = await this.projects(app);
				return ids ? { id: { in: ids } } : {};
			},
			limited: async () => (await this.projects(app)) !== null,
			check: async (action, target, threadId) => {
				// Without a target the level is unknown, which `may` reads as full access.
				const asked =
					target || action === "read" || action === "add_project"
						? action
						: "organize";
				const verdict = await this.clients.check(
					clientId,
					signInId,
					asked,
					target,
					threadId,
				);
				return verdict.ok ? null : REFUSED[verdict.code];
			},
			level: async () =>
				AccessLevelSchema.safeParse((await this.grant(app))?.level).data ??
				"supervised",
			room: async () => {
				const running = (await this.admission.running(clientId)).length;
				const off = (await this.grant(app))?.scope !== "work";
				return {
					running,
					limit: RUNNING_MAX,
					...(off ? { off: true as const } : {}),
				};
			},
			link: (path) => `${origin}${path}`,
			start: (args, requestId) => this.admission.start(app, args, requestId),
			send: (args, requestId) => this.admission.send(app, args, requestId),
			noteRead: (threadId) => this.note(clientId, "read", threadId),
			noteDenied: (reason, threadId) =>
				this.prisma.$transaction((tx) =>
					record(
						tx,
						clientId,
						{ what: "denied", reason, by: "app", threadId },
						date(),
					),
				),
			stopper: async () => {
				const { name } = await this.prisma.toolClient.findUniqueOrThrow({
					where: { id: clientId },
					select: { name: true },
				});
				return { by: "app", id: clientId, name };
			},
			noteStopped: (threadId) => this.note(clientId, "stopped", threadId),
			once: (call, act) => this.once(app, call, act),
		};
	}

	/** Its row while this sign-in is the app's; null once it is off. */
	private grant({ clientId, signInId }: AppCall) {
		return this.prisma.toolClient.findFirst({
			where: { id: clientId, signInId, offAt: null },
			select: { level: true, scope: true, projects: true },
		});
	}

	/** Null: every project, and threads with none. */
	private async projects(app: AppCall): Promise<string[] | null> {
		const grant = await this.grant(app);
		return grant ? projectsOf(grant.projects) : [];
	}

	private note(
		clientId: string,
		what: "read" | "stopped",
		threadId: string,
	): Promise<void> {
		return this.prisma.$transaction((tx) =>
			record(tx, clientId, { what, by: "app", threadId }, date()),
		);
	}

	private once(
		app: AppCall,
		call: OnceCall,
		act: Parameters<ThreadCaller["once"]>[1],
	): Promise<ToolOutcome> {
		const request = requestOf(
			app,
			call.tool,
			call.requestId,
			call.args as object,
		);
		const key = `${app.clientId}|${call.requestId}`;
		const open = this.open.get(key);
		if (open)
			return open.argsHash === request.argsHash
				? open.outcome
				: Promise.resolve(CONFLICT);
		const outcome = this.first(request, call.threadId, act).finally(() =>
			this.open.delete(key),
		);
		this.open.set(key, { argsHash: request.argsHash, outcome });
		return outcome;
	}

	/** The first answer of an earlier call, or the act: also what is left of one a stop cut off. */
	private async first(
		{ app, tool, key, argsHash }: Request,
		threadId: string | undefined,
		act: Parameters<ThreadCaller["once"]>[1],
	): Promise<ToolOutcome> {
		const where = { toolClientId_key: { toolClientId: app.clientId, key } };
		const row = await this.prisma.$transaction(
			async (tx) =>
				(await tx.toolClientRequest.findUnique({ where })) ??
				(await tx.toolClientRequest.create({
					data: {
						toolClientId: app.clientId,
						signInId: app.signInId,
						key,
						tool,
						argsHash,
						targetId: threadId ?? null,
						createdAt: date(),
					},
				})),
		);
		if (row.argsHash !== argsHash) return CONFLICT;
		const kept: Kept = row.result ? JSON.parse(row.result) : {};
		if (kept.outcome) return kept.outcome;
		const keep = (data: { state?: string; finishedAt?: Date }) =>
			this.prisma.toolClientRequest.update({
				where,
				data: { ...data, result: JSON.stringify(kept) },
			});
		const outcome = await act(async (bound) => {
			kept.bound = bound;
			await keep({});
		}, kept.bound ?? null);
		// Nothing was about to change, so the same request may be made again.
		if (kept.bound === undefined) {
			await this.prisma.toolClientRequest.deleteMany({
				where: { id: row.id },
			});
			return outcome;
		}
		kept.outcome = outcome;
		await keep({ state: "done", finishedAt: date() });
		return outcome;
	}
}
