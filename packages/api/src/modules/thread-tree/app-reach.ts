// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/config/harness";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { levelOf } from "../thread-tools/level.js";

type Db = Pick<PrismaService, "investigation" | "toolClientRequest">;

const rank = (level: AccessLevel) => ACCESS_LEVELS.indexOf(level);

/**
 * Whether words of `from` would run in `toId` above `from`'s own level while an app may be behind
 * them: an app's level limit would mean nothing if its thread could pass its words on. A level
 * that isn't known counts against the message at both ends.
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
	return isApps(db, from);
}

/** An app started or messaged the thread, or one it descends from. A deleted one is still known by its request. */
async function isApps(
	db: Db,
	{ fromId, rootId }: { fromId: string; rootId: string },
): Promise<boolean> {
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
		db.investigation.count({
			where: { id: chain, toolClientId: { not: null } },
		}),
		db.toolClientRequest.count({
			where: { targetId: chain, tool: { in: ["start", "send"] } },
		}),
	]);
	return started + asked > 0;
}
