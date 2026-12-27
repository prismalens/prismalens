// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Optional } from "@nestjs/common";
import { LIVE_WORKFLOW_STATUSES } from "@prismalens/contracts";
import {
	type Failure,
	fail,
	isFailure,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { rootOf } from "../../infrastructure/dispatch/job-store.js";
import { fromSystem } from "../../infrastructure/dispatch/message-origin.js";
import { ThreadTreeService } from "../thread-tree/thread-tree.service.js";
import { TreeIo } from "../thread-tree/tree-io.service.js";
import type { ThreadCaller } from "./caller.js";
import { InsideCallers } from "./inside-callers.service.js";
import { Kept } from "./kept.js";
import { said } from "./said.js";
import {
	hasEnded,
	isPlainWork,
	shortId,
	type ThreadFact,
	ThreadFacts,
	targetOf,
} from "./thread-facts.service.js";

export interface WaitInput {
	threads?: string[];
	/** From outside only: what this caller was already told. */
	cursor?: string;
}

export const WAITED_AT_ONCE = 50;
/** Threads looked through for the ones a caller started and has not settled. */
const STARTED_LOOKED_AT = 200;
/** A wait with no news for this long is dropped. */
export const WAIT_KEPT_MS = 7 * 24 * 60 * 60_000;
/** Refused reopens of an ended waiter before its waits are dropped. */
const REOPEN_TRIES = 30;
/** A thread goes quiet with no write, so its state is read again at least this often. */
const READ_AGAIN_MS = 10_000;
/** How long a call from outside is held, under the shortest limit known MCP clients cut a call at. */
export const HOLD_MS = 50_000;

interface Told {
	/** The threads it named; null: all it started. */
	ids: string[] | null;
	seen: Map<string, string>;
}

/** What a caller is told once: a status, and since when it has held. */
const printOf = (f: ThreadFact) =>
	`${f.info.status}${f.quiet ? "|quiet" : ""}|${f.since?.getTime() ?? 0}`;

const count = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

const logger = new Logger({ context: "ThreadWaits" });

/**
 * `pl_thread_wait`. A run is sent one message when a thread changes, which survives its turn and a
 * restart; an app's call is held until something changes, as it can't be sent anything.
 */
@Injectable()
export class ThreadWaits {
	private readonly told = new Kept<Told>("w");
	private readonly refused = new Map<string, number>();
	private looked = { version: -1, at: 0 };

	constructor(
		private readonly prisma: PrismaService,
		private readonly facts: ThreadFacts,
		private readonly callers: InsideCallers,
		private readonly io: TreeIo,
		@Optional() private readonly tree?: ThreadTreeService,
	) {}

	wait(
		caller: ThreadCaller,
		input: WaitInput,
		signal: AbortSignal,
	): Promise<ToolOutcome> {
		return caller.self
			? this.register(caller, caller.self, input)
			: this.hold(caller, input, signal);
	}

	private async targets(
		caller: ThreadCaller,
		names: string[] | undefined,
	): Promise<{ ids: string[]; notes: string[] } | Failure> {
		if (names?.length) {
			const { rows, failures } = await this.facts.findAll(caller, names);
			if (failures.some((f) => f.failure.error === "not_found"))
				await caller.noteDenied?.("not_found", null);
			if (!rows.length) return failures[0] as Failure;
			return {
				ids: rows.map((r) => r.id),
				notes: failures.map((f) => f.failure.message),
			};
		}
		const started = await this.facts.of(
			await this.facts.rows(caller, await caller.mine(), STARTED_LOOKED_AT),
		);
		const open = started.filter((f) => !f.settled);
		if (!open.length)
			return fail(
				"invalid_input",
				"You started no thread that is still open.",
				"Name the threads to wait for in `threads`.",
			);
		return {
			ids: open.slice(0, WAITED_AT_ONCE).map((f) => f.row.id),
			notes:
				open.length > WAITED_AT_ONCE
					? [
							`Only the ${WAITED_AT_ONCE} with the newest activity are waited for; name the others.`,
						]
					: [],
		};
	}

	// ---------- a run ----------

	private async register(
		caller: ThreadCaller,
		runId: string,
		input: WaitInput,
	): Promise<ToolOutcome> {
		const jobNow = (db: Pick<PrismaService, "job">) =>
			db.job.findUnique({
				where: { threadId: runId },
				select: { payload: true, root: true },
			});
		const root = rootOf(await jobNow(this.prisma), runId);
		const got = await this.targets(caller, input.threads);
		if (isFailure(got)) return got;
		// Before the state is read: a thread that ends in between ended after the wait began.
		const createdAt = clock.date();
		const facts = await this.facts.byIds(caller, got.ids);
		const open = facts.filter((f) => !hasEnded(f));
		const ended = facts.filter(hasEnded);
		const ids = open.map((f) => f.row.id);
		const kept = await this.prisma.$transaction(async (tx) => {
			// With the write: a stop ends the waits it finds, and would miss one made after it.
			const going = await tx.thread.count({
				where: {
					id: runId,
					stopRequestedAt: null,
					status: { in: [...LIVE_WORKFLOW_STATUSES] },
				},
			});
			const job = await jobNow(tx);
			if (!going || rootOf(job, runId) !== root) return false;
			await tx.threadWait.deleteMany({
				where: { waiterId: runId, targetId: { in: ids } },
			});
			await tx.threadWait.createMany({
				data: ids.map((targetId) => ({ waiterId: runId, targetId, createdAt })),
			});
			return true;
		});
		if (!kept)
			return fail(
				"invalid_input",
				"This thread was stopped, so it waits for nothing.",
				"End your turn.",
			);
		const lines = await this.facts.lines(caller, [...open, ...ended]);
		const list = (from: number, to: number) =>
			lines.slice(from, to).map((l) => `- ${l}`);
		return said(
			[
				...(open.length
					? [
							`Waiting for ${count(open.length, "thread")}. PrismaLens sends you a message when one changes, so don't poll:`,
							...list(0, open.length),
						]
					: ["Nothing to wait for: they have all ended."]),
				...(ended.length
					? [
							`Already ended, so not waited for:`,
							...list(open.length, lines.length),
						]
					: []),
				...got.notes,
			].join("\n"),
		);
	}

	/** Tells each run about the threads it waits for that changed. Runs on the thread tick. */
	async sweep(): Promise<void> {
		const { topicVersion: version } = liveChanges;
		const now = clock.now();
		if (version === this.looked.version && now - this.looked.at < READ_AGAIN_MS)
			return;
		const waits = await this.prisma.threadWait.findMany({
			orderBy: { createdAt: "asc" },
		});
		let left = false;
		const byWaiter = new Map<string, Map<string, Date>>();
		const old: string[] = [];
		for (const w of waits) {
			if (now - w.createdAt.getTime() >= WAIT_KEPT_MS) {
				old.push(w.waiterId);
				continue;
			}
			const its = byWaiter.get(w.waiterId) ?? new Map<string, Date>();
			byWaiter.set(w.waiterId, its.set(w.targetId, w.createdAt));
		}
		if (old.length)
			await this.prisma.threadWait.deleteMany({
				where: { createdAt: { lte: new Date(now - WAIT_KEPT_MS) } },
			});
		for (const [waiter, its] of byWaiter)
			try {
				if (!(await this.tell(waiter, its))) left = true;
			} catch (e) {
				left = true;
				logger.warn(
					`Could not tell ${waiter} about the threads it waits for: ${(e as Error).message}`,
				);
			}
		// One not told yet is tried again at the next tick, whatever else happens.
		this.looked = { version: left ? -1 : version, at: now };
	}

	/** False when there is news the waiter could not take yet. */
	private async tell(waiter: string, its: Map<string, Date>): Promise<boolean> {
		const caller = this.callers.of(waiter);
		const ids = [...its.keys()];
		const facts = await this.facts.byIds(caller, ids);
		const known = new Set(facts.map((f) => f.row.id));
		const gone = ids.filter((id) => !known.has(id));
		const changed = facts.filter(
			(f) =>
				// Only threads that had not ended are waited for, so an ended one always changed.
				hasEnded(f) ||
				(!isPlainWork(f) &&
					!!f.since &&
					f.since.getTime() >= (its.get(f.row.id) as Date).getTime()),
		);
		const news = changed.length + gone.length;
		if (!news) return true;
		const lines = [
			...(await this.facts.lines(caller, changed)),
			...gone.map(
				(id) => `${shortId(id)} can no longer be read by this thread`,
			),
		];
		// A thread that can go on is told of and still waited for: its end is what the wait is for.
		const over = [...changed.filter(hasEnded).map((f) => f.row.id), ...gone];
		const goesOn = changed.filter((f) => !hasEnded(f));
		const still = ids.length - over.length;
		const got = await this.io.deliver(
			waiter,
			fromSystem(
				[
					`[PrismaLens] ${news === 1 ? "A thread you wait for changed" : `${news} threads you wait for changed`}:`,
					...lines.map((l) => `- ${l}`),
					`${still ? `You still wait for ${count(still, "thread")}; the next change comes as a message too.` : "You wait for no thread any more."} Read one with pl_thread_read.`,
				].join("\n"),
			),
			{ reopen: true },
		);
		if (got.state !== "delivered") {
			if (got.state !== "later" || !got.refused) return false;
			const tries = (this.refused.get(waiter) ?? 0) + 1;
			this.refused.set(waiter, tries);
			if (tries < REOPEN_TRIES) return false;
		}
		this.refused.delete(waiter);
		await this.prisma.$transaction([
			this.prisma.threadWait.deleteMany({
				where: { waiterId: waiter, targetId: { in: over } },
			}),
			// What was told is older than the wait from here on, so it isn't told again.
			...goesOn.map((f) =>
				this.prisma.threadWait.updateMany({
					where: { waiterId: waiter, targetId: f.row.id },
					data: { createdAt: new Date((f.since as Date).getTime() + 1) },
				}),
			),
		]);
		if (got.state === "delivered")
			await this.tree?.told(waiter, [...changed.map((f) => f.row.id), ...gone]);
		return true;
	}

	// ---------- an app ----------

	private async hold(
		caller: ThreadCaller,
		input: WaitInput,
		signal: AbortSignal,
	): Promise<ToolOutcome> {
		const before = input.cursor
			? this.told.get(caller.id, input.cursor)
			: undefined;
		if (input.cursor && !before)
			return fail(
				"not_found",
				"That cursor is no longer kept.",
				"Call again without `cursor`; you may hear something twice.",
			);
		const names = input.threads?.length
			? input.threads
			: (before?.ids ?? undefined);
		const seen = new Map(before?.seen);
		const until = clock.now() + HOLD_MS;
		const stop = new AbortController();
		const ended = AbortSignal.any([signal, stop.signal]);
		// Listening starts before the first read, so nothing falls between the two.
		const changes = changesOf(ended);
		try {
			for (;;) {
				const off = await caller.check("read", null);
				if (off) return off;
				const got = await this.targets(caller, names);
				if (isFailure(got)) return got;
				const facts = await this.facts.byIds(caller, got.ids);
				for (const f of facts) {
					const refused = await caller.check("read", targetOf(f.row), f.row.id);
					if (refused) return refused;
				}
				const news = facts.filter(
					(f) => !isPlainWork(f) && seen.get(f.row.id) !== printOf(f),
				);
				const over = facts.every(hasEnded);
				const left = until - clock.now();
				if (news.length || over || left <= 0) {
					for (const f of news) seen.set(f.row.id, printOf(f));
					return this.answer(caller, facts, news, got.notes, {
						ids: names?.length ? got.ids : null,
						seen,
					});
				}
				await changes.next(Math.min(left, READ_AGAIN_MS));
				if (signal.aborted)
					return fail(
						"timeout",
						"The wait was ended.",
						"The threads go on; call again if you still want to know.",
					);
			}
		} finally {
			stop.abort();
		}
	}

	private async answer(
		caller: ThreadCaller,
		facts: ThreadFact[],
		news: ThreadFact[],
		notes: string[],
		told: Told,
	): Promise<ToolOutcome> {
		const over = facts.every(hasEnded);
		const working = facts.filter(isPlainWork).length;
		const cursor = this.told.put(caller.id, told);
		return said(
			[
				news.length
					? `${count(news.length, "thread")} changed:`
					: over
						? "Nothing new: they have all ended."
						: "Nothing new yet.",
				...(await this.facts.lines(caller, news)).map((l) => `- ${l}`),
				...(over
					? ["None of them does more by itself."]
					: [
							...(working ? [`${working} still working.`] : []),
							`Call again with \`cursor\` "${cursor}" to hear what comes next.`,
						]),
				...notes,
			].join("\n"),
		);
	}
}

/** The next change to any list, or `ms` later. */
function changesOf(signal: AbortSignal) {
	let heard = false;
	let wake: (() => void) | undefined;
	const tell = () => {
		heard = true;
		wake?.();
	};
	void (async () => {
		// An agent's output alone changes no status.
		for await (const change of liveChanges.subscribe(signal))
			if (!("topics" in change) || change.topics.length) tell();
	})();
	signal.addEventListener("abort", tell, { once: true });
	return {
		async next(ms: number): Promise<void> {
			if (!heard && !signal.aborted)
				await new Promise<void>((resolve) => {
					const timer = clock.setTimeout(resolve, ms);
					wake = () => {
						clock.clearTimeout(timer);
						resolve();
					};
				});
			wake = undefined;
			heard = false;
		},
	};
}
