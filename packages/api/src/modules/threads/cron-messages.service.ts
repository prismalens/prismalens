// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import type {
	ScheduleMessage,
	ScheduleMessagePage,
} from "@prismalens/contracts";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import type { Projection } from "../investigations/thread-window/projection.js";
import { ThreadWindowService } from "../investigations/thread-window/thread-window.service.js";
import { OPEN_FIRES } from "../wakes/stop-pause.js";

const REPLY_CHARS = 200;

function firstLine(text: string): string | null {
	const line = text
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean);
	return line ? line.slice(0, REPLY_CHARS) : null;
}

/** Where each message stands; one that was tried again, or joined to another, stands at its last try. */
function placesOf(p: Projection): Map<string, number> {
	const places = new Map<string, number>();
	const joined = new Map<string, string[]>();
	p.entries.forEach((e, i) => {
		const [own, ...others] = e.messages ?? [];
		if (!own) return;
		const all = [own, ...others, ...(joined.get(own) ?? [])];
		if (e.kind === "message_queued") joined.set(own, all.slice(1));
		else for (const id of all) places.set(id, i);
	});
	return places;
}

/** The last prose after the message at `from`, before the next one: an agent's first words are often a plan. */
function replyAt(p: Projection, from: number): number | null {
	let reply: number | null = null;
	for (let i = from + 1; i < p.entries.length; i++) {
		const e = p.entries[i];
		if (e?.kind === "operator_message") break;
		if (e?.prose) reply = i;
	}
	return reply;
}

@Injectable()
export class CronMessagesService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly window: ThreadWindowService,
	) {}

	/** A cron job's messages the thread or its queue still holds, newest first: its record decides, not the job's log. */
	async list(
		threadId: string,
		jobId: string,
		limit: number,
		cursor?: string,
	): Promise<ScheduleMessagePage> {
		const before = cursor ? new Date(cursor) : null;
		if (before && Number.isNaN(before.getTime()))
			throw new ORPCError("BAD_REQUEST", { message: "Not a page cursor." });
		const [fires, p] = await Promise.all([
			this.prisma.cronFire.findMany({
				where: {
					investigationId: threadId,
					jobId,
					OR: [{ wakeId: { not: null } }, { outcome: { in: OPEN_FIRES } }],
					...(before ? { dueAt: { lt: before } } : {}),
				},
				orderBy: { dueAt: "desc" },
				select: { dueAt: true, lastDueAt: true, outcome: true, wakeId: true },
			}),
			this.window.projection(threadId),
		]);
		const places = placesOf(p);
		const waits = new Set<string>(OPEN_FIRES);
		const held = fires.flatMap((f) => {
			const at = f.wakeId ? places.get(f.wakeId) : undefined;
			return at !== undefined || waits.has(f.outcome) ? [{ ...f, at }] : [];
		});
		const page = held.slice(0, limit).map((f) => {
			const reply = f.at === undefined ? null : replyAt(p, f.at);
			return {
				fire: f,
				entry: f.at === undefined ? null : p.entries[f.at],
				reply: reply === null ? null : (p.entries[reply] ?? null),
			};
		});
		const said = page.flatMap(({ reply }) =>
			reply ? [{ branchId: reply.branchId, seq: reply.seq }] : [],
		);
		const texts = new Map<string, string | null>();
		if (said.length)
			for (const row of await this.prisma.investigationEvent.findMany({
				where: { investigationId: threadId, OR: said },
				select: { branchId: true, seq: true, event: true },
			})) {
				const e = this.window.lightRow(row.event);
				if (e?.kind === "agent_step")
					texts.set(`${row.branchId}:${row.seq}`, firstLine(e.text));
			}
		return {
			messages: page.map(
				({ fire, entry, reply }): ScheduleMessage => ({
					threadId,
					title: null,
					key: entry?.key ?? null,
					at: entry?.ts ?? fire.lastDueAt.toISOString(),
					reply: reply ? (texts.get(reply.key) ?? null) : null,
				}),
			),
			nextCursor:
				held.length > limit
					? (page.at(-1)?.fire.dueAt.toISOString() ?? null)
					: null,
		};
	}
}
