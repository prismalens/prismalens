// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import * as clock from "../../host/clock.js";
import type { PullRequest } from "../../store/index.js";

type Row = Record<string, unknown>;

type Relations = Record<string, Row[]>;

const time = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function operator(value: unknown, op: Row): boolean {
	return Object.entries(op).every(([name, arg]) => {
		if (name === "in") return (arg as unknown[]).includes(value);
		if (name === "notIn") return !(arg as unknown[]).includes(value);
		if (name === "not") return arg === null ? value != null : value !== arg;
		if (name === "lt") return value != null && time(value)! < time(arg)!;
		if (name === "lte") return value != null && time(value)! <= time(arg)!;
		if (name === "gt") return value != null && time(value)! > time(arg)!;
		if (name === "gte") return value != null && time(value)! >= time(arg)!;
		throw new Error(`fake db: unsupported operator ${name}`);
	});
}

/** Prisma `where` over one row: OR, AND, NOT, `some`/`none` over linked rows, and scalar operators. */
function matches(row: Row, where: Row = {}, related: Relations = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "OR") return (v as Row[]).some((w) => matches(row, w, related));
		if (k === "AND")
			return [v as Row | Row[]].flat().every((w) => matches(row, w, related));
		if (k === "NOT")
			return ![v as Row | Row[]].flat().some((w) => matches(row, w, related));
		if (k in related) {
			const linked = related[k].filter((r) => r.threadId === row.id);
			const rel = v as { some?: Row; none?: Row };
			const hit = (w: Row) => linked.some((r) => matches(r, w));
			return (!rel.some || hit(rel.some)) && (!rel.none || !hit(rel.none));
		}
		if (v instanceof Date) return time(row[k]) === v.getTime();
		if (v && typeof v === "object") return operator(row[k], v as Row);
		// A column the seed leaves out is null, as the database stores it.
		if (v === null) return row[k] == null;
		return row[k] === v;
	});
}

/** The Prisma calls the PR service and link resolver make, over arrays. */
export function fakeDb(seed: {
	repositories?: Row[];
	threadRuns?: Row[];
	settings?: Row[];
	events?: Row[];
	wakes?: Row[];
	cronJobs?: Row[];
	treeWaits?: Row[];
	prSubscriptions?: Row[];
	pendingActions?: Row[];
	queueItems?: Row[];
	commands?: Row[];
}) {
	const prs: PullRequest[] = [];
	const repositories = seed.repositories ?? [];
	const threadRuns = seed.threadRuns ?? [];
	const settings = seed.settings ?? [];
	const events = seed.events ?? [];
	const relations: Relations = {
		pullRequests: prs as unknown as Row[],
		wakes: seed.wakes ?? [],
		cronJobs: seed.cronJobs ?? [],
		treeWaits: seed.treeWaits ?? [],
		prSubscriptions: seed.prSubscriptions ?? [],
		pendingActions: seed.pendingActions ?? [],
		queueItems: seed.queueItems ?? [],
		commands: seed.commands ?? [],
	};
	const db = {
		prs,
		repository: { findMany: async () => repositories },
		thread: {
			findUnique: async ({ where }: { where: Row }) =>
				threadRuns.find((r) => matches(r, where)) ?? null,
			updateMany: async ({ where, data }: { where: Row; data: Row }) => {
				let count = 0;
				for (const r of threadRuns)
					if (matches(r, where, relations)) {
						Object.assign(r, data);
						count++;
					}
				return { count };
			},
		},
		threadEvent: {
			findMany: async ({ where }: { where: { threadId: string } }) =>
				events.filter((e) => e.threadId === where.threadId),
		},
		setting: {
			findUnique: async ({ where }: { where: Row }) =>
				settings.find((r) => r.key === where.key) ?? null,
		},
		pullRequest: {
			findUnique: async ({
				where,
			}: {
				where: {
					id?: string;
					threadId_url?: { threadId: string; url: string };
				};
			}) =>
				prs.find((p) =>
					where.threadId_url
						? p.threadId === where.threadId_url.threadId &&
							p.url === where.threadId_url.url
						: p.id === where.id,
				) ?? null,
			findFirst: async ({ where }: { where: Row }) =>
				prs.find((p) => matches(p as unknown as Row, where)) ?? null,
			findMany: async ({
				where,
				orderBy,
			}: {
				where: Row;
				orderBy?: { createdAt: "asc" | "desc" };
			}) => {
				const out = prs.filter((p) => matches(p as unknown as Row, where));
				return orderBy?.createdAt === "desc" ? [...out].reverse() : out;
			},
			create: async ({ data }: { data: Partial<PullRequest> }) => {
				const row = {
					id: randomUUID(),
					repositoryId: null,
					title: null,
					state: "unknown",
					review: "unknown",
					checks: null,
					conflicts: null,
					detail: null,
					etag: null,
					fetchedAt: null,
					createdAt: new Date(clock.now() + prs.length),
					updatedAt: clock.date(),
					...data,
				} as PullRequest;
				prs.push(row);
				return row;
			},
			update: async ({ where, data }: { where: { id: string }; data: Row }) => {
				const row = prs.find((p) => p.id === where.id);
				if (!row) throw new Error("no row");
				Object.assign(row, data);
				return row;
			},
			deleteMany: async ({ where }: { where: Row }) => {
				const before = prs.length;
				for (let i = prs.length - 1; i >= 0; i--)
					if (matches(prs[i] as unknown as Row, where)) prs.splice(i, 1);
				return { count: before - prs.length };
			},
		},
	};
	return db;
}
