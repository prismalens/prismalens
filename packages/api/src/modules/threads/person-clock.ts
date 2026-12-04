// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CRON_USER_QUIET_DAYS } from "@prismalens/contracts";
import type { PrismaService } from "../../core/prisma/prisma.service.js";

const DAY_MS = 24 * 60 * 60_000;

/**
 * When a person last wrote in the thread (#1334 L10): the send handler's stamp. A thread from
 * before the stamp reads its record once (its start, or a message no wake delivered) and keeps it.
 */
export async function lastPersonMessageAt(
	prisma: Pick<
		PrismaService,
		"investigation" | "threadWake" | "investigationEvent"
	>,
	threadId: string,
): Promise<Date | null> {
	const row = await prisma.investigation.findUnique({
		where: { id: threadId },
		select: { lastPersonMessageAt: true, createdAt: true },
	});
	if (!row) return null;
	if (row.lastPersonMessageAt) return row.lastPersonMessageAt;
	const read = await fromRecord(prisma, threadId, row.createdAt);
	await prisma.investigation.updateMany({
		where: { id: threadId, lastPersonMessageAt: null },
		data: { lastPersonMessageAt: read },
	});
	return read;
}

/** True when no person has written in the thread for `CRON_USER_QUIET_DAYS`. */
export function personSilent(spoke: Date, now: Date): boolean {
	return now.getTime() - spoke.getTime() > CRON_USER_QUIET_DAYS * DAY_MS;
}

async function fromRecord(
	prisma: Pick<PrismaService, "threadWake" | "investigationEvent">,
	threadId: string,
	createdAt: Date,
): Promise<Date> {
	const wakeIds = new Set(
		(
			await prisma.threadWake.findMany({
				where: { investigationId: threadId },
				select: { id: true },
			})
		).map((w) => w.id),
	);
	const rows = await prisma.investigationEvent.findMany({
		where: {
			foldedBy: null,
			investigationId: threadId,
			event: { contains: '"kind":"operator_message"' },
		},
		orderBy: { seq: "desc" },
		take: 50,
		select: { event: true },
	});
	for (const r of rows) {
		try {
			const e = JSON.parse(r.event) as { messageId?: string; ts?: string };
			if (e.messageId && wakeIds.has(e.messageId)) continue;
			if (e.ts) return new Date(e.ts);
		} catch {}
	}
	return createdAt;
}
