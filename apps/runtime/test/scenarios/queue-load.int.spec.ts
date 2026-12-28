// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** 500 messages waiting in one thread and 100 threads with work: all kept, in order, read in pages. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadFeed, ThreadLine } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { HarnessService } from "../../src/agents/harness/harness.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 600_000 });

const MESSAGES = 500;
const THREADS = 100;
const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
	// The held thread takes the one place, so what comes after it waits in line.
	await runAtOnce(1);
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

/** A person's own number of runs at once. */
async function runAtOnce(total: number) {
	const harness = await import("../../src/agents/harness/harness.service.js");
	await pl.resolve<HarnessService>(harness.HarnessService)!.updateSettings({ concurrency: { total } });
}

/** The wanted keys as the agent got them, in the order it was prompted. */
function received(keys: Set<string>): string[] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw.split("\n").flatMap((line) => line.match(/load-[tm]-\d{3}-end/g)?.filter((k) => keys.has(k)) ?? []);
}

const key = (kind: "t" | "m", n: number) => `load-${kind}-${String(n).padStart(3, "0")}-end`;

async function feedOnce() {
	const prisma = await pl.prisma();
	const spies = [
		vi.spyOn(prisma.thread, "findMany"),
		vi.spyOn(prisma.queueItem, "findMany"),
		vi.spyOn(prisma.queueItem, "groupBy"),
	];
	const feed = await pl.api<ThreadFeed>("/threads/feed?limit=40");
	const reads = spies.map((spy) => spy.mock.calls.length);
	for (const spy of spies) spy.mockRestore();
	return { rows: feed.units.flatMap((u) => u.threads), reads };
}

/** The fewest reads of five looks: a background pass that runs meanwhile only ever adds its own. */
async function feedReads() {
	const looks: Awaited<ReturnType<typeof feedOnce>>[] = [];
	for (let i = 0; i < 5; i++) looks.push(await feedOnce());
	return {
		rows: looks[0].rows,
		reads: looks[0].reads.map((_, k) => Math.min(...looks.map((l) => l.reads[k]))),
	};
}

/** Every page of a thread's line. */
async function line(id: string): Promise<string[][]> {
	const pages: string[][] = [];
	let after: string | undefined;
	do {
		const page = await pl.api<ThreadLine>(`${threadPath(id)}/line${after ? `?after=${after}` : ""}`);
		pages.push(page.messages.map((m) => m.text));
		after = page.after;
	} while (after);
	return pages;
}

describe("under load", () => {
	const hold = `load-hold-${randomUUID().slice(0, 8)}`;
	let held: string;
	const messageKeys = Array.from({ length: MESSAGES }, (_, i) => key("m", i + 1));
	const threadKeys = Array.from({ length: THREADS }, (_, i) => key("t", i + 1));

	it("keeps 500 waiting messages and reads them 100 at a time", async () => {
		({ threadId: held } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:queue-held ${hold}`, harness: "opencode" },
		}));
		await eventually(
			async () => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: held } }),
			(t) => t.status === "running",
			"the held thread to run",
			30_000,
		);
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;

		for (const k of messageKeys)
			await dispatch.sendMessage(held, { text: k, origin: { kind: "person" } }, "queue");

		const pages = await line(held);
		expect(pages.map((p) => p.length)).toEqual([100, 100, 100, 100, 100]);
		expect(pages.flat()).toEqual(messageKeys);
	});

	it("takes 100 more threads of work and lists them in the same number of reads", async () => {
		const before = await feedReads();
		const prisma = await pl.prisma();
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;

		for (const k of threadKeys) {
			const id = randomUUID();
			await prisma.thread.create({ data: { id, status: "pending", title: k } });
			await dispatch.addThreadJob({
				threadId: id,
				origin: { kind: "system" },
				startedBy: "schedule",
				chat: { text: k },
			});
		}
		const after = await feedReads();

		expect(after.rows.length).toBe(40);
		expect(after.reads).toEqual(before.reads);
		await runAtOnce(10);
		const wanted = new Set(threadKeys);
		await eventually(
			async () => prisma.job.count({ where: { status: "succeeded" } }),
			(n) => n === THREADS,
			"all 100 threads to finish",
			500_000,
		);
		expect(received(wanted).sort()).toEqual(threadKeys);
	});

	it("delivers the 500 in the order stored, and the thread's window stays a page", async () => {
		const wanted = new Set(messageKeys);

		releaseRun(hold, pl.fakeState);
		// The session holds each of its turns until a file names it; this one names them all.
		releaseRun("load-m-", pl.fakeState);

		await eventually(
			async () => received(wanted),
			(got) => got.length >= MESSAGES,
			"all 500 messages to reach the agent",
			500_000,
		);
		expect(received(wanted)).toEqual(messageKeys);
		expect(await line(held)).toEqual([[]]);
		const open = await pl.api<{ page: { items: unknown[]; hasBefore: boolean } }>(`${threadPath(held)}/window`);
		expect(open.page.hasBefore).toBe(true);
		expect(open.page.items.length).toBeLessThan(MESSAGES);
	});
});
