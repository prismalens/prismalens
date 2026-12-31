// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVELS,
	type AccessLevel,
} from "@prismalens/wire/config/harness";
import { z } from "zod";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { levelOf } from "../tools/level.js";

type Db = Pick<PrismaService, "thread" | "toolClient" | "toolClientRequest">;

const rank = (level: AccessLevel) => ACCESS_LEVELS.indexOf(level);

export interface AppWords {
	fromId: string;
	rootId: string;
	/** What {@link appsBehind} found when they were sent; null for a message older than that record. */
	behindApps: string | null;
}

/**
 * Whether words of `from` would run in `toId` above `from`'s own level and above the limit of an
 * app behind them: that app's limit would mean nothing if its thread could pass its words on.
 * Levels and limits are read as they are now. One that isn't known counts against the message.
 */
export async function raisesApp(
	db: Db,
	from: AppWords,
	toId: string,
): Promise<boolean> {
	const [sender, receiver] = await Promise.all([
		db.thread.findUnique({
			where: { id: from.fromId },
			select: { accessLevel: true },
		}),
		db.thread.findUnique({
			where: { id: toId },
			select: { accessLevel: true },
		}),
	]);
	const own = levelOf(sender?.accessLevel ?? null) ?? "supervised";
	// What a message that isn't the person's runs at, in a schedule's thread too.
	const reached = levelOf(receiver?.accessLevel ?? null) ?? "full-access";
	if (rank(reached) <= rank(own)) return false;
	const behind = await behindSent(db, from);
	// Whose words they were can't be told any more, so any app this home knows may be behind them.
	if (!behind) return (await db.toolClient.count()) > 0;
	const limits = await limitsOf(db, behind);
	return limits.some((limit) => rank(limit) < rank(reached));
}

async function behindSent(db: Db, from: AppWords): Promise<string[] | null> {
	if (from.behindApps !== null)
		return z.array(z.string()).parse(JSON.parse(from.behindApps));
	const { ids, whole } = await chainOf(db, from);
	return whole ? appsOf(db, ids) : null;
}

/**
 * Every app that started or messaged the thread or one it descends from, as JSON to keep with what it
 * sends. With a thread of that chain deleted, an app that reached any deleted thread counts too.
 */
export async function appsBehind(
	db: Db,
	from: Pick<AppWords, "fromId" | "rootId">,
): Promise<string> {
	const { ids, whole } = await chainOf(db, from);
	const known = await appsOf(db, ids);
	const lost = whole ? [] : await appsOfDeleted(db);
	return JSON.stringify([...new Set([...known, ...lost])]);
}

/** The thread and those it descends from; not `whole` when one between it and its root is gone. */
async function chainOf(
	db: Db,
	{ fromId, rootId }: Pick<AppWords, "fromId" | "rootId">,
): Promise<{ ids: string[]; whole: boolean }> {
	const ids = new Set<string>();
	let at: string | null = fromId;
	while (at && !ids.has(at)) {
		const row: { parentId: string | null } | null = await db.thread.findUnique({
			where: { id: at },
			select: { parentId: true },
		});
		if (!row) break;
		ids.add(at);
		at = row.parentId;
	}
	return { ids: [...ids, rootId], whole: ids.has(rootId) };
}

const REACHES = { in: ["start", "send"] };

async function appsOf(db: Db, ids: string[]): Promise<string[]> {
	const chain = { in: ids };
	const [started, asked] = await Promise.all([
		db.thread.findMany({
			where: { id: chain, toolClientId: { not: null } },
			select: { toolClientId: true },
		}),
		db.toolClientRequest.findMany({
			where: { targetId: chain, tool: REACHES },
			select: { toolClientId: true },
			distinct: ["toolClientId"],
		}),
	]);
	return [
		...new Set([...started, ...asked].flatMap((r) => r.toolClientId ?? [])),
	];
}

async function appsOfDeleted(db: Db): Promise<string[]> {
	const reached = await db.toolClientRequest.findMany({
		where: { targetId: { not: null }, tool: REACHES },
		select: { toolClientId: true, targetId: true },
		distinct: ["toolClientId", "targetId"],
	});
	// By id: a list leaves out a removed project's threads, which are still there.
	const there = await Promise.all(
		reached.map(({ targetId: id }) =>
			id ? db.thread.findUnique({ where: { id }, select: { id: true } }) : null,
		),
	);
	return reached.filter((_, i) => !there[i]).map((r) => r.toolClientId);
}

/** The level limit of each app as it is now. */
async function limitsOf(db: Db, behind: string[]): Promise<AccessLevel[]> {
	const apps = await db.toolClient.findMany({
		where: { id: { in: behind } },
		select: { id: true, level: true },
	});
	const limitOf = new Map(apps.map((a) => [a.id, levelOf(a.level)]));
	return behind.map((id) => limitOf.get(id) ?? "supervised");
}
