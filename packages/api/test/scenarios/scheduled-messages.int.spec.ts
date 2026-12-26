// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The messages a cron job or a schedule sent that still exist. */
import type { CanonicalEvent, ScheduleMessagePage } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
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
		expect(await messages(id, job.id)).toEqual({ messages: [listed(id, message, "Looked.")], nextCursor: null });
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
		expect(await messages(id, job.id)).toEqual({ messages: [unsent(id, hour(1))], nextCursor: null });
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
		expect(await messages(id, gone.id)).toEqual({ messages: [], nextCursor: null });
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

		expect(await messages(id, job.id)).toEqual({ messages: [], nextCursor: null });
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

		const bad = await kit.send("GET", `/threads/${id}/cron/${job.id}/messages?cursor=nonsense`);
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ message: "Not a page cursor." });
	});
});

describe("A schedule's messages", () => {
	it("lists the threads it started that still exist, newest first, under their current titles, a page at a time", async () => {
		const schedule = await pl.api<{ id: string }>("/schedules", {
			method: "POST",
			body: { name: "History", repositoryId: null, runbook: null, brief: "Check service", recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" }, harness: "claude-code", model: null, effort: null, accessLevel: null, whenAsks: "decide", missedPolicy: "run_once", catchUpMinutes: 60 },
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
		await prisma.investigation.update({ where: { id: first }, data: { title: "Renamed since" } });
		await prisma.investigation.update({ where: { id: last }, data: { title: "Newest run" } });
		await prisma.investigation.update({ where: { id: deleting }, data: { deleteAt: new Date(Date.now() + 60_000) } });
		await prisma.investigation.delete({ where: { id: deleted } });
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

		expect(await kit.call("GET", path)).toEqual({ messages: [newest, oldest], nextCursor: null });
		const one = await kit.call<ScheduleMessagePage>("GET", `${path}?limit=1`);
		expect(one).toEqual({ messages: [newest], nextCursor: newest.at });
		expect(await kit.call("GET", `${path}?limit=1&cursor=${encodeURIComponent(newest.at)}`)).toEqual({ messages: [oldest], nextCursor: null });

		const bad = await kit.send("GET", `${path}?cursor=nonsense`);
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ message: "Not a page cursor." });
	});

	it("answers 404 for an unknown schedule", async () => {
		const res = await kit.send("GET", "/schedules/00000000-0000-4000-8000-000000000000/messages");

		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ message: "No such schedule." });
	});
});
