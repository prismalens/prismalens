// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	appTimers,
	readStoredSetting,
	writeSettingInTransaction,
} from "./support/helpers-schedules.js";
import { type AppClock, installAppClock } from "./support/app-clock.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 10_000 }); // both tests finish in well under 1 s once booted; 10 s names a hang (#1154)

const MINUTE = 60_000;

const pl = new ScenarioApp();
let fake: AppClock;
let appClock: Awaited<ReturnType<typeof appTimers>>;

beforeAll(async () => {
	await pl.boot();
	appClock = await appTimers();
	fake = installAppClock();
}, 60_000);

afterAll(async () => {
	fake?.restore();
	await pl.dispose();
});

describe("The app clock helper fakes the app's timers and nothing else (#1334)", () => {
	it("Given a timer armed through the API's clock door, When the helper ticks 5 minutes, Then it fires and the pending count goes 1 to 0", async () => {
		let fired = 0;
		appClock.setTimeout(() => {
			fired += 1;
		}, 5 * MINUTE);
		expect(fake.pending()).toBe(1);
		expect(fired).toBe(0);

		await fake.tick(5 * MINUTE);

		expect(fired).toBe(1);
		expect(fake.pending()).toBe(0);
	});

	it("Given a Prisma transaction waiting on a 10-minute jump of the app clock, When the jump happens mid-transaction, Then it commits and the row is readable", async () => {
		const key = `app-clock-${randomUUID()}`;
		let armed!: () => void;
		const isArmed = new Promise<void>((r) => {
			armed = r;
		});

		const written = writeSettingInTransaction(pl, key, JSON.stringify("kept"), async () => {
			const jump = new Promise<void>((resolve) => appClock.setTimeout(resolve, 10 * MINUTE));
			armed();
			await jump;
		});
		await isArmed;
		await fake.tick(10 * MINUTE);

		const row = await written;
		expect(row.key).toBe(key);
		const read = await readStoredSetting(pl, key);
		expect(read?.value).toBe(JSON.stringify("kept"));
	});
});
