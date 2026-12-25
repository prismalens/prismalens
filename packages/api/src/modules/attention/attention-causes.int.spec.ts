// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { AttentionEvents, AttentionKind, Delivery } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 15_000 });

const pl = new ScenarioApp();
const MIN = 60_000;
const SECRET_COMMAND = "kubectl rollout restart deploy/checkout-4d7f";

/** One thread whose rows (one record event each) carry the given attention events, oldest first. */
async function seed(kinds: AttentionKind[]) {
	const client = await pl.prisma();
	const threadId = randomUUID();
	const ids: string[] = [];
	// One transaction: the live scanner must never observe a partially seeded thread.
	await client.$transaction(async (prisma) => {
		await prisma.investigation.create({
			data: { id: threadId, kind: "chat", status: "completed", lastTurnOutcome: "answered", title: `t-${threadId.slice(0, 6)}` },
		});
		await prisma.threadAttention.create({ data: { investigationId: threadId, lastStatus: kinds.includes("needs_you") ? "approval" : "done" } });
		for (const [seq, kind] of kinds.entries()) {
			const at = new Date(Date.now() - (kinds.length - seq) * MIN);
			await prisma.investigationEvent.create({
				data: {
					investigationId: threadId,
					seq,
					branchId: "main",
					createdAt: at,
					event: JSON.stringify({ kind: "agent_step", text: `step ${seq}`, toolCalls: [], runId: threadId, branchId: "main", path: [], seq, ts: at.toISOString() }),
				},
			});
			const row = await prisma.investigationEvent.findFirstOrThrow({ where: { investigationId: threadId, seq }, select: { ordinal: true } });
			const thread = await prisma.investigation.findUniqueOrThrow({ where: { id: threadId }, select: { eventGeneration: true } });
			if (kind === "needs_you") {
				const askId = randomUUID();
				const ask = { askId, threadId, kind: "permission", requiresHost: true, source: { kind: "tool", tool: "pl_thread_start", requestId: "r" }, title: `Run ${SECRET_COMMAND}`, openedAt: at.toISOString() };
				await prisma.toolAsk.create({ data: { askId, threadId, ask: JSON.stringify(ask), status: "open", openedAt: at } });
			}
			const made = await prisma.attentionEvent.create({
				data: {
					investigationId: threadId,
					kind,
					status: "completed",
					detail: kind === "needs_you" ? `Run ${SECRET_COMMAND}` : kind === "blocked" ? "key_rejected" : `answer ${seq}`,
					ordinal: row.ordinal,
					generation: thread.eventGeneration,
					notify: true,
					createdAt: at,
				},
			});
			ids.push(made.id);
		}
	}, { timeout: 10_000 });
	return { threadId, ids };
}

async function unreadIds(threadId: string): Promise<string[]> {
	const page = await pl.api<{ events: Array<{ id: string; threadId: string }> }>("/attention/events?filter=unread&limit=200");
	return page.events.filter((e) => e.threadId === threadId).map((e) => e.id).sort();
}

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

describe("attention: reading a turn keeps open causes (#1101 category 3)", () => {
	it("a thread read to its first turn consumes only that answer, and each cause then leaves by its own id", async () => {
		const early = new Date(Date.now() - 3 * 60 * MIN);
		vi.useFakeTimers({ toFake: ["Date"], now: early });
		try {
			await pl.api("/attention/presence", { method: "POST", body: { threadId: null, visible: true } });
		} finally {
			vi.useRealTimers();
		}
		const { threadId, ids } = await seed(["needs_you", "blocked", "finished", "finished"]);
		const [needsYou, blocked, firstAnswer, secondAnswer] = ids as [string, string, string, string];
		const all = [needsYou, blocked, firstAnswer, secondAnswer].sort();
		expect(await unreadIds(threadId)).toEqual(all);

		// Row 2 holds the first answer's ordinal; the open causes sit at earlier ordinals.
		expect(await pl.api(`/threads/${threadId}/read`, { method: "POST", body: { key: "main:2" } })).toEqual({ advanced: true });
		expect(await unreadIds(threadId)).toEqual([needsYou, blocked, secondAnswer].sort());

		expect(await pl.api("/attention/read", { method: "POST", body: { ids: [blocked] } })).toEqual({ marked: 1 });
		const stillOpen = [needsYou, secondAnswer].sort();
		expect(await unreadIds(threadId)).toEqual(stillOpen);

		expect(await pl.api("/attention/read", { method: "POST", body: { ids: [secondAnswer] } })).toEqual({ marked: 1 });
		expect(await unreadIds(threadId)).toEqual([needsYou]);
		expect(await pl.api("/attention/read", { method: "POST", body: { ids: [needsYou] } })).toEqual({ marked: 1 });
		expect(await unreadIds(threadId)).toEqual([]);
	}, 30_000);
});

type Poll = { notice: Delivery | null; active: string[]; body: string };

async function poll(id: string, over: Record<string, unknown> = {}): Promise<Poll> {
	return pl.api<Poll>("/attention/delivery", {
		method: "POST",
		body: { id, shell: false, focused: false, viewing: null, native: true, ...over },
	});
}

async function leave(...ids: string[]) {
	for (const id of ids) await poll(id, { leave: true });
}

async function addFinished(threadId: string, id: string, createdAt: Date, ordinal = 0) {
	const client = await pl.prisma();
	await client.attentionEvent.create({
		data: { id, investigationId: threadId, kind: "finished", status: "completed", detail: "answer", ordinal, generation: 0, notify: true, createdAt },
	});
}

describe("attention delivery over HTTP", () => {
	it("a full same-time baseline neither re-delivers the hidden tail nor drops a genuine arrival", async () => {
		const clientId = `tab-${randomUUID()}`;
		const { threadId } = await seed([]);
		const client = await pl.prisma();
		const at = new Date(Date.now() - 5 * MIN);
		const ids = Array.from({ length: 202 }, () => randomUUID()).sort();
		const [late, oldHidden, ...visible] = ids as [string, string, ...string[]];
		expect(visible).toHaveLength(200);
		try {
			await client.attentionEvent.createMany({
				data: [oldHidden, ...visible].map((id) => ({
					id, investigationId: threadId, kind: "finished", status: "completed", detail: "answer", ordinal: 0, generation: 0, notify: true, createdAt: at,
				})),
			});
			const base = await poll(clientId, { reset: true });
			expect(base.notice).toBeNull();
			expect(base.active).toHaveLength(200);

			await addFinished(threadId, late, at);
			expect((await poll(clientId)).notice).toBeNull();
			expect((await poll(clientId)).notice).toBeNull();

			const top = visible[visible.length - 1] as string;
			expect(await pl.api("/attention/read", { method: "POST", body: { ids: [top] } })).toEqual({ marked: 1 });
			expect((await poll(clientId)).notice).toBeNull();

			const next = visible[visible.length - 2] as string;
			expect(await pl.api("/attention/read", { method: "POST", body: { ids: [next] } })).toEqual({ marked: 1 });
			const arrived = await poll(clientId);
			expect(arrived.notice?.eventId).toBe(late);
			expect(arrived.notice?.kind).toBe("finished");
			expect((await poll(clientId)).notice).toBeNull();
		} finally {
			await leave(clientId);
			await client.investigation.delete({ where: { id: threadId } });
		}
	}, 30_000);

	it("an event keeps the status it moved the thread to after the thread moves on", async () => {
		const { threadId, ids } = await seed(["finished"]);
		await (await pl.prisma()).attentionEvent.update({ where: { id: ids[0]! }, data: { status: "stopped" } });
		const page = await pl.api<AttentionEvents>("/attention/events?filter=unread&limit=200");
		const event = page.events.find((e) => e.threadId === threadId);
		expect(event?.status).toBe("stopped");
		expect(event?.thread.status).toBe("done");
	});

	it("a closed ask leaves unread through the scan, keeping only the answer", async () => {
		const { threadId, ids } = await seed(["needs_you", "finished"]);
		const client = await pl.prisma();
		try {
			expect(await unreadIds(threadId)).toEqual([...ids].sort());
			const { AttentionService } = await import("./attention.service.js");
			const service = pl.resolve<InstanceType<typeof AttentionService>>(AttentionService)!;
			const scan = service.scan.bind(service);
			// A scan that spans the close sees approval, then done, and records a finish of its own.
			const held = vi.spyOn(service, "scan").mockResolvedValue(0);
			try {
				await scan();
				// Closed as already seen done, so the next scan records no finish either.
				await client.$transaction([
					client.toolAsk.updateMany({ where: { threadId }, data: { status: "expired", closedAt: new Date() } }),
					client.threadAttention.update({ where: { investigationId: threadId }, data: { lastStatus: "done" } }),
				]);
				await scan();
				expect(await unreadIds(threadId)).toEqual([ids[1] as string]);
			} finally {
				held.mockRestore();
			}
		} finally {
			await client.investigation.delete({ where: { id: threadId } });
		}
	}, 30_000);

	it("a denied background client stays quiet while a granted one gets the native notice", async () => {
		const denied = `denied-${randomUUID()}`;
		const granted = `granted-${randomUUID()}`;
		const { threadId } = await seed([]);
		const client = await pl.prisma();
		const id = randomUUID();
		try {
			expect((await poll(denied, { reset: true, native: false })).notice).toBeNull();
			expect((await poll(granted, { reset: true, native: true })).notice).toBeNull();
			await addFinished(threadId, id, new Date());
			expect((await poll(denied, { native: false })).notice).toBeNull();
			const got = await poll(granted, { native: true });
			expect(got.notice?.eventId).toBe(id);
			expect(got.notice?.channel).toBe("native");
		} finally {
			await leave(denied, granted);
			await client.investigation.delete({ where: { id: threadId } });
		}
	}, 30_000);
});
