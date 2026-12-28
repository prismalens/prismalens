// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** 200 messages waiting over 20 threads and 50 in one more, with "runs at once" as it comes. */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { DispatchService } from "../../src/threads/dispatch/dispatch.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 150_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const run = randomUUID().slice(0, 8);
const key = (thread: number, n: number) => `load-${run}-${thread}-${String(n).padStart(3, "0")}-end`;
/** Each wanted key, in the order the agent was prompted with it. */
function received(): string[] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw.split("\n").flatMap((l) => l.match(new RegExp(`load-${run}-\\d+-\\d{3}-end`, "g")) ?? []);
}
const mib = () => process.memoryUsage().rss / 2 ** 20;

describe("under load at the default number of runs at once", () => {
	it("Given 250 waiting messages over 21 threads, Then every one ends in a known state, each thread's order holds and Stop stays prompt", async () => {
		const memory = { start: mib(), peak: 0, end: 0 };
		const sample = setInterval(() => {
			memory.peak = Math.max(memory.peak, mib());
		}, 100);
		const hold = `hold-${run}`;
		// The last thread has the long line.
		const sizes = [...Array<number>(20).fill(10), 50];
		const threads = await Promise.all(
			sizes.map(async (_, i) => {
				const { threadId } = await pl.api<{ threadId: string }>("/threads", {
					method: "POST",
					body: { subject: { kind: "none" }, text: `fake-session:queue-held ${hold}-${i}`, harness: "opencode" },
				});
				return threadId;
			}),
		);
		const db = await pl.prisma();
		await eventually(
			() => db.thread.count({ where: { status: "running" } }),
			(n) => n === sizes.length,
			"every thread to run at once",
			60_000,
		);
		const { DispatchService: Dispatch } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<DispatchService>(Dispatch) as DispatchService;
		for (const [i, size] of sizes.entries())
			for (let n = 0; n < size; n++)
				await dispatch.sendMessage(threads[i] as string, { text: key(i, n), origin: { kind: "person" } }, "queue");
		expect(await db.queueItem.count({ where: { state: "waiting" } })).toBe(250);

		// Every thread but the first works through its line; the first is stopped while they do.
		releaseRun("load-", pl.fakeState);
		for (let i = 1; i < sizes.length; i++) releaseRun(`${hold}-${i}`, pl.fakeState);
		const from = performance.now();
		const stopped = await pl.fetchAs("POST", `${threadPath(threads[0] as string)}/cancel`, {});
		const stopMs = performance.now() - from;
		expect((await fetch(`${pl.url}/health`)).status).toBe(200);

		await eventually(
			async () => {
				const open = await db.queueItem.findMany({
					where: { state: { in: ["waiting", "handed_over"] }, threadId: { not: threads[0] } },
				});
				return {
					open: open.length,
					first: open.slice(0, 3).map((i) => `${i.state} ${i.text.slice(0, 60)}`),
					statuses: (await db.thread.groupBy({ by: ["status"], _count: true })).map((s) => `${s.status} ${s._count}`),
					keys: received().length,
					released: readdirSync(join(pl.fakeState, "release")),
				};
			},
			(at) => at.open === 0,
			"every other line to empty",
			90_000,
		);
		clearInterval(sample);
		memory.end = mib();

		const items = await db.queueItem.findMany({ where: { threadId: { in: threads } } });
		const ended = items.filter((i) => i.threadId !== threads[0]);
		expect(ended.map((i) => i.state)).toEqual(Array(240).fill("delivered"));
		expect(items.filter((i) => i.threadId === threads[0]).map((i) => i.state)).toEqual(Array(10).fill("waiting"));
		const got = received();
		expect(sizes.map((_, i) => got.filter((k) => k.startsWith(`load-${run}-${i}-`)))).toEqual(
			sizes.map((size, i) => (i === 0 ? [] : Array.from({ length: size }, (_, n) => key(i, n)))),
		);
		expect(stopped.status).toBe(200);
		expect((await db.thread.findUniqueOrThrow({ where: { id: threads[0] as string } })).status).toBe("cancelled");
		expect((await db.thread.findUniqueOrThrow({ where: { id: threads[20] as string } })).status).toBe("completed");
		expect((await fetch(`${pl.url}/health`)).status).toBe(200);
		expect(stopMs).toBeLessThan(5_000);

		const oldest = Math.max(...ended.map((i) => (i.endedAt?.getTime() ?? Number.NaN) - i.createdAt.getTime()));
		console.info(
			`load-at-default: oldest wait ${oldest} ms, Stop ${stopMs.toFixed(0)} ms, ` +
				`rss start ${memory.start.toFixed(0)}, peak ${memory.peak.toFixed(0)}, end ${memory.end.toFixed(0)} MiB`,
		);
	});
});
