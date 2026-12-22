// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { PullRequest } from "@prismalens/database";
import * as clock from "../../../core/clock.js";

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
			const linked = related[k].filter((r) => r.investigationId === row.id);
			const rel = v as { some?: Row; none?: Row };
			const hit = (w: Row) => linked.some((r) => matches(r, w));
			return (!rel.some || hit(rel.some)) && (!rel.none || !hit(rel.none));
		}
		if (v instanceof Date) return time(row[k]) === v.getTime();
		if (v && typeof v === "object") return operator(row[k], v as Row);
		return row[k] === v;
	});
}

/** The Prisma calls the PR service and link resolver make, over arrays. */
export function fakeDb(seed: {
	repositories?: Row[];
	investigations?: Row[];
	settings?: Row[];
	incidents?: Row[];
	events?: Row[];
	wakes?: Row[];
	commands?: Row[];
	cronJobs?: Row[];
	prSubscriptions?: Row[];
	pendingActions?: Row[];
}) {
	const prs: PullRequest[] = [];
	const repositories = seed.repositories ?? [];
	const investigations = seed.investigations ?? [];
	const settings = seed.settings ?? [];
	const incidents = seed.incidents ?? [];
	const events = seed.events ?? [];
	const relations: Relations = {
		pullRequests: prs as unknown as Row[],
		wakes: seed.wakes ?? [],
		commands: seed.commands ?? [],
		cronJobs: seed.cronJobs ?? [],
		prSubscriptions: seed.prSubscriptions ?? [],
		pendingActions: seed.pendingActions ?? [],
	};
	const db = {
		prs,
		repository: { findMany: async () => repositories },
		incident: {
			findUnique: async ({ where }: { where: Row }) =>
				incidents.find((r) => matches(r, where)) ?? null,
		},
		investigation: {
			findUnique: async ({ where }: { where: Row }) =>
				investigations.find((r) => matches(r, where)) ?? null,
			updateMany: async ({ where, data }: { where: Row; data: Row }) => {
				let count = 0;
				for (const r of investigations)
					if (matches(r, where, relations)) {
						Object.assign(r, data);
						count++;
					}
				return { count };
			},
		},
		investigationEvent: {
			findMany: async ({ where }: { where: { investigationId: string } }) =>
				events.filter((e) => e.investigationId === where.investigationId),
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
					investigationId_url: { investigationId: string; url: string };
				};
			}) =>
				prs.find(
					(p) =>
						p.investigationId === where.investigationId_url.investigationId &&
						p.url === where.investigationId_url.url,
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
