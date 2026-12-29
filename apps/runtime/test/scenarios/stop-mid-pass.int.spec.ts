// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type HeldLoops, holdLoops } from "./support/held-loops.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // three boots and stops of the whole app, each held and watched for a second

const pl = new ScenarioApp();
let loops: HeldLoops;
/** A stop with nothing to wait for reaches the database in about 130 ms. */
const HOLD_MS = 1_000;
/** The tables whose next read waits, and the reads waiting, each inside a pass and not yet sent to the database. */
const hold = { tables: new Set<string>(), waiting: new Map<string, () => void>() };
/** Told of each query before it is sent, so one that the closed database would refuse counts too. */
let asked = (_sql: string) => {};
const letGo = () => {
	hold.tables.clear();
	for (const go of hold.waiting.values()) go();
	hold.waiting.clear();
};

beforeAll(async () => {
	loops = await holdLoops();
	const { SqliteWorkerAdapter } = await import("../../src/store/sqlite-worker-adapter.js");
	const connect = SqliteWorkerAdapter.prototype.connect;
	vi.spyOn(SqliteWorkerAdapter.prototype, "connect").mockImplementation(async function (
		this: InstanceType<typeof SqliteWorkerAdapter>,
	) {
		const adapter = await connect.call(this);
		const { queryRaw, executeRaw, executeScript, startTransaction } = adapter;
		adapter.queryRaw = async (query) => {
			const table = /FROM `main`\.`(\w+)`/.exec(query.sql)?.[1];
			if (table && hold.tables.delete(table)) await new Promise<void>((go) => hold.waiting.set(table, go));
			asked(query.sql);
			return queryRaw(query);
		};
		adapter.executeRaw = (query) => {
			asked(query.sql);
			return executeRaw(query);
		};
		adapter.executeScript = (script) => {
			asked(script);
			return executeScript(script);
		};
		adapter.startTransaction = async (level) => {
			asked("BEGIN");
			const tx = await startTransaction(level);
			const inside = { queryRaw: tx.queryRaw, executeRaw: tx.executeRaw };
			tx.queryRaw = (query) => {
				asked(query.sql);
				return inside.queryRaw(query);
			};
			tx.executeRaw = (query) => {
				asked(query.sql);
				return inside.executeRaw(query);
			};
			return tx;
		};
		return adapter;
	});
	await pl.boot();
}, 60_000);

afterAll(async () => {
	// A round that failed midway leaves its reads parked, and the stop would wait for them.
	letGo();
	await pl.dispose();
	loops.restore();
});

describe("Stopping PrismaLens while every background loop is in a pass", () => {
	it("Given the same home started three times, When each stop comes mid-pass, Then the database closes after the passes, no query is asked of it from then on and the next start reads a clean stop", async () => {
		const { SqliteWorkerAdapter } = await import("../../src/store/sqlite-worker-adapter.js");
		const { RuntimeLifecycleService } = await import("../../src/bootstrap/lifecycle/runtime-lifecycle.service.js");
		const connect = vi.mocked(SqliteWorkerAdapter.prototype.connect);
		const seen: { closedUnderPasses: boolean; late: string[]; reopened: number }[] = [];
		const cleanly: (boolean | undefined)[] = [];

		for (let round = 0; round < 3; round++) {
			if (round > 0) await pl.boot();
			cleanly.push(pl.resolve<InstanceType<typeof RuntimeLifecycleService>>(RuntimeLifecycleService)?.lastRestart()?.previous?.stoppedCleanly);
			const prisma = await pl.prisma();
			const close = prisma.onApplicationShutdown.bind(prisma);
			const late: string[] = [];
			let closed = false;
			let closing!: () => void;
			const closes = new Promise<true>((r) => {
				closing = () => r(true);
			});
			vi.spyOn(prisma, "onApplicationShutdown").mockImplementation(() => {
				closed = true;
				closing();
				return close();
			});
			asked = (sql) => {
				if (closed) late.push(sql);
			};

			// A draft, token refresh, push and thread pass each read one of these. Cron and the heartbeat
			// are left out: the stop awaits their reads for its own work, whether or not it waits for passes.
			hold.tables = new Set(["attachments", "connections", "push_outbox", "threads"]);
			loops.fire();
			await vi.waitUntil(() => hold.waiting.size === 4);
			const opened = connect.mock.calls.length;
			const stopping = pl.stop();
			// The database is free meanwhile, so only the passes can keep the stop from closing it.
			const closedUnderPasses = await Promise.race([closes, sleep(HOLD_MS, false)]);
			letGo();
			await stopping;
			// A pass that outlived the stop asks for the closed database within this time.
			await sleep(1_000);
			asked = () => {};
			seen.push({ closedUnderPasses, late, reopened: connect.mock.calls.length - opened });
		}

		expect(seen).toEqual(Array(3).fill({ closedUnderPasses: false, late: [], reopened: 0 }));
		expect(cleanly).toEqual([undefined, true, true]);
	});
});
