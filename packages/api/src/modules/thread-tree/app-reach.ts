// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/config/harness";
import type { Prisma } from "@prismalens/database";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { levelOf } from "../thread-tools/level.js";

type Tables = "investigation" | "toolClient" | "toolClientRequest";
type Db = Pick<PrismaService, Tables> | Pick<Prisma.TransactionClient, Tables>;

const rank = (level: AccessLevel) => ACCESS_LEVELS.indexOf(level);

/**
 * Whether words of `from` would run in `toId` above `from`'s own level and above the limit of an
 * app behind them: that app's limit would mean nothing if its thread could pass its words on.
 * A level that isn't known counts against the message.
 */
export async function raisesApp(
	db: Db,
	from: { fromId: string; rootId: string },
	toId: string,
): Promise<boolean> {
	const [sender, receiver] = await Promise.all([
		db.investigation.findUnique({
			where: { id: from.fromId },
			select: { accessLevel: true },
		}),
		db.investigation.findUnique({
			where: { id: toId },
			select: { accessLevel: true },
		}),
	]);
	const own = levelOf(sender?.accessLevel ?? null) ?? "supervised";
	// What a message that isn't the person's runs at, in a schedule's thread too.
	const reached = levelOf(receiver?.accessLevel ?? null) ?? "full-access";
	if (rank(reached) <= rank(own)) return false;
	const limits = await limitsBehind(db, from);
	return limits.some((limit) => rank(limit) < rank(reached));
}

/**
 * The level limit, as it is now, of each app that started or messaged the thread or one it
 * descends from. A deleted thread is still known by its request.
 */
async function limitsBehind(
	db: Db,
	{ fromId, rootId }: { fromId: string; rootId: string },
): Promise<AccessLevel[]> {
	const ids = new Set<string>();
	let at: string | null = fromId;
	while (at && !ids.has(at)) {
		ids.add(at);
		const row: { parentId: string | null } | null =
			await db.investigation.findUnique({
				where: { id: at },
				select: { parentId: true },
			});
		at = row?.parentId ?? null;
	}
	ids.add(rootId);
	const chain = { in: [...ids] };
	const [started, asked] = await Promise.all([
		db.investigation.findMany({
			where: { id: chain, toolClientId: { not: null } },
			select: { toolClientId: true },
		}),
		db.toolClientRequest.findMany({
			where: { targetId: chain, tool: { in: ["start", "send"] } },
			select: { toolClientId: true },
			distinct: ["toolClientId"],
		}),
	]);
	const behind = new Set(
		[...started, ...asked].flatMap((r) => r.toolClientId ?? []),
	);
	const apps = await db.toolClient.findMany({
		where: { id: { in: [...behind] } },
		select: { id: true, level: true },
	});
	const limitOf = new Map(apps.map((a) => [a.id, levelOf(a.level)]));
	return [...behind].map((id) => limitOf.get(id) ?? "supervised");
}
