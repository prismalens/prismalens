// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPackagedApi } from "./up.js";

interface Gate {
	resolve: () => void;
	reject: (error: Error) => void;
}
const gates = globalThis as typeof globalThis & { __bootGate?: Gate };

// A stand-in for the API entry: its `startup` settles only when the test says so,
// like a bootstrap still flushing its lock refusal before `process.exit(1)`.
function fakeApiEntry(): string {
	const dir = mkdtempSync(join(tmpdir(), "pl-boot-"));
	const main = join(dir, "main.mjs");
	writeFileSync(
		main,
		"export const startup = new Promise((resolve, reject) => { globalThis.__bootGate = { resolve, reject }; });\n",
	);
	dirs.push(dir);
	return main;
}
const dirs: string[] = [];
// The entry loads asynchronously; under CI load 50 ms is not enough for its gate to exist (UPBOOTFLAKE).
const gate = () =>
	vi.waitFor(
		() => {
			if (!gates.__bootGate) throw new Error("API entry not loaded");
			return gates.__bootGate;
		},
		{ timeout: 4000 },
	);
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete gates.__bootGate;
});

describe("bootPackagedApi, the step before `pl up` probes readiness", () => {
	it("settles only once the API's startup has, so a refused boot never reaches the ready line", async () => {
		let settled = false;
		const boot = bootPackagedApi(fakeApiEntry()).then(() => {
			settled = true;
		});
		const g = await gate();
		expect(settled).toBe(false);

		g.resolve();
		await boot;
		expect(settled).toBe(true);
	});

	it("rejects with the API's startup error", async () => {
		const boot = bootPackagedApi(fakeApiEntry());
		(await gate()).reject(new Error("bootstrap failed"));
		await expect(boot).rejects.toThrow("bootstrap failed");
	});
});
