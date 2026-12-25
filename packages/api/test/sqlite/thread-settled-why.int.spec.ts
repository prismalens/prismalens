// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_SETTLE_AFTER_DAYS,
	SETTLE_UNDO_MS,
	type SettleResponse,
	type ThreadStatusInfo,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 8_000 });

// Why a thread is settled, on real SQLite: quiet days need rows at past times no product path writes.
const pl = new ScenarioApp();
const DAY_MS = 86_400_000;

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

async function thread(title: string, endedAt = new Date()): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title,
			lastTurnOutcome: "answered",
			createdAt: endedAt,
			startedAt: endedAt,
			completedAt: endedAt,
			lastActivityAt: endedAt,
			lastVisitedAt: new Date(),
		},
	});
	return row.id;
}

const settle = (id: string, body: Record<string, unknown>) =>
	pl.api<SettleResponse>(`/threads/${id}/settle`, { method: "POST", body });

async function statusOf(id: string): Promise<ThreadStatusInfo | undefined> {
	const { statuses } = await pl.api<{
		statuses: Record<string, ThreadStatusInfo>;
	}>("/threads/statuses", { method: "POST", body: { ids: [id] } });
	return statuses[id];
}

/** The pass that ends what a settled thread holds, as at `now`. */
async function teardown(now: Date) {
	const { ThreadLifecycleService } = await import(
		"../../src/modules/threads/thread-lifecycle.service.js"
	);
	await pl
		.resolve<InstanceType<typeof ThreadLifecycleService>>(
			ThreadLifecycleService,
		)
		?.teardownDue(now);
}

describe("Why a thread is settled", () => {
	it("says a person settled it and when, and nothing once it is reopened", async () => {
		const id = await thread("By a person");
		expect((await statusOf(id))?.settled).toBeUndefined();
		const { undoUntil } = await settle(id, { settled: true });
		const info = await statusOf(id);
		const at = new Date(
			Date.parse(undoUntil as string) - SETTLE_UNDO_MS,
		).toISOString();
		expect(info?.settled).toEqual({
			by: "person",
			at,
			undoUntil,
			actionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
		});
		expect(info?.settledAt).toBe(at);
		await settle(id, { settled: false });
		expect((await statusOf(id))?.settled).toBeUndefined();
	});

	it("names what a settle will end while it can be undone, then what it ended", async () => {
		const prisma = await pl.prisma();
		const id = await thread("Holds a wake and a schedule");
		await prisma.threadWake.create({
			data: {
				investigationId: id,
				kind: "agent",
				at: new Date(Date.now() + DAY_MS),
				reason: "Look again",
				payload: "{}",
			},
		});
		await prisma.cronJob.create({
			data: {
				investigationId: id,
				name: "nightly",
				schedule: "0 0 * * *",
				prompt: "Check",
				nextAt: new Date(Date.now() + DAY_MS),
			},
		});
		const { undoUntil } = await settle(id, { settled: true });
		const ends = { wakes: 1, watches: 0, crons: 1 };
		expect((await statusOf(id))?.settled).toMatchObject({ ends, undoUntil });

		await teardown(new Date(Date.parse(undoUntil as string) + 1));
		const after = (await statusOf(id))?.settled;
		expect(after).toMatchObject({ by: "person", ends });
		expect(after).not.toHaveProperty("undoUntil");
	});

	it("says after how many quiet days, and the day they passed", async () => {
		const endedAt = new Date(
			Date.now() - (DEFAULT_SETTLE_AFTER_DAYS + 3) * DAY_MS,
		);
		const id = await thread("Quiet", endedAt);
		const at = new Date(
			endedAt.getTime() + DEFAULT_SETTLE_AFTER_DAYS * DAY_MS,
		).toISOString();
		const info = await statusOf(id);
		expect(info?.settled).toEqual({
			by: "quiet",
			days: DEFAULT_SETTLE_AFTER_DAYS,
			at,
			actionId: null,
		});
		expect(info?.settledAt).toBe(at);
	});

	it("names the thread whose agent settled it by its title now, and by its last known one once it is deleted", async () => {
		const prisma = await pl.prisma();
		const settler = await thread("Release notes draft");
		const id = await thread("By another thread", new Date(Date.now() - DAY_MS));
		await prisma.investigation.update({
			where: { id },
			data: {
				settledAt: new Date(),
				settledBy: JSON.stringify({
					by: "thread",
					id: settler,
					title: "Release notes",
				}),
			},
		});
		expect((await statusOf(id))?.settled).toMatchObject({
			by: "thread",
			thread: { id: settler, title: "Release notes draft", gone: false },
		});
		await prisma.investigation.delete({ where: { id: settler } });
		expect((await statusOf(id))?.settled).toMatchObject({
			by: "thread",
			thread: { id: settler, title: "Release notes", gone: true },
		});
	});

	it("gives no reason for a thread settled before reasons were kept", async () => {
		const id = await thread("Old settle", new Date(Date.now() - DAY_MS));
		const at = new Date();
		await (await pl.prisma()).investigation.update({
			where: { id },
			data: { settledAt: at },
		});
		expect((await statusOf(id))?.settled).toEqual({
			by: null,
			at: at.toISOString(),
			actionId: null,
		});
	});

	it("says nothing while a run is live, whatever was settled before", async () => {
		const id = await thread("Live again");
		await settle(id, { settled: true });
		await (await pl.prisma()).investigation.update({
			where: { id },
			data: { status: "running" },
		});
		expect((await statusOf(id))?.settled).toBeUndefined();
	});

	it("a reopen that names an older settle leaves the newer one standing", async () => {
		const id = await thread("Settled twice");
		await settle(id, { settled: true });
		const old = (await statusOf(id))?.settled?.actionId;
		await settle(id, { settled: false, onlyIf: old });
		await settle(id, { settled: true });
		const newer = (await statusOf(id))?.settled;
		expect(newer?.actionId).not.toBe(old);

		await expect(settle(id, { settled: false, onlyIf: old })).rejects.toThrow(
			/409/,
		);
		expect((await statusOf(id))?.settled).toEqual(newer);
	});
});
