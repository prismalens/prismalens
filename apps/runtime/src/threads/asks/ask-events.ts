// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, CanonicalEventSchema } from "@prismalens/wire";
import type { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";

/**
 * The stored events that open or close an ask, legacy and new (#1024). Every writer of one puts its
 * kind first, so SQLite reads a row's start, not the long tool output after it.
 */
export const ASK_EVENTS = {
	OR: [
		{ event: { startsWith: '{"kind":"permission_' } },
		{ event: { startsWith: '{"kind":"ask_' } },
	],
} satisfies Prisma.ThreadEventWhereInput;

export type ReadAskEvents = (
	ids: readonly string[],
) => Promise<Map<string, CanonicalEvent[]>>;

/** Reads each thread's ask events, oldest first, once: a second call for a thread gets the first one's answer. */
export function askEventReader(
	prisma: Pick<PrismaService, "threadEvent">,
): ReadAskEvents {
	const read = new Map<string, CanonicalEvent[]>();
	return async (ids) => {
		const missing = ids.filter((id) => !read.has(id));
		if (missing.length) {
			const rows = await prisma.threadEvent.findMany({
				where: { foldedBy: null, threadId: { in: missing }, ...ASK_EVENTS },
				orderBy: { seq: "asc" },
				select: { threadId: true, event: true },
			});
			for (const id of missing) read.set(id, []);
			for (const r of rows) {
				const parsed = CanonicalEventSchema.safeParse(JSON.parse(r.event));
				if (parsed.success) read.get(r.threadId)?.push(parsed.data);
			}
		}
		return new Map(ids.map((id) => [id, read.get(id) ?? []]));
	};
}
