// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, type Thread, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 46_000 }); // slowest test 15167 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };

describe("Walk: a waiting message survives a restart and a Stop (#820)", () => {
	it("Given a thread that waits on an ask, with a message in its queue, When PrismaLens restarts and the person presses Stop, Then the message still waits, and Send now sends it", async () => {
		const id = await pl.startChat("BooksListSlow fake-session:ask");
		await eventually(
			() => pl.api<Thread & { awaitingApprovalAt?: string | null }>(threadPath(id)),
			(t) => Boolean(t.awaitingApprovalAt),
			"the ask",
			30_000,
		);
		const text = "Also check the pool size.";
		const { state, messageId } = await pl.api<{ state: string; messageId: string }>(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text, mode: "queue" },
		});
		expect(state).toBe("queued");
		const line = () => pl.api<Line>(`${threadPath(id)}/line`);
		const waiting = async () => (await line()).messages.map((m) => [m.messageId, m.text]);
		const said = async () =>
			(
				await pl.api<{ events: { kind: string; messageId?: string; delivered?: boolean }[] }>(`${threadPath(id)}/events`)
			).events.flatMap((e) => (e.kind === "operator_message" && e.messageId === messageId ? [e.delivered] : []));

		await pl.stop();
		await pl.boot();
		expect(await waiting()).toEqual([[messageId, text]]);

		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		await eventually(line, (l) => l.paused?.cause === "stop", "the Stop to hold the queue", 30_000);
		expect(await waiting()).toEqual([[messageId, text]]);
		expect(await said()).toEqual([]);

		await pl.api(`${threadPath(id)}/messages/${messageId}/now`, { method: "POST" });
		await eventually(said, (d) => d.length > 0, "the message to go", 30_000);
		expect(await said()).toEqual([true]);
		expect(await waiting()).toEqual([]);
	}, 60_000);

	it("Given a stopped thread whose last run failed, When PrismaLens closes right after Send now is stored, Then the next start sends that message and the rest stay held", async () => {
		const id = await pl.startChat("BooksListClosed fake-session:ask");
		await eventually(
			() => pl.api<Thread & { awaitingApprovalAt?: string | null }>(threadPath(id)),
			(t) => Boolean(t.awaitingApprovalAt),
			"the ask",
			30_000,
		);
		const queue = async (text: string) =>
			(await pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } }))
				.messageId;
		const other = await queue("Then the index.");
		const sent = await queue("Also check the pool size.");
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		await pl.stopRecorded(id);

		const db = await pl.prisma();
		await db.thread.update({ where: { id }, data: { status: "failed", endReason: "interrupted" } });
		await db.queueItem.update({
			where: { id: sent },
			data: { how: "interrupt", nowOrder: 1, nowBy: JSON.stringify({ kind: "person" }), passesHold: true },
		});
		await pl.stop();
		await pl.boot();

		const said = async () =>
			(
				await pl.api<{ events: { kind: string; messageId?: string }[] }>(`${threadPath(id)}/events`)
			).events.flatMap((e) => (e.kind === "operator_message" && e.messageId ? [e.messageId] : []));
		await eventually(said, (ids) => ids.includes(sent), "the message to go", 20_000);
		const line = await pl.api<Line>(`${threadPath(id)}/line`);
		expect(line.paused?.cause).toBe("stop");
		expect(line.messages.map((m) => m.messageId)).toEqual([other]);
		expect(await said()).not.toContain(other);
	}, 60_000);
});
