// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { AttentionKind, AwayView } from "@prismalens/contracts";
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
		await prisma.threadAttention.create({ data: { investigationId: threadId, lastStatus: "done" } });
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
				const ask = { askId, threadId, kind: "permission", title: `Run ${SECRET_COMMAND}`, openedAt: at.toISOString() };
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

async function awayIds(threadId: string): Promise<string[]> {
	await pl.api("/attention/presence", { method: "POST", body: { threadId: null, visible: true } });
	const away = await pl.api<AwayView>("/attention/away");
	return away.groups.flatMap((g) => g.threads).filter((t) => t.thread.id === threadId).flatMap((t) => t.events.map((e) => e.id)).sort();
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
		expect(await awayIds(threadId)).toEqual(stillOpen);

		expect(await pl.api("/attention/read", { method: "POST", body: { ids: [secondAnswer] } })).toEqual({ marked: 1 });
		expect(await unreadIds(threadId)).toEqual([needsYou]);
		expect(await pl.api("/attention/read", { method: "POST", body: { ids: [needsYou] } })).toEqual({ marked: 1 });
		expect(await unreadIds(threadId)).toEqual([]);
	}, 30_000);
});
