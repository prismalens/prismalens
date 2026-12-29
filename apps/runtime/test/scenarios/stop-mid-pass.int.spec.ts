// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type HeldLoops, holdLoops } from "./support/held-loops.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // three boots and stops of the whole app, each watched for a second

const pl = new ScenarioApp();
let loops: HeldLoops;

beforeAll(async () => {
	loops = await holdLoops();
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
	loops.restore();
});

describe("Stopping PrismaLens while every background loop is in a pass", () => {
	it("Given the same home started three times, When each stop comes mid-pass, Then no query follows the database's close and the next start reads a clean stop", async () => {
		const { observeSqliteCalls, SqliteWorkerAdapter } = await import("../../src/store/sqlite-worker-adapter.js");
		const { RuntimeLifecycleService } = await import("../../src/bootstrap/lifecycle/runtime-lifecycle.service.js");
		const connect = vi.spyOn(SqliteWorkerAdapter.prototype, "connect");
		const seen: { late: string[]; reopened: number }[] = [];
		const cleanly: (boolean | undefined)[] = [];

		for (let round = 0; round < 3; round++) {
			if (round > 0) await pl.boot();
			cleanly.push(pl.resolve<InstanceType<typeof RuntimeLifecycleService>>(RuntimeLifecycleService)?.lastRestart()?.previous?.stoppedCleanly);
			const prisma = await pl.prisma();
			const close = prisma.onApplicationShutdown.bind(prisma);
			const late: string[] = [];
			let closed = false;
			let releasedAt = Number.POSITIVE_INFINITY;
			/** The tables read by what was asked while the database was held. */
			const held = new Set<string | undefined>();
			vi.spyOn(prisma, "onApplicationShutdown").mockImplementation(async () => {
				await close();
				closed = true;
			});
			const unobserve = observeSqliteCalls((kind, waited, _ahead, { sql }) => {
				if (closed) late.push(sql ?? kind);
				else if (sql && performance.now() - waited < releasedAt) held.add(/FROM `main`\.`(\w+)`/.exec(sql)?.[1]);
			});
			let release!: () => void;
			const released = new Promise<void>((r) => {
				release = r;
			});
			// An open transaction holds every other query, so each pass is stuck at its first one.
			await new Promise<void>((begun) => {
				void prisma.$transaction(async () => {
					begun();
					await released;
				});
			});

			loops.fire();
			const opened = connect.mock.calls.length;
			let stopped = false;
			const stopping = pl.stop().then(() => {
				stopped = true;
			});
			await sleep(200);
			expect(stopped).toBe(false);
			releasedAt = performance.now();
			release();
			await stopping;
			// Drafts, token refresh, cron, push, the heartbeat and the thread passes were all under way.
			expect([...held]).toEqual(
				expect.arrayContaining(["attachments", "connections", "cron_jobs", "push_outbox", "settings", "threads"]),
			);
			// A pass that outlived the stop asks for the closed database within this time.
			await sleep(1_000);
			unobserve();
			seen.push({ late, reopened: connect.mock.calls.length - opened });
		}

		expect(seen).toEqual(Array(3).fill({ late: [], reopened: 0 }));
		expect(cleanly).toEqual([undefined, true, true]);
	});
});
