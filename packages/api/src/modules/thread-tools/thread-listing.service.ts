// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import type { ThreadStatus } from "@prismalens/contracts/schemas";
import type { Prisma } from "@prismalens/database";
import { sanitizeUntrustedLine } from "@prismalens/engine";
import { fail, type ToolOutcome } from "@prismalens/integrations/harness";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { ThreadSearchService } from "../investigations/thread-window/thread-search.service.js";
import { NOT_AGENT_STARTED } from "../thread-tree/tree-text.js";
import type { ThreadCaller } from "./caller.js";
import type { ThreadSets } from "./kept.js";
import { said } from "./said.js";
import { ThreadFacts, type ThreadRow } from "./thread-facts.service.js";

export interface ListInput {
	query?: string;
	status?: ThreadStatus[];
	startedBy: "me" | "user" | "anyone";
	project?: string;
	settled: boolean;
	archived: boolean;
	idleDays?: number;
	cursor?: string;
	limit: number;
}

/** Threads one listing looks at, newest activity first. */
export const LOOKED_AT = 1_000;
/** How long one listing reads messages for its words. */
export const SEARCH_MS = 1_500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `pl_thread_list`: a line per thread, and a set that names every match. */
@Injectable()
export class ThreadListing {
	constructor(
		private readonly prisma: PrismaService,
		private readonly facts: ThreadFacts,
		private readonly search: ThreadSearchService,
	) {}

	async list(
		caller: ThreadCaller,
		sets: ThreadSets,
		input: ListInput,
		signal: AbortSignal,
	): Promise<ToolOutcome> {
		const refused = await caller.check("read", null);
		if (refused) return refused;
		if (input.cursor) {
			const [set = "", from] = input.cursor.split(".");
			const kept = sets.get(caller.id, set);
			if (!kept || !/^\d+$/.test(from ?? ""))
				return fail(
					"not_found",
					"That cursor is no longer kept.",
					"List again without `cursor`.",
				);
			return this.page(caller, set, kept.ids, Number(from), input.limit, []);
		}
		const all = await this.facts.rows(
			caller,
			await this.scope(caller, input),
			LOOKED_AT + 1,
		);
		const rows = all.slice(0, LOOKED_AT);
		const facts = await this.facts.of(rows);
		const wanted = facts.filter(
			(f) => !input.status || input.status.includes(f.info.status),
		);
		const open = wanted.filter((f) => input.settled || !f.settled);
		const notes: string[] = [];
		if (all.length > LOOKED_AT)
			notes.push(
				`Only the ${LOOKED_AT} threads with the newest activity were looked at.`,
			);
		const found = input.query
			? await this.matching(
					open.map((f) => f.row),
					input.query,
					signal,
				)
			: { ids: open.map((f) => f.row.id), snippets: new Map<string, string>() };
		if (found.unread)
			notes.push(
				`Messages of ${found.unread} older threads were not searched; narrow the list to reach them.`,
			);
		const hidden = wanted.length - open.length;
		if (hidden)
			notes.push(
				`${hidden} settled left out${input.query ? " and not searched" : ""}; \`settled: true\` shows them.`,
			);
		if (!found.ids.length) {
			if (await this.noProject(caller))
				notes.push(
					"This thread has no project, so it finds only threads it started or exchanged messages with.",
				);
			const off = await caller.check("read", null);
			return off ?? said(["No threads match.", ...notes].join("\n"));
		}
		const set = sets.put(caller.id, {
			ids: found.ids,
			...(input.status ? { status: input.status } : {}),
		});
		return this.page(
			caller,
			set,
			found.ids,
			0,
			input.limit,
			notes,
			found.snippets,
		);
	}

	private async page(
		caller: ThreadCaller,
		set: string,
		ids: string[],
		from: number,
		limit: number,
		notes: string[],
		snippets = new Map<string, string>(),
	): Promise<ToolOutcome> {
		const shown = await this.facts.byIds(caller, ids.slice(from, from + limit));
		const lines = await this.facts.lines(caller, shown);
		const refused = await caller.check("read", null);
		if (refused) return refused;
		const next = from + limit;
		return said(
			[
				`${ids.length} thread${ids.length === 1 ? "" : "s"}; set \`${set}\` names ${ids.length === 1 ? "it" : "them all"} for an hour.`,
				...lines.map((line, i) => {
					const words = snippets.get(shown[i]?.row.id ?? "");
					return `- ${line}${words ? ` · says "${words}"` : ""}`;
				}),
				...(next < ids.length
					? [`${ids.length - next} more: pass \`cursor\` "${set}.${next}".`]
					: []),
				...notes,
			].join("\n"),
		);
	}

	/** A run without a project reaches almost nothing, which an empty list alone doesn't say. */
	private async noProject(caller: ThreadCaller): Promise<boolean> {
		if (caller.audience !== "inside") return false;
		const where = await caller.projects();
		return (await this.prisma.repository.count({ where })) === 0;
	}

	private async scope(
		caller: ThreadCaller,
		input: ListInput,
	): Promise<Prisma.InvestigationWhereInput> {
		const and: Prisma.InvestigationWhereInput[] = [];
		if (!input.archived) and.push({ archivedAt: null });
		if (input.project) and.push({ repositoryId: input.project });
		if (input.startedBy === "me") and.push(await caller.mine());
		if (input.startedBy === "user")
			and.push({
				scheduleId: null,
				toolClientId: null,
				OR: [{ parentId: null }, { role: { in: NOT_AGENT_STARTED } }],
			});
		if (input.idleDays) {
			const lt = new Date(clock.now() - input.idleDays * DAY_MS);
			and.push({
				OR: [
					{ lastActivityAt: { lt } },
					{ lastActivityAt: null, updatedAt: { lt } },
				],
			});
		}
		return { AND: and };
	}

	/** Titles first, then messages, each newest activity first, inside {@link SEARCH_MS}. */
	private async matching(
		rows: ThreadRow[],
		query: string,
		signal: AbortSignal,
	): Promise<{
		ids: string[];
		snippets: Map<string, string>;
		unread?: number;
	}> {
		const words = query.toLowerCase();
		const titled = rows.filter((r) => r.title?.toLowerCase().includes(words));
		const rest = rows.filter((r) => !titled.includes(r));
		const snippets = new Map<string, string>();
		const until = clock.now() + SEARCH_MS;
		let read = 0;
		for (const r of rest) {
			if (signal.aborted || clock.now() >= until) break;
			read++;
			const hit = await this.search.inThread(r.id, query).catch(() => null);
			if (hit) snippets.set(r.id, sanitizeUntrustedLine(hit.snippet));
		}
		return {
			ids: [
				...titled.map((r) => r.id),
				...rest.filter((r) => snippets.has(r.id)).map((r) => r.id),
			],
			snippets,
			...(read < rest.length ? { unread: rest.length - read } : {}),
		};
	}
}
