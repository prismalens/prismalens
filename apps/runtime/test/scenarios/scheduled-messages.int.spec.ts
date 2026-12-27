// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The messages a cron job or a schedule sent that still exist. */
import type { CanonicalEvent, ScheduleMessagePage } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { holdAppLoops, hour, scheduledKit } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const kit = scheduledKit(pl);

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code", threadTitles: { enabled: false } } });
}, 90_000);

afterAll(async () => {
	await pl.dispose();
});

const messages = (id: string, jobId: string, query = "") =>
	kit.call<ScheduleMessagePage>("GET", `/threads/${id}/cron/${jobId}/messages?limit=50${query}`);

async function replying(): Promise<string> {
	const id = await pl.startChat("Watch the pool fake-session:cron-reply", "auto");
	await kit.ended(id);
	return id;
}

type Sent = Extract<CanonicalEvent, { kind: "operator_message" }>;

/** The stored message holding `text`, with its place in the record. */
async function sent(id: string, text: string): Promise<{ key: string; seq: number; at: string }> {
	const found = (await kit.events(id)).find(
		(e): e is Sent => e.kind === "operator_message" && e.delivered && e.text.includes(text),
	);
	if (!found) throw new Error(`no delivered message holds ${text}`);
	return { key: `${found.branchId}:${found.seq}`, seq: found.seq, at: found.ts };
}

const due = () => new Date(Date.now() - 1000);
const listed = (threadId: string, message: { key: string; at: string }, reply: string | null) => ({
	threadId,
	title: null,
	key: message.key,
	at: message.at,
	reply,
});
const unsent = (threadId: string, at: Date) => ({ threadId, title: null, key: null, at: at.toISOString(), reply: null });

describe("A cron job's messages", () => {
	it("a delivered message is keyed by its place in the record and dated when it was sent", async () => {
		const id = await replying();
		const job = await kit.job(id, "dated", { nextAt: hour(1) });
		const before = Date.now();

		await kit.beat(id, hour(1));

		const message = await sent(id, "prompt of dated");
		expect(await messages(id, job.id)).toEqual({ messages: [listed(id, message, "Looked.")], nextCursor: null, older: null });
		expect(Date.parse(message.at)).toBeGreaterThanOrEqual(before);
		expect(Date.parse(message.at)).toBeLessThanOrEqual(Date.now());
	});

	it("the reply is the first non-empty line of the main agent's last text, not its plan nor a sub-agent's text", async () => {
		const id = await replying();
		const job = await kit.job(id, "plan", { nextAt: due() });

		await kit.beat(id);

		const steps = (await kit.events(id)).flatMap((e) =>
			e.kind === "agent_step" && e.text.trim() ? [{ text: e.text.trim().split("\n")[0]?.trim(), sub: e.path.length > 0 }] : [],
		);
		// The record holds all three, the helper's last, so the reply below had to choose.
		expect(steps.slice(-3)).toEqual([
			{ text: "Let me look first.", sub: false },
			{ text: "The pool is fine.", sub: false },
			{ text: "Helper text, not the agent's.", sub: true },
		]);
		const message = await sent(id, "prompt of plan");
		expect((await messages(id, job.id)).messages).toEqual([listed(id, message, "The pool is fine.")]);
	});

	it("the reply is cut at 200 characters", async () => {
		const id = await replying();
		const job = await kit.job(id, "long", { nextAt: due() });

		await kit.beat(id);

		const message = await sent(id, "prompt of long");
		expect((await messages(id, job.id)).messages).toEqual([listed(id, message, "0123456789".repeat(20))]);
	});

	it("the reply is null when the agent wrote nothing, even after it answers a later message", async () => {
		const id = await replying();
		const job = await kit.job(id, "quiet", { nextAt: due() });
		await kit.beat(id);
		const message = await sent(id, "prompt of quiet");
		expect((await messages(id, job.id)).messages).toEqual([listed(id, message, null)]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "A person asks" } });
		await eventually(
			() => kit.events(id),
			(es) => es.some((e) => e.kind === "agent_step" && e.text.includes("Answer to the person.")),
			"the person's answer",
			30_000,
		);
		await kit.ended(id);

		expect((await messages(id, job.id)).messages).toEqual([listed(id, message, null)]);
	});

	it("a waiting fire is listed with no key and no reply, and a skipped one is not listed", async () => {
		const { id, askId } = await kit.held();
		const job = await kit.job(id, "hourly", { nextAt: hour(1) });

		await kit.tick(hour(1));
		await kit.tick(hour(2));

		expect((await kit.fires(id, job.id)).map((f) => f.outcome)).toEqual(["skipped_waiting", "waiting"]);
		expect(await messages(id, job.id)).toEqual({ messages: [unsent(id, hour(1))], nextCursor: null, older: null });
		await kit.approve(id, askId);
	});

	it("a held fire is listed with no key and no reply, and a cancelled one is not listed", async () => {
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
		const id = await pl.startChat("BooksSlow fake-session:limit-codex", "auto");
		await pl.stopRecorded(id);
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
		const at = due();
		const gone = await kit.job(id, "gone", { nextAt: at });
		const kept = await kit.job(id, "kept", { nextAt: at, recurring: false });

		await kit.beat(id);
		expect((await kit.fires(id, kept.id)).map((f) => f.outcome)).toEqual(["held"]);
		expect((await messages(id, kept.id)).messages).toEqual([unsent(id, at)]);

		expect((await kit.send("DELETE", `/threads/${id}/cron/${gone.id}`)).status).toBe(200);
		expect((await kit.fires(id, gone.id)).map((f) => f.outcome)).toEqual(["cancelled"]);
		expect(await messages(id, gone.id)).toEqual({ messages: [], nextCursor: null, older: null });
	});

	it("a missed range is not listed beside the delivered message that followed it", async () => {
		const id = await replying();
		const job = await kit.job(id, "late", { nextAt: hour(-3) });

		await kit.beat(id, new Date(hour(0).getTime() + 5 * 60_000));

		expect((await kit.fires(id, job.id)).map((f) => f.outcome)).toEqual(["delivered", "missed"]);
		const message = await sent(id, "prompt of late");
		expect((await messages(id, job.id)).messages).toEqual([listed(id, message, "Looked.")]);
	});

	it("a queued message a person removed is not listed", async () => {
		const { id, askId } = await kit.held();
		const job = await kit.job(id, "removed", { nextAt: hour(1) });
		await kit.tick(hour(1));
		await (await pl.sessions()).process(hour(1));
		// The run takes the message at once and records it after: the pass can end first.
		const waiting = async () =>
			(await kit.events(id)).flatMap((e) => (e.kind === "message_queued" && e.messageId ? [e.messageId] : []));
		const queued = await eventually(waiting, (ids) => ids.length > 0, "the waiting message", 30_000);
		expect(queued.length).toBe(1);
		expect((await messages(id, job.id)).messages).toEqual([unsent(id, hour(1))]);

		expect((await kit.send("DELETE", `${threadPath(id)}/messages/${queued[0]}`, {})).status).toBe(200);
		const atOnce = await messages(id, job.id);
		await kit.approve(id, askId);
		await kit.beat(id, hour(1));

		expect((await messages(id, job.id)).messages).toEqual([]);
		expect(atOnce.messages).toEqual([]);
		expect((await messages(id, job.id, "&tz=UTC")).older).toEqual({ total: 0, days: [] });
	});

	it("a message a rewind took out of the thread is not listed", async () => {
		const id = await replying();
		const job = await kit.job(id, "rewound", { nextAt: due() });
		await kit.beat(id);
		expect((await messages(id, job.id)).messages.length).toBe(1);
		const first = await sent(id, "Watch the pool");

		const preview = await kit.call<{ messageOrdinal: number; revision: number; block: string | null }>(
			"GET",
			`${threadPath(id)}/rewind?seq=${first.seq}`,
		);
		expect(preview.block).toBeNull();
		const result = await kit.call<{ state: string }>("POST", `${threadPath(id)}/rewind`, {
			seq: first.seq,
			text: "Watch the pool again",
			expect: { messageOrdinal: preview.messageOrdinal, revision: preview.revision, repos: {} },
		});
		expect(result.state).toBe("done");
		await kit.ended(id);

		expect(await messages(id, job.id)).toEqual({ messages: [], nextCursor: null, older: null });
	});

	it("a message sent with another job's is listed for each with the same key and reply", async () => {
		const id = await replying();
		const a = await kit.job(id, "shrink", { nextAt: new Date(Date.now() - 2000) });
		const b = await kit.job(id, "rates", { nextAt: due() });

		await kit.beat(id);

		expect([(await kit.fires(id, a.id))[0]?.outcome, (await kit.fires(id, b.id))[0]?.outcome]).toEqual(["merged", "merged"]);
		const message = await sent(id, "prompt of shrink");
		expect((await messages(id, a.id)).messages).toEqual([listed(id, message, "Looked.")]);
		expect((await messages(id, b.id)).messages).toEqual([listed(id, message, "Looked.")]);
	});

	it("lists a message on the day it shows, not the day it came due", async () => {
		const id = await replying();
		const job = await kit.job(id, "moved-day", { nextAt: due() });
		await kit.beat(id);
		const past = new Date("2020-01-01T12:00:00Z");
		await (await pl.prisma()).cronFire.updateMany({ where: { jobId: job.id }, data: { dueAt: past, lastDueAt: past } });
		const message = await sent(id, "prompt of moved-day");

		const shown = await messages(id, job.id, `&tz=UTC&day=${message.at.slice(0, 10)}`);
		const came = await messages(id, job.id, "&tz=UTC&day=2020-01-01");

		expect(shown.messages).toEqual([listed(id, message, "Looked.")]);
		expect(came.messages).toEqual([]);
	});

	it("pages newest first with no gap or repeat, and refuses a cursor that is no date", async () => {
		const id = await replying();
		const job = await kit.job(id, "paged", { nextAt: hour(1) });
		for (const n of [1, 2, 3]) await kit.beat(id, hour(n));
		const keys = (await kit.events(id))
			.filter((e): e is Sent => e.kind === "operator_message" && e.text.includes("prompt of paged"))
			.map((e) => `${e.branchId}:${e.seq}`)
			.reverse();
		expect(keys.length).toBe(3);

		for (const [limit, sizes] of [[1, [1, 1, 1]], [2, [2, 1]], [3, [3]]] as const) {
			const pages: ScheduleMessagePage[] = [];
			let cursor: string | null = null;
			do {
				const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
				const page: ScheduleMessagePage = await kit.call<ScheduleMessagePage>("GET", `/threads/${id}/cron/${job.id}/messages?limit=${limit}${query}`);
				pages.push(page);
				cursor = page.nextCursor;
			} while (cursor && pages.length < 5);
			expect(pages.map((p) => p.messages.length)).toEqual(sizes);
			expect(pages.flatMap((p) => p.messages.map((m) => m.key))).toEqual(keys);
		}

		const sentOn = (await kit.events(id))
			.filter((e): e is Sent => e.kind === "operator_message" && e.text.includes("prompt of paged"))
			.map((e) => e.ts.slice(0, 10))
			.reverse()
			.slice(1);
		const newest = await kit.call<ScheduleMessagePage>("GET", `/threads/${id}/cron/${job.id}/messages?limit=1&tz=UTC`);
		expect(newest.older).toEqual({
			total: 2,
			days: [...new Set(sentOn)].map((day) => ({ day, count: sentOn.filter((d) => d === day).length })),
		});

		const bad = await kit.send("GET", `/threads/${id}/cron/${job.id}/messages?cursor=nonsense`);
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ message: "Not a page cursor." });
	});
});

describe("A schedule's messages", () => {
	it("lists the threads it started that still exist, newest first, under their current titles, a page at a time", async () => {
		const schedule = await pl.api<{ id: string }>("/schedules", {
			method: "POST",
			body: { name: "History", repositoryId: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" }, harness: "claude-code", model: null, effort: null, accessLevel: null, missedPolicy: "run_once", catchUpMinutes: 60 },
		});
		const runs: string[] = [];
		for (let i = 0; i < 4; i++) {
			const tick = await pl.api<{ run?: { id: string } | null }>(`/schedules/${schedule.id}/run`, { method: "POST" });
			if (!tick.run) throw new Error(`no run: ${JSON.stringify(tick)}`);
			await kit.ended(tick.run.id);
			runs.push(tick.run.id);
		}
		const [first, deleting, deleted, last] = runs as [string, string, string, string];
		const prisma = await pl.prisma();
		await prisma.thread.update({ where: { id: first }, data: { title: "Renamed since" } });
		await prisma.thread.update({ where: { id: last }, data: { title: "Newest run" } });
		await prisma.thread.update({ where: { id: deleting }, data: { deleteAt: new Date(Date.now() + 60_000) } });
		await prisma.thread.delete({ where: { id: deleted } });
		const entry = async (id: string, title: string) => ({
			threadId: id,
			title,
			key: null,
			at: (await kit.row(id)).createdAt.toISOString(),
			reply: null,
		});
		const newest = await entry(last, "Newest run");
		const oldest = await entry(first, "Renamed since");
		const path = `/schedules/${schedule.id}/messages`;

		expect(await kit.call("GET", path)).toEqual({ messages: [newest, oldest], nextCursor: null, older: null });
		const one = await kit.call<ScheduleMessagePage>("GET", `${path}?limit=1`);
		const next = `${newest.at}|${last}`;
		expect(one).toEqual({ messages: [newest], nextCursor: next, older: null });
		expect(await kit.call("GET", `${path}?limit=1&cursor=${encodeURIComponent(next)}`)).toEqual({ messages: [oldest], nextCursor: null, older: null });

		const bad = await kit.send("GET", `${path}?cursor=nonsense`);
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ message: "Not a page cursor." });
	});

	/** A schedule with a finished thread at each instant, named `t0`, `t1`, ... in the order given. */
	async function history(...instants: string[]) {
		const { id } = await pl.api<{ id: string }>("/schedules", {
			method: "POST",
			body: { name: "Days", repositoryId: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" }, harness: "claude-code", model: null, effort: null, accessLevel: null, missedPolicy: "run_once", catchUpMinutes: 60 },
		});
		const prisma = await pl.prisma();
		const threads: string[] = [];
		for (const [i, at] of instants.entries()) {
			const row = await prisma.thread.create({
				data: { id: `${id}-${i}`, scheduleId: id, status: "completed", title: `t${i}`, harness: "claude-code", createdAt: new Date(at) },
			});
			threads.push(row.id);
		}
		const path = `/schedules/${id}/messages`;
		const read = (query: string) => kit.call<ScheduleMessagePage>("GET", `${path}?${query}`);
		return { path, threads, read };
	}
	const titles = (page: ScheduleMessagePage) => page.messages.map((m) => m.title);

	it("keeps both of two threads made at the same time across a page edge", async () => {
		const at = "2026-01-10T12:00:00.000Z";
		const { read } = await history(at, at);

		const one = await read("limit=1");
		const two = await read(`limit=1&cursor=${encodeURIComponent(one.nextCursor ?? "")}`);

		expect([titles(one), titles(two), two.nextCursor]).toEqual([["t1"], ["t0"], null]);
	});

	it("counts what the newest page leaves out by day in the zone asked for, and lists a day split by that page", async () => {
		const { threads, read } = await history(
			"2026-01-10T12:00:00Z", // 11 Jan in Auckland
			"2026-01-10T10:00:00Z", // 10 Jan
			"2026-01-10T08:00:00Z", // 10 Jan
			"2026-01-09T10:00:00Z", // 9 Jan
			"2026-01-10T09:00:00Z", // being deleted
			"2026-01-10T07:00:00Z", // deleted
		);
		const prisma = await pl.prisma();
		await prisma.thread.update({ where: { id: threads[4] }, data: { deleteAt: new Date(Date.now() + 60_000) } });
		await prisma.thread.delete({ where: { id: threads[5] } });
		const zone = "tz=Pacific%2FAuckland";

		const newest = await read(`limit=2&${zone}`);
		expect(titles(newest)).toEqual(["t0", "t1"]);
		expect(newest.older).toEqual({ total: 2, days: [{ day: "2026-01-10", count: 1 }, { day: "2026-01-09", count: 1 }] });

		const day = await read(`${zone}&day=2026-01-10`);
		expect([titles(day), day.nextCursor, day.older]).toEqual([["t1", "t2"], null, null]);

		const rest = await read(`${zone}&day=2026-01-10&cursor=${encodeURIComponent(newest.nextCursor ?? "")}`);
		expect([titles(rest), rest.nextCursor, rest.older]).toEqual([["t2"], null, null]);

		const first = await read(`${zone}&day=2026-01-10&limit=1`);
		expect([titles(first), first.nextCursor]).toEqual([["t1"], `2026-01-10T10:00:00.000Z|${threads[1]}`]);
	});

	it("cuts the days around a daylight-saving change at the zone's own midnight", async () => {
		// New York moves to summer time on 8 Mar 2026: its midnight after is 04:00 UTC, not 05:00.
		const { read } = await history("2026-03-09T04:30:00Z", "2026-03-09T03:30:00Z", "2026-03-08T05:30:00Z", "2026-03-08T04:30:00Z");
		const zone = "tz=America%2FNew_York";

		const newest = await read(`limit=1&${zone}`);
		const day = await read(`${zone}&day=2026-03-08`);

		expect(titles(newest)).toEqual(["t0"]);
		expect(newest.older).toEqual({ total: 3, days: [{ day: "2026-03-08", count: 2 }, { day: "2026-03-07", count: 1 }] });
		expect(titles(day)).toEqual(["t1", "t2"]);
	});

	it.each([
		["a day with no time zone", "day=2026-01-10"],
		["a time zone there is not", "tz=Mars%2FBase"],
		["a day that is no date", "tz=UTC&day=2026-02-30"],
	])("answers 400 to %s, on both message routes", async (_what, query) => {
		const { path } = await history();
		const id = await kit.finished();
		const job = await kit.job(id, "asked");

		for (const route of [path, `/threads/${id}/cron/${job.id}/messages`]) {
			const res = await kit.send("GET", `${route}?${query}`);
			expect([res.status, ((await res.json()) as { message: string }).message]).toEqual([400, "Input validation failed"]);
		}
	});

	it("answers 404 for an unknown schedule", async () => {
		const res = await kit.send("GET", "/schedules/00000000-0000-4000-8000-000000000000/messages");

		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ message: "No such schedule." });
	});
});
