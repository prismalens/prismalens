// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/config/harness";
import { LIVE_WORKFLOW_STATUSES } from "@prismalens/contracts";
import type { OutsideAction } from "@prismalens/contracts/schemas";
import type { Prisma } from "@prismalens/database";
import type { ToolOutcome } from "@prismalens/integrations/harness";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	PendingActionsService,
	requestIdConflict,
} from "../thread-tree/pending-actions.service.js";
import { TreeSettings } from "../thread-tree/tree-settings.service.js";
import { NOT_AGENT_STARTED } from "../thread-tree/tree-text.js";
import type { OnceCall, Room, ThreadCaller } from "./caller.js";
import { levelOf } from "./thread-facts.service.js";

/** Threads an agent started, not a person's fork or side question. */
export const AGENT_STARTED_ROLE: Prisma.ThreadWhereInput = {
	OR: [{ role: null }, { role: { notIn: NOT_AGENT_STARTED } }],
};
const LIVE = { in: [...LIVE_WORKFLOW_STATUSES] as string[] };
/** Answers of acts kept for a retry; an act the user was asked about is kept in the database. */
const ANSWERS_KEPT = 500;

interface Answered {
	args: string;
	/** What the act bound itself to, which a retry of one that threw keeps. */
	bound: string | null;
	/** Absent after one that threw: it did not answer, so a retry runs it. */
	outcome?: Promise<ToolOutcome>;
}

/** The caller a run is: its project, the threads linked to it, and its thread's level. */
@Injectable()
export class InsideCallers {
	private readonly answered = new Map<string, Answered>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly actions: PendingActionsService,
		private readonly settings: TreeSettings,
	) {}

	/** The threads a run may read, message and stop: its project's, and those linked to it by a start or a message. */
	async readable(runId: string): Promise<Prisma.ThreadWhereInput> {
		const self = await this.prisma.thread.findUnique({
			where: { id: runId },
			select: { repositoryId: true, parentId: true },
		});
		if (!self) return { id: { in: [] } };
		const messages = await this.prisma.threadMessage.findMany({
			where: { OR: [{ fromId: runId }, { toId: runId }] },
			select: { fromId: true, toId: true },
			distinct: ["fromId", "toId"],
		});
		const linked = new Set(messages.flatMap((m) => [m.fromId, m.toId]));
		if (self.parentId) linked.add(self.parentId);
		return {
			OR: [
				{ id: { in: [...linked] } },
				{ parentId: runId },
				...(self.repositoryId ? [{ repositoryId: self.repositoryId }] : []),
			],
		};
	}

	async canRead(runId: string, threadId: string): Promise<boolean> {
		return !!(await this.prisma.thread.count({
			where: { AND: [{ id: threadId }, await this.readable(runId)] },
		}));
	}

	of(runId: string): ThreadCaller {
		return {
			audience: "inside",
			id: `run:${runId}`,
			self: runId,
			visible: async () => ({
				AND: [{ id: { not: runId } }, await this.readable(runId)],
			}),
			mine: async () => ({ parentId: runId, ...AGENT_STARTED_ROLE }),
			projects: async () => ({
				id: (await this.self(runId))?.repositoryId ?? "",
			}),
			// The gateway's level gate has already let the call through.
			check: async (_action: OutsideAction) => null,
			level: async () => (await this.self(runId))?.level ?? "supervised",
			room: () => this.room(runId),
			link: (path) => path,
			starter: async () => (await this.self(runId))?.parentId ?? null,
			noteRead: async () => {},
			stopper: async () => {
				const title = (await this.self(runId))?.title;
				return {
					kind: "thread",
					id: runId,
					...(title ? { name: title.slice(0, 200) } : {}),
				};
			},
			once: (call, act) => this.once(runId, call, act),
		};
	}

	private async self(runId: string) {
		const row = await this.prisma.thread.findUnique({
			where: { id: runId },
			select: {
				repositoryId: true,
				parentId: true,
				accessLevel: true,
				title: true,
			},
		});
		return row && { ...row, level: levelOf(row.accessLevel) };
	}

	/** Of the two caps, the one with less room. */
	private async room(runId: string): Promise<Room> {
		const s = await this.settings.get();
		if (s.agentsStartThreads === "never")
			return { running: 0, limit: 0, off: true };
		const [mine, all] = await Promise.all([
			this.prisma.thread.count({
				where: { parentId: runId, ...AGENT_STARTED_ROLE, status: LIVE },
			}),
			this.prisma.thread.count({
				where: { parentId: { not: null }, ...AGENT_STARTED_ROLE, status: LIVE },
			}),
		]);
		return s.children - mine <= s.perTree - all
			? { running: mine, limit: s.children }
			: { running: all, limit: s.perTree };
	}

	private async once(
		runId: string,
		call: OnceCall,
		act: Parameters<ThreadCaller["once"]>[1],
	): Promise<ToolOutcome> {
		const recorded = await this.actions.answered(
			runId,
			call.tool,
			call.requestId,
			call.args,
		);
		if (recorded) return recorded;
		const key = `${runId}:${call.tool}:${call.requestId}`;
		const args = JSON.stringify(call.args);
		const seen = this.answered.get(key);
		if (seen && seen.args !== args) return requestIdConflict(call.requestId);
		if (seen?.outcome) return seen.outcome;
		// Nothing outlives this process here: a restart ends the turn that would repeat the call.
		const entry: Answered = seen ?? { args, bound: null };
		if (!seen && this.answered.size >= ANSWERS_KEPT)
			this.answered.delete(this.answered.keys().next().value as string);
		this.answered.set(key, entry);
		const outcome = act(async (bound) => {
			entry.bound = bound;
		}, entry.bound);
		entry.outcome = outcome;
		outcome.catch(() => {
			entry.outcome = undefined;
		});
		return outcome;
	}
}

/** The levels a thread may be given, up to `top`. */
export const levelsUpTo = (top: AccessLevel): AccessLevel[] =>
	ACCESS_LEVELS.slice(0, ACCESS_LEVELS.indexOf(top) + 1);
