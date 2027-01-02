// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type HeldLoops, holdLoops } from "./support/held-loops.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { onDatabaseClose, previousStopWasClean, watchQueries } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 60_000 }); // three boots and stops of the whole app, each held and watched for a second

const pl = new ScenarioApp();
let loops: HeldLoops;
let queries: Awaited<ReturnType<typeof watchQueries>>;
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
	queries = await watchQueries(hold, (sql) => asked(sql));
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
		const seen: { closedUnderPasses: boolean; late: string[]; reopened: number }[] = [];
		const cleanly: (boolean | undefined)[] = [];

		for (let round = 0; round < 3; round++) {
			if (round > 0) await pl.boot();
			cleanly.push(await previousStopWasClean(pl));
			const late: string[] = [];
			let closed = false;
			let closing!: () => void;
			const closes = new Promise<true>((r) => {
				closing = () => r(true);
			});
			await onDatabaseClose(pl, () => {
				closed = true;
				closing();
			});
			asked = (sql) => {
				if (closed) late.push(sql);
			};

			// A draft, token refresh, push and thread pass each read one of these. Cron and the heartbeat
			// are left out: the stop awaits their reads for its own work, whether or not it waits for passes.
			hold.tables = new Set(["attachments", "connections", "push_outbox", "threads"]);
			loops.fire();
			await vi.waitUntil(() => hold.waiting.size === 4);
			const opened = queries.connections();
			const stopping = pl.stop();
			// The database is free meanwhile, so only the passes can keep the stop from closing it.
			const closedUnderPasses = await Promise.race([closes, sleep(HOLD_MS, false)]);
			letGo();
			await stopping;
			// A pass that outlived the stop asks for the closed database within this time.
			await sleep(1_000);
			asked = () => {};
			seen.push({ closedUnderPasses, late, reopened: queries.connections() - opened });
		}

		expect(seen).toEqual(Array(3).fill({ closedUnderPasses: false, late: [], reopened: 0 }));
		expect(cleanly).toEqual([undefined, true, true]);
	});
});
