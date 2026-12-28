// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CanonicalEvent } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 33_000 }); // slowest test 10684 ms on CI Linux; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

describe("Stopping PrismaLens closes its database last", () => {
	it("Given a run held mid-turn, When PrismaLens stops, Then the run's last event is written before the database closes and nothing opens it again", async () => {
		const runId = await pl.startChat("held fake-session:live-resume", "auto");
		await eventually(
			() =>
				pl.api<{ events: CanonicalEvent[] }>(
					`${threadPath(runId)}/events?limit=200`,
				),
			(page) =>
				page.events.some(
					(e) =>
						e.kind === "tool_result" && e.result.toolCallId === "toolu_live",
				),
			"the run to reach its held step",
			20_000,
		);

		await pl.stop();
		// A write after the close reopens SQLite and recreates its WAL; watch past the run's settle.
		const wal = join(pl.workspace, "data", "data", "prismalens.db-wal");
		const seen: boolean[] = [];
		for (let i = 0; i < 10; i++) {
			seen.push(existsSync(wal));
			await new Promise((r) => setTimeout(r, 100));
		}
		expect(seen).toEqual(Array(10).fill(false));

		// Read from the file after the sampling, so this read cannot be what the sampling saw.
		const file = new DatabaseSync(join(pl.workspace, "data", "data", "prismalens.db"), {
			readOnly: true,
		});
		try {
			const last = file
				.prepare(
					"select event from thread_events where threadId = ? order by seq desc limit 1",
				)
				.get(runId);
			// The turn's tools summary, which only its shutdown writes; a quit is never recorded as a stop.
			expect(JSON.parse(String(last?.event))).toMatchObject({
				kind: "harness_tools",
				turn: "first",
			});
		} finally {
			file.close();
		}
	});

	it("Given work that outlives the stop, When it asks for the database, Then it is refused and SQLite stays closed", async () => {
		await pl.boot();
		const { setting } = await pl.prisma();
		await pl.stop();

		await expect(setting.count()).rejects.toThrow("PrismaLens has stopped, so its database is closed");

		expect(existsSync(join(pl.workspace, "data", "data", "prismalens.db-wal"))).toBe(false);
	});
});
