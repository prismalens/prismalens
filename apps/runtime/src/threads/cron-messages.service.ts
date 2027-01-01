// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import type { ScheduleMessage, ScheduleMessagePage } from "@prismalens/wire";
import type { CronWakeJob } from "../automation/cron/cron.service.js";
import { OPEN_FIRES } from "../automation/wakes/stop-pause.js";
import type { WakesService } from "../automation/wakes/wakes.service.js";
import type { PrismaService } from "../store/prisma/prisma.service.js";
import type { Projection } from "./runs/thread-window/projection.js";
import type { ThreadWindowService } from "./runs/thread-window/thread-window.service.js";

const REPLY_CHARS = 200;

function firstLine(text: string): string | null {
	const line = text
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean);
	return line ? line.slice(0, REPLY_CHARS) : null;
}

/** Where each message stands, null once removed; one that was tried again, or joined to another, stands at its last try. */
function placesOf(p: Projection): Map<string, number | null> {
	const places = new Map<string, number | null>();
	const joined = new Map<string, string[]>();
	p.entries.forEach((e, i) => {
		const [own, ...others] = e.messages ?? [];
		if (!own) return;
		const all = [own, ...others, ...(joined.get(own) ?? [])];
		if (e.kind === "message_queued") joined.set(own, all.slice(1));
		else
			for (const id of all)
				places.set(id, e.kind === "message_withdrawn" ? null : i);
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

export class CronMessagesService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly window: ThreadWindowService,
		private readonly wakes: WakesService,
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
		const [fires, p, wake] = await Promise.all([
			this.prisma.cronFire.findMany({
				where: {
					threadId: threadId,
					jobId,
					OR: [{ wakeId: { not: null } }, { outcome: { in: OPEN_FIRES } }],
					...(before ? { dueAt: { lt: before } } : {}),
				},
				orderBy: { dueAt: "desc" },
				select: { dueAt: true, lastDueAt: true, outcome: true, wakeId: true },
			}),
			this.window.projection(threadId),
			this.wakes.latest(threadId, "cron"),
		]);
		const places = placesOf(p);
		const waits = new Set<string>(OPEN_FIRES);
		const since = ((wake?.payload.jobs ?? []) as CronWakeJob[]).find(
			(j) => j.id === jobId,
		)?.since;
		const carried = new Date(since ?? 0);
		// A fire learns its wake on the pass after it was sent; until then the wake names the job.
		const wakeOf = (f: (typeof fires)[number]) =>
			f.wakeId ??
			(waits.has(f.outcome) && f.dueAt <= carried ? wake?.id : undefined);
		const removed = new Set(
			(
				await this.prisma.queueItem.findMany({
					where: { threadId, senderKind: "schedule", state: "taken_back" },
					select: { id: true },
				})
			).map((i) => i.id),
		);
		// A Stop takes one back too, and cancels its wake: that fire still waits, for Continue.
		for (const { id } of await this.prisma.threadWake.findMany({
			where: { id: { in: [...removed] }, state: "cancelled" },
			select: { id: true },
		}))
			removed.delete(id);
		const held = fires.flatMap((f) => {
			const open = waits.has(f.outcome);
			const id = wakeOf(f);
			if (id && removed.has(id)) return [];
			const at = id ? places.get(id) : undefined;
			if (at === null || (at === undefined && !open)) return [];
			return [{ ...f, at }];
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
			for (const row of await this.prisma.threadEvent.findMany({
				where: { threadId: threadId, OR: said },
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
