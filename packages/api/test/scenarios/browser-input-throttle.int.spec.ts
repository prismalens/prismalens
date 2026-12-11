// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

it("accepts 70 consecutive browser input requests from the paired owner", async () => {
	const { BrowserHostService } = await import("../../src/modules/browser/browser-host.service.js");
	const browser = pl.resolve<InstanceType<typeof BrowserHostService>>(BrowserHostService);
	if (!browser) throw new Error("browser host service is unavailable");
	vi.spyOn(browser, "input").mockResolvedValue(undefined);

	const statuses: number[] = [];
	for (let i = 0; i < 70; i++) {
		const response = await pl.fetchAs("POST", "/threads/thread-1/browser/tab-1/input", {
			input: { kind: "key", key: "a" },
		});
		statuses.push(response.status);
		await response.text();
	}
	expect(statuses).toEqual(Array(70).fill(200));
});
