// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 33_000 }); // slowest test 10684 ms on CI Linux; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
let am: FakeAlertmanager;

beforeAll(async () => {
	am = await startFakeAlertmanager();
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await am.close();
	await pl.dispose();
});

describe("Stopping PrismaLens closes its database last", () => {
	it("Given a run held mid-turn, When PrismaLens stops, Then the run's end is written before the database closes and nothing opens it again", async () => {
		await pl.serviceWithRepo("held");
		const alert = am.fire({
			labels: {
				alertname: "held fake-session:live-resume",
				service: "held",
				severity: "critical",
			},
		});
		await am.post(pl.webhookUrl, pl.webhookToken, {
			only: [alert.fingerprint],
		});
		const [incident] = await eventually(
			() => pl.incidentFor(alert.fingerprint),
			(found) => found.length === 1,
			"the held incident",
			20_000,
		);
		const [run] = await eventually(
			() => pl.investigations(incident.id),
			(runs) => runs.length === 1,
			"the held run",
			20_000,
		);
		await eventually(
			() =>
				pl.api<{ events: CanonicalEvent[] }>(
					`/investigations/${run.id}/events?limit=200`,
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
		const wal = join(pl.workspace, "data", "prismalens.db-wal");
		const seen: boolean[] = [];
		for (let i = 0; i < 10; i++) {
			seen.push(existsSync(wal));
			await new Promise((r) => setTimeout(r, 100));
		}
		expect(seen).toEqual(Array(10).fill(false));
	});
});
