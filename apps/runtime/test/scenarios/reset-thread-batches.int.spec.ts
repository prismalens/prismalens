// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	countThreadBatches,
	storeThreadBatch,
} from "./support/helpers-threads.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });
const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

it.each([
	["resetting the data", "/settings/danger/reset-data", "RESET"],
	["a factory reset", "/settings/danger/factory-reset", "FACTORY RESET"],
])("%s removes the record of an action on many threads", async (_what, path, confirmation) => {
	await storeThreadBatch("archive", '[{"threadId":"gone"},{"threadId":"gone-too"}]');

	await pl.api(path, { method: "POST", body: { confirmation } });

	expect(await countThreadBatches()).toBe(0);
});
