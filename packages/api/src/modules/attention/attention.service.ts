// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Attention (#1101 categories 3 and 4). Watches every thread's status and records
 * the moves the operator would want to hear about; keeps where they have read each
 * thread to and the per-device presence leases that silence a watched thread.
 */
import {
	type BeforeApplicationShutdown,
	Injectable,
	Logger,
	type OnApplicationBootstrap,
} from "@nestjs/common";
import {
	ATTENTION_PREFS_KEY,
	type AttentionEvent,
	type AttentionEvents,
	type AttentionEventsInput,
	type AttentionKind,
	AttentionKindSchema,
	type AttentionSignal,
	type AttentionThread,
	type AwayView,
	type CanonicalEvent,
	CanonicalEventSchema,
	DEFAULT_NOTIFY_PREFS,
	type DeliveryClient,
	eligibleNotice,
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
	limitedResumesItself,
	type NotifyPrefs,
	NotifyPrefsSchema,
	PendingAskSchema,
	parseEventKey,
	pendingAsks,
	SeveritySchema,
	STOP_REASONS,
	type ThreadRead,
	type ThreadStatus,
	ThreadStatusSchema,
	threadNoticeBody,
} from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { stepText } from "../incidents/incidents.service.js";
import { ThreadWindowService } from "../investigations/thread-window/thread-window.service.js";
import { SIDE_QUESTION } from "../threads/side-question.js";
import { ThreadStatusService } from "../threads/thread-status.service.js";
import { alertStarted } from "./alert-started.js";
import { attentionKindOf, mayNotify, staleKinds } from "./attention-rules.js";
import { DELIVERY_LIMIT, DeliveryDesk } from "./delivery.js";
import { PRESENCE_TTL_MS, PresenceLeases } from "./presence.js";

const ACTIVITY_KEY = "attention.activity";
// Reading an answer cannot resolve a pending question or a blocked agent.
const READ_BY_POSITION: AttentionKind[] = ["finished", "started", "failed"];
const RECENT_MS = 15 * 60_000;
/** A first sighting this soon after creation is the thread's start. */
const FRESH_MS = 2 * 60_000;
/** Time-based moves (a limit's reset, a wake) are caught on this tick. */
const TICK_MS = 20_000;
/** No visible tab for this long starts a new "away". */
export const AWAY_GAP_MS = 15 * 60_000;
/** Away this long, Home shows a card per thread instead of a line. */
export const LONG_GAP_MS = 2 * 60 * 60_000;
const STILL_GOING: ThreadStatus[] = [
	"working",
	"waiting",
	"approval",
	"question",
	"limited",
];

interface Activity {
	lastActiveAt: string | null;
	awaySince: string | null;
	gapMs: number;
}

/** A thread another thread's agent started; a person's fork or side question was not. */
const agentStarted = (r: { parentId: string | null; role: string | null }) =>
	!!r.parentId && r.role !== "fork" && r.role !== SIDE_QUESTION;

const THREAD_SELECT = {
	id: true,
	title: true,
	kind: true,
	status: true,
	parentId: true,
	rootId: true,
	role: true,
	depth: true,
	triggerType: true,
	scheduleId: true,
	incidentId: true,
	createdAt: true,
	updatedAt: true,
	lastActivityAt: true,
	lastTurnOutcome: true,
	awaitingApprovalAt: true,
	autoPause: true,
	limitResetsAt: true,
	autoResume: true,
	eventOrdinal: true,
	eventGeneration: true,
	rootCause: true,
	report: true,
	summary: true,
	error: true,
	endReason: true,
	incident: { select: { id: true, number: true, severity: true, title: true } },
	completedAt: true,
	attention: { select: { lastStatus: true, follow: true, turnEndedAt: true } },
} as const;

/** A person started it: not an alert, a schedule, or another thread. */
export function triggered(row: {
	triggerType: string | null;
	scheduleId: string | null;
	incidentId: string | null;
}): boolean {
	if (row.scheduleId) return true;
	const t = row.triggerType;
	if (t && t !== "manual" && t !== "re_trigger") return true;
	return !!row.incidentId && !t;
}

/** A last step that is the report itself reads as its summary, never as JSON. */
function reportSummary(text: string | null): string | null {
	if (!text?.startsWith("{")) return text;
	try {
		const r = JSON.parse(text) as { summary?: unknown; rootCause?: unknown };
		const s = typeof r.summary === "string" ? r.summary : r.rootCause;
		return typeof s === "string" && s.trim() ? s.trim() : null;
	} catch {
		// Cut at 280 chars it no longer parses: the run's summary stands in.
		return null;
	}
}

@Injectable()
export class AttentionService
	implements OnApplicationBootstrap, BeforeApplicationShutdown
{
	private readonly logger = new Logger(AttentionService.name);
	readonly presence = new PresenceLeases();
	private readonly desk = new DeliveryDesk();

	async delivery(scope: string, client: DeliveryClient) {
		const prefs = await this.prefs();
		const rows = await this.prisma.attentionEvent.findMany({
			where: { readAt: null, investigation: { archivedAt: null } },
			select: {
				id: true,
				createdAt: true,
				investigationId: true,
				status: true,
				kind: true,
				detail: true,
				resetsAt: true,
				notify: true,
				silenced: true,
				investigation: {
					select: {
						attention: { select: { follow: true } },
						agentInstance: true,
						harness: true,
					},
				},
			},
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			take: DELIVERY_LIMIT,
		});
		const signals: AttentionSignal[] = [];
		for (const row of rows.reverse()) {
			// A thread can be deleted between the event and relation reads.
			if (!row.investigation) continue;
			const kind = AttentionKindSchema.safeParse(row.kind);
			if (!kind.success) continue;
			signals.push({
				occurredAt: row.createdAt.getTime(),
				id: row.id,
				threadId: row.investigationId,
				kind: kind.data,
				readAt: null,
				detail: row.detail,
				resetsAt: row.resetsAt?.toISOString() ?? null,
				notify: row.notify,
				silenced: row.silenced,
				thread: { follow: row.investigation.attention?.follow ?? null },
				account:
					row.investigation.agentInstance ??
					row.investigation.harness ??
					undefined,
			});
		}
		// A single scan can fill the page. UUID order cannot tell a hidden sibling from a later arrival.
		const oldest = rows[0];
		const hidden =
			rows.length === DELIVERY_LIMIT &&
			this.desk.needsBaseline(scope, client) &&
			oldest &&
			oldest.createdAt.getTime() === rows.at(-1)?.createdAt.getTime()
				? await this.prisma.attentionEvent.findMany({
						where: {
							readAt: null,
							investigation: { archivedAt: null },
							createdAt: oldest.createdAt,
							id: { lt: oldest.id },
						},
						select: { id: true },
					})
				: [];
		const notice = this.desk.update(
			scope,
			client,
			signals,
			prefs,
			clock.now(),
			hidden.map((e) => e.id),
		);
		const active = signals
			.filter((e) => eligibleNotice(e, prefs))
			.map((e) => e.id);
		const body =
			!notice || (notice.channel === "native" && prefs.mode === "sound")
				? ""
				: notice.count > 1
					? `${notice.count} threads have updates.`
					: threadNoticeBody(
							notice.kind,
							rows.find((row) => row.id === notice.eventId)?.status,
						);
		const target = this.desk.target(scope);
		return { notice, active, body, ...(target ? { target } : {}) };
	}
	private readonly stop = new AbortController();
	private timer: NodeJS.Timeout | undefined;
	private scanning: Promise<number> | null = null;
	private again = false;
	private debounce: NodeJS.Timeout | undefined;

	constructor(
		private readonly prisma: PrismaService,
		private readonly statuses: ThreadStatusService,
		private readonly window: ThreadWindowService,
	) {}

	onApplicationBootstrap(): void {
		this.window.registerPosition("unread", (id, p) =>
			this.firstUnseen(id, p).then((u) => u.key),
		);
		void this.follow();
		void this.settleCovered(null, clock.date()).then(
			(n) => n && liveChanges.noteTopic("attention"),
			() => undefined,
		);
		this.timer = clock.setInterval(() => this.soon(), TICK_MS);
		this.timer.unref();
		this.soon();
	}

	/** The database closes after this, so a scan in flight ends first. */
	async beforeApplicationShutdown(): Promise<void> {
		this.stop.abort();
		clock.clearInterval(this.timer);
		clock.clearTimeout(this.debounce);
		await this.scanning?.catch(() => undefined);
	}

	/** Re-scan on each change hint for runs and their events. */
	private async follow(): Promise<void> {
		try {
			for await (const change of liveChanges.subscribe(this.stop.signal))
				if (
					"reset" in change ||
					change.topics.includes("investigations") ||
					change.topics.includes("threads") ||
					change.activity?.length
				)
					this.soon();
		} catch (error) {
			this.logger.warn(`Attention stopped following changes: ${error}`);
		}
	}

	private soon(): void {
		if (this.stop.signal.aborted) return;
		clock.clearTimeout(this.debounce);
		this.debounce = clock.setTimeout(() => {
			void this.scan().catch((error: unknown) =>
				this.logger.warn(`Attention scan failed: ${String(error)}`),
			);
		}, 300);
		this.debounce.unref?.();
	}

	/** One scan at a time; a hint during a scan runs one more after it. */
	scan(now = clock.date()): Promise<number> {
		if (this.scanning) {
			this.again = true;
			return this.scanning;
		}
		this.scanning = this.scanOnce(now).finally(() => {
			this.scanning = null;
			if (this.again) {
				this.again = false;
				this.soon();
			}
		});
		return this.scanning;
	}

	/** Compares each candidate thread's status with the last one seen; returns events recorded. */
	private async scanOnce(now: Date): Promise<number> {
		const since = new Date(now.getTime() - RECENT_MS);
		const asked = await this.prisma.toolAsk.findMany({
			where: { status: "open" },
			select: { threadId: true, openedAt: true },
		});
		const pending = new Set(asked.map((a) => a.threadId));
		const unreadAsk = { kind: "needs_you", readAt: null };
		const rows = await this.prisma.investigation.findMany({
			where: {
				archivedAt: null,
				OR: [
					{ status: { in: [...LIVE_WORKFLOW_STATUSES] } },
					{ updatedAt: { gte: since } },
					{ lastActivityAt: { gte: since } },
					{ attention: { is: { lastStatus: { in: STILL_GOING } } } },
					{ attentionEvents: { some: unreadAsk } },
					{
						id: {
							in: asked
								.filter((a) => a.openedAt >= since)
								.map((a) => a.threadId),
						},
					},
				],
			},
			select: {
				...THREAD_SELECT,
				attentionEvents: {
					where: unreadAsk,
					select: { id: true },
				},
			},
			take: 500,
		});
		if (!rows.length) return 0;
		const status = await this.statuses.statuses(
			rows.map((r) => ({
				id: r.id,
				status: r.status,
				lastTurnOutcome: r.lastTurnOutcome,
				awaitingApprovalAt: r.awaitingApprovalAt,
				autoPause: r.autoPause,
				lastActivityAt: r.lastActivityAt ?? r.updatedAt,
			})),
			now,
		);
		// An event at or behind where the operator has read to is born read (What changed, #1101 cat 3).
		const reads = new Map(
			(
				await this.prisma.threadRead.findMany({
					where: { investigationId: { in: rows.map((r) => r.id) } },
					select: { investigationId: true, generation: true, ordinal: true },
				})
			).map((r) => [r.investigationId, r]),
		);
		// The scan's writes go in one transaction, not three per row: 500 new threads were ~1500 fsyncs (#1154).
		const marks: Prisma.PrismaPromise<unknown>[] = [];
		const events: Prisma.AttentionEventCreateManyInput[] = [];
		const closedAsks: string[] = [];
		let limitTold = false;
		for (const row of rows) {
			const info = status.get(row.id);
			if (!info) continue;
			const next = info.status;
			const seen = row.attention;
			const ended = row.completedAt;
			// A turn that started and ended between two scans shows only a newer end.
			const newTurn =
				!!seen &&
				!!ended &&
				(!seen.turnEndedAt || ended > seen.turnEndedAt) &&
				!isWorkflowLive(row.status);
			const prev =
				seen === null
					? undefined
					: newTurn && seen.turnEndedAt
						? "working"
						: (ThreadStatusSchema.safeParse(seen.lastStatus).data ?? null);
			if (prev === next && !newTurn) {
				// A durable ask can close between the two reads of the preceding scan.
				if (!pending.has(row.id) && staleKinds(next).includes("needs_you"))
					closedAsks.push(...row.attentionEvents.map((e) => e.id));
				continue;
			}
			const isTriggered = triggered(row);
			const kind = attentionKindOf({
				prev,
				next,
				triggered: isTriggered,
				fresh: now.getTime() - row.createdAt.getTime() <= FRESH_MS,
			});
			marks.push(
				this.prisma.threadAttention.upsert({
					where: { investigationId: row.id },
					create: {
						investigationId: row.id,
						lastStatus: next,
						turnEndedAt: ended,
					},
					update: { lastStatus: next, turnEndedAt: ended },
				}),
				this.prisma.attentionEvent.updateMany({
					where: {
						investigationId: row.id,
						readAt: null,
						kind: {
							in: staleKinds(next).filter((k) => {
								if (k === "needs_you") return !pending.has(row.id);
								return seen?.lastStatus === k;
							}),
						},
					},
					data: { readAt: now },
				}),
			);
			if (!kind) continue;
			const event = await this.eventOf(
				row,
				kind,
				next,
				// A host stop (no disk) is Blocked with no provider mode; its word rides in the same slot.
				info.mode ?? info.host ?? null,
				isTriggered,
				now,
				limitTold,
			);
			if (
				event.kind === "limited" &&
				event.notify &&
				event.resetsAt &&
				new Date(event.resetsAt) > now
			)
				limitTold = true;
			const read = reads.get(row.id);
			events.push(
				READ_BY_POSITION.includes(kind) &&
					read &&
					read.generation === row.eventGeneration &&
					read.ordinal >= row.eventOrdinal
					? { ...event, readAt: now }
					: event,
			);
		}
		if (closedAsks.length) {
			const { count } = await this.prisma.attentionEvent.updateMany({
				where: { id: { in: closedAsks }, readAt: null },
				data: { readAt: now },
			});
			if (count) liveChanges.noteTopic("attention");
		}
		if (marks.length) {
			await this.prisma.$transaction([
				...marks,
				this.prisma.attentionEvent.createMany({ data: events }),
			]);
			// A scan that changed nothing says nothing: each hint re-reads every attention list (#1130).
			liveChanges.noteTopic("attention");
		}
		// A read can land between the look above and the insert; an unchanged scan retries a failed settle.
		if (
			await this.settleCovered(
				rows.map((r) => r.id),
				now,
			)
		)
			liveChanges.noteTopic("attention");
		return events.length;
	}

	/**
	 * Unread events at or behind their thread's read position turn read, so What changed
	 * leaves out what was already read; at start, it also clears rows older builds left.
	 */
	private async settleCovered(
		ids: string[] | null,
		now: Date,
	): Promise<number> {
		const unread = await this.prisma.attentionEvent.findMany({
			where: {
				readAt: null,
				kind: { in: READ_BY_POSITION },
				...(ids ? { investigationId: { in: ids } } : {}),
			},
			select: {
				id: true,
				investigationId: true,
				ordinal: true,
				generation: true,
			},
		});
		if (!unread.length) return 0;
		const reads = new Map(
			(
				await this.prisma.threadRead.findMany({
					where: {
						investigationId: {
							in: [...new Set(unread.map((e) => e.investigationId))],
						},
					},
					select: { investigationId: true, generation: true, ordinal: true },
				})
			).map((r) => [r.investigationId, r]),
		);
		const covered = unread
			.filter((e) => {
				const read = reads.get(e.investigationId);
				return (
					!!read &&
					read.generation === e.generation &&
					read.ordinal >= e.ordinal
				);
			})
			.map((e) => e.id);
		if (!covered.length) return 0;
		const { count } = await this.prisma.attentionEvent.updateMany({
			where: { id: { in: covered }, readAt: null },
			data: { readAt: now },
		});
		return count;
	}

	/**
	 * A usage limit is the account's, not one thread's: once one limited thread has notified for
	 * a window still running, an agent-started thread hitting it adds no second notice (#1101 cat 10).
	 */
	private async limitAlreadyTold(
		kind: AttentionKind,
		row: { parentId: string | null; role: string | null },
		now: Date,
		toldThisScan: boolean,
	): Promise<boolean> {
		if (
			kind !== "limited" ||
			!agentStarted(row) ||
			STOP_REASONS.usage_limit.tellsHuman !== "once_per_limit"
		)
			return false;
		if (toldThisScan) return true;
		return (
			(await this.prisma.attentionEvent.count({
				where: { kind: "limited", notify: true, resetsAt: { gt: now } },
			})) > 0
		);
	}

	private async eventOf(
		row: {
			id: string;
			parentId: string | null;
			role: string | null;
			eventOrdinal: number;
			eventGeneration: number;
			limitResetsAt: Date | null;
			autoResume?: boolean | null;
			triggerType: string | null;
			attention: { follow: string | null } | null;
		},
		kind: AttentionKind,
		next: ThreadStatus,
		mode: string | null,
		isTriggered: boolean,
		now: Date,
		limitTold: boolean,
	): Promise<Prisma.AttentionEventCreateManyInput> {
		const follow =
			row.attention?.follow === "watch" || row.attention?.follow === "mute"
				? row.attention.follow
				: null;
		const notify =
			mayNotify({
				kind,
				follow,
				agentStarted: agentStarted(row),
				triggered: isTriggered,
			}) &&
			// A Limited thread that resumes by itself is listed, not announced.
			!(
				kind === "limited" &&
				limitedResumesItself({
					autoResume: row.autoResume !== false,
					resetKnown: !!row.limitResetsAt,
				})
			) &&
			!(await this.limitAlreadyTold(kind, row, now, limitTold));
		const viewers = this.presence.viewers(row.id, now.getTime());
		const revoked = viewers.length
			? new Set(
					(
						await this.prisma.deviceSession.findMany({
							where: { id: { in: viewers }, revokedAt: { not: null } },
							select: { id: true },
						})
					).map((d) => d.id),
				)
			: new Set<string>();
		const silenced = viewers.some((v) => !revoked.has(v));
		const detail =
			kind === "needs_you"
				? await this.askTitle(row.id)
				: kind === "limited" || kind === "blocked"
					? mode
					: kind === "started"
						? row.triggerType
						: null;
		return {
			investigationId: row.id,
			kind,
			status: next,
			detail,
			resetsAt: kind === "limited" ? row.limitResetsAt : null,
			ordinal: row.eventOrdinal,
			generation: row.eventGeneration,
			notify,
			silenced,
			createdAt: now,
		};
	}

	/** The newest open ask's title: a run's from its record, a tool's from its table. */
	private async askTitle(id: string): Promise<string | null> {
		const tool = await this.prisma.toolAsk.findFirst({
			where: { threadId: id, status: "open" },
			orderBy: { openedAt: "desc" },
			select: { ask: true },
		});
		if (tool) {
			const ask = PendingAskSchema.safeParse(JSON.parse(tool.ask));
			if (ask.success) return ask.data.title;
		}
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId: id,
				OR: [
					{ event: { contains: '"kind":"permission_' } },
					{ event: { contains: '"kind":"ask_' } },
				],
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		});
		const events: CanonicalEvent[] = [];
		for (const r of rows) {
			const parsed = CanonicalEventSchema.safeParse(JSON.parse(r.event));
			if (parsed.success) events.push(parsed.data);
		}
		return pendingAsks(id, events).at(-1)?.title ?? null;
	}

	// ---- the event list and the away view ----

	async events(input: AttentionEventsInput): Promise<AttentionEvents> {
		const rows = await this.prisma.attentionEvent.findMany({
			where: {
				...(input.filter === "unread" ? { readAt: null } : {}),
				investigation: { archivedAt: null },
			},
			orderBy: { createdAt: "desc" },
			take: input.limit,
		});
		// Threads, not events: the list draws one row per thread, so its count matches it (#1193).
		const unread = (
			await this.prisma.attentionEvent.groupBy({
				by: ["investigationId"],
				where: { readAt: null, investigation: { archivedAt: null } },
			})
		).length;
		return { events: await this.views(rows), unread };
	}

	async markRead(ids?: string[], now = clock.date()): Promise<number> {
		const { count } = await this.prisma.attentionEvent.updateMany({
			where: { readAt: null, ...(ids ? { id: { in: ids } } : {}) },
			data: { readAt: now },
		});
		if (count) liveChanges.noteTopic("attention");
		return count;
	}

	async away(): Promise<AwayView> {
		const activity = await this.activity();
		const rows = await this.prisma.attentionEvent.findMany({
			where: { readAt: null, investigation: { archivedAt: null } },
			orderBy: { createdAt: "desc" },
			take: 200,
		});
		const events = await this.views(rows);
		// One group per thread: a started thread is a sibling, never rolled into its starter (#1101 cat 3).
		const byThread = new Map<string, AttentionEvent[]>();
		for (const e of events)
			byThread.set(e.thread.id, [...(byThread.get(e.thread.id) ?? []), e]);
		const groups: AwayView["groups"] = [...byThread.values()].flatMap((list) =>
			list[0]
				? [
						{
							root: list[0].thread,
							threads: [{ thread: list[0].thread, events: list }],
						},
					]
				: [],
		);
		return {
			since: activity.awaySince,
			long: activity.gapMs >= LONG_GAP_MS,
			groups,
		};
	}

	private async views(
		rows: Array<{
			id: string;
			investigationId: string;
			kind: string;
			detail: string | null;
			resetsAt: Date | null;
			createdAt: Date;
			readAt: Date | null;
			notify: boolean;
			silenced: boolean;
			status: string | null;
		}>,
	): Promise<AttentionEvent[]> {
		const threads = new Map(
			(
				await this.threads([...new Set(rows.map((r) => r.investigationId))])
			).map((t) => [t.id, t]),
		);
		const out: AttentionEvent[] = [];
		for (const r of rows) {
			const thread = threads.get(r.investigationId);
			const kind = AttentionKindSchema.safeParse(r.kind);
			if (!thread || !kind.success) continue;
			out.push({
				id: r.id,
				threadId: r.investigationId,
				kind: kind.data,
				detail: r.detail,
				resetsAt: r.resetsAt?.toISOString() ?? null,
				at: r.createdAt.toISOString(),
				readAt: r.readAt?.toISOString() ?? null,
				notify: r.notify,
				silenced: r.silenced,
				status: ThreadStatusSchema.safeParse(r.status).data ?? null,
				thread,
			});
		}
		return out;
	}

	/** What a card or a notification says about each thread. */
	async threads(ids: string[], now = clock.date()): Promise<AttentionThread[]> {
		if (!ids.length) return [];
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: ids } },
			select: THREAD_SELECT,
		});
		const starterIds = [
			...new Set(
				rows.flatMap((r) =>
					agentStarted(r) && r.parentId ? [r.parentId] : [],
				),
			),
		];
		const starterTitles = new Map(
			(
				await this.prisma.investigation.findMany({
					where: { id: { in: starterIds } },
					select: { id: true, title: true },
				})
			).map((r) => [r.id, r.title]),
		);
		const status = await this.statuses.statuses(
			rows.map((r) => ({
				id: r.id,
				status: r.status,
				lastTurnOutcome: r.lastTurnOutcome,
				awaitingApprovalAt: r.awaitingApprovalAt,
				autoPause: r.autoPause,
				lastActivityAt: r.lastActivityAt ?? r.updatedAt,
			})),
			now,
		);
		const answers = await this.answers(rows.map((r) => r.id));
		return rows.map((r) => {
			const report = handover(r.report);
			const starterId = agentStarted(r) ? r.parentId : null;
			return {
				id: r.id,
				// A run an alert started has no brief of its own: its incident's title names it.
				title: r.title ?? r.incident?.title ?? null,
				kind: r.kind,
				startedBy: starterId
					? { id: starterId, title: starterTitles.get(starterId) ?? null }
					: null,
				// Severity is an alert's facet: a person's thread on an incident has none (#1101).
				incident:
					r.incident && alertStarted(r)
						? {
								id: r.incident.id,
								number: r.incident.number,
								severity:
									SeveritySchema.safeParse(r.incident.severity).data ??
									"medium",
							}
						: null,
				cause: report.cause ?? r.rootCause,
				nextCommand: report.command,
				// A scheduled run often records only its summary, no agent text (#1101 cat 3).
				answer: answers.get(r.id) ?? r.summary ?? null,
				error: r.status === "failed" ? r.error : null,
				endReason: r.endReason,
				status: status.get(r.id)?.status ?? null,
				follow:
					r.attention?.follow === "watch" || r.attention?.follow === "mute"
						? r.attention.follow
						: null,
			};
		});
	}

	/** The agent's latest sentence per thread. */
	private async answers(ids: string[]): Promise<Map<string, string>> {
		const found = await Promise.all(
			ids.map((id) =>
				this.prisma.investigationEvent.findFirst({
					where: {
						foldedBy: null,
						investigationId: id,
						AND: [
							{ event: { contains: '"kind":"agent_step"' } },
							{ NOT: { event: { contains: '"text":""' } } },
						],
					},
					orderBy: { seq: "desc" },
					select: { investigationId: true, event: true },
				}),
			),
		);
		const out = new Map<string, string>();
		for (const e of found) {
			const text = e ? reportSummary(stepText(e.event)) : null;
			if (e && text) out.set(e.investigationId, text);
		}
		return out;
	}

	// ---- read positions ----

	/** The first unseen message after the read position, and how many there are. */
	private async firstUnseen(
		id: string,
		p: {
			gen: number;
			entries: Array<{ key: string; ordinal: number; entry: unknown }>;
		},
	): Promise<{ key: string | null; count: number; readAt: Date | null }> {
		const read = await this.prisma.threadRead.findUnique({
			where: { investigationId: id },
		});
		if (!read) return { key: null, count: 0, readAt: null };
		const after = read.generation === p.gen ? read.ordinal : -1;
		let key: string | null = null;
		let count = 0;
		for (const e of p.entries) {
			if (e.ordinal <= after || !e.entry) continue;
			key ??= e.key;
			count++;
		}
		return { key, count, readAt: read.readAt };
	}

	async threadRead(id: string): Promise<ThreadRead> {
		const p = await this.window.projection(id);
		const u = await this.firstUnseen(id, p);
		return {
			readAt: u.readAt?.toISOString() ?? null,
			firstUnseen: u.key,
			newCount: u.count,
		};
	}

	/**
	 * Advances the read position to the event shown; never moves it back. Reaching
	 * the tail also marks the thread visited, which clears its unseen mark.
	 */
	async markThreadRead(
		id: string,
		key: string,
		now = clock.date(),
	): Promise<boolean> {
		const at = parseEventKey(key);
		if (!at) return false;
		const [thread, event] = await Promise.all([
			this.prisma.investigation.findUnique({
				where: { id },
				select: { eventGeneration: true, eventOrdinal: true },
			}),
			this.prisma.investigationEvent.findFirst({
				where: {
					foldedBy: null,
					investigationId: id,
					branchId: at.branchId,
					seq: at.seq,
				},
				select: { ordinal: true },
			}),
		]);
		if (!thread || !event) return false;
		const gen = thread.eventGeneration;
		const read = await this.prisma.threadRead.findUnique({
			where: { investigationId: id },
		});
		if (read && read.generation === gen && read.ordinal >= event.ordinal)
			return false;
		await this.prisma.threadRead.upsert({
			where: { investigationId: id },
			create: {
				investigationId: id,
				generation: gen,
				ordinal: event.ordinal,
				readAt: now,
			},
			update: { generation: gen, ordinal: event.ordinal, readAt: now },
		});
		const tail = event.ordinal >= thread.eventOrdinal;
		const marked = await this.prisma.attentionEvent.updateMany({
			where: {
				investigationId: id,
				readAt: null,
				kind: { in: READ_BY_POSITION },
				generation: gen,
				ordinal: { lte: event.ordinal },
			},
			data: { readAt: now },
		});
		if (tail) {
			const row = await this.prisma.investigation.findUnique({
				where: { id },
				select: { updatedAt: true },
			});
			if (row)
				await this.prisma.investigation.updateMany({
					where: { id, updatedAt: row.updatedAt },
					data: { lastVisitedAt: now, updatedAt: row.updatedAt },
				});
		}
		// The event lists change only when an event turned read (#1130); the feed's unseen mark
		// rides the visit's own hint, so no list re-reads for a read position alone (#1181).
		if (marked.count) liveChanges.noteTopic("attention");
		return true;
	}

	// ---- presence and away ----

	async hold(
		deviceId: string,
		threadId: string | null,
		visible: boolean,
		now = clock.date(),
	): Promise<{ ttlMs: number }> {
		if (!visible) {
			this.presence.drop(deviceId);
			return { ttlMs: PRESENCE_TTL_MS };
		}
		this.presence.hold(deviceId, threadId, now.getTime());
		await this.touch(now);
		return { ttlMs: PRESENCE_TTL_MS };
	}

	/** Notes the operator is here; a gap since the last visible tab starts a new away. */
	async touch(now = clock.date()): Promise<Activity> {
		const a = await this.activity();
		const last = a.lastActiveAt ? Date.parse(a.lastActiveAt) : null;
		const gap = last === null ? 0 : now.getTime() - last;
		if (last !== null && gap < 30_000) return a;
		const next: Activity =
			last === null || gap >= AWAY_GAP_MS
				? {
						lastActiveAt: now.toISOString(),
						awaySince: a.lastActiveAt,
						gapMs: gap,
					}
				: { ...a, lastActiveAt: now.toISOString() };
		await this.writeSetting(ACTIVITY_KEY, next);
		return next;
	}

	async activity(): Promise<Activity> {
		const raw = await this.readSetting(ACTIVITY_KEY);
		const v = (raw ?? {}) as Partial<Activity>;
		return {
			lastActiveAt: typeof v.lastActiveAt === "string" ? v.lastActiveAt : null,
			awaySince: typeof v.awaySince === "string" ? v.awaySince : null,
			gapMs: typeof v.gapMs === "number" ? v.gapMs : 0,
		};
	}

	// ---- choices ----

	async prefs(): Promise<NotifyPrefs> {
		return (
			NotifyPrefsSchema.safeParse(await this.readSetting(ATTENTION_PREFS_KEY))
				.data ?? DEFAULT_NOTIFY_PREFS
		);
	}

	async setPrefs(prefs: NotifyPrefs): Promise<NotifyPrefs> {
		await this.writeSetting(ATTENTION_PREFS_KEY, prefs);
		liveChanges.noteTopic("attention");
		return prefs;
	}

	async setFollow(
		id: string,
		follow: "watch" | "mute" | null,
	): Promise<{ follow: "watch" | "mute" | null } | null> {
		const thread = await this.prisma.investigation.findUnique({
			where: { id },
			select: { id: true },
		});
		if (!thread) return null;
		await this.prisma.threadAttention.upsert({
			where: { investigationId: id },
			create: { investigationId: id, follow },
			update: { follow },
		});
		liveChanges.noteTopic("attention");
		return { follow };
	}

	private async readSetting(key: string): Promise<unknown> {
		const row = await this.prisma.setting.findUnique({ where: { key } });
		if (!row) return null;
		try {
			return JSON.parse(row.value) as unknown;
		} catch {
			return null;
		}
	}

	private async writeSetting(key: string, value: unknown): Promise<void> {
		const json = JSON.stringify(value);
		await this.prisma.setting.upsert({
			where: { key },
			create: { key, value: json, type: "json", category: "notifications" },
			update: { value: json },
		});
	}
}

/** An incident report's cause and its first command, for the handover card. */
export function handover(raw: string | null): {
	cause: string | null;
	command: string | null;
} {
	if (!raw) return { cause: null, command: null };
	try {
		const r = JSON.parse(raw) as {
			rootCause?: unknown;
			nextSteps?: Array<{ command?: unknown }>;
		};
		const command = Array.isArray(r.nextSteps)
			? r.nextSteps.find((s) => typeof s?.command === "string")?.command
			: undefined;
		return {
			cause: typeof r.rootCause === "string" ? r.rootCause : null,
			command: typeof command === "string" ? command : null,
		};
	} catch {
		return { cause: null, command: null };
	}
}
