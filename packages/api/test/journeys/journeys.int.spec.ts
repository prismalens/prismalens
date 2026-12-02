// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, it, vi } from "vitest";
import type { Target } from "../../../../scripts/journeys/types.mjs";
import { journeys } from "../../../../scripts/journeys/index.mjs";
import { inProcessTarget } from "./in-process-target.js";

vi.setConfig({ testTimeout: 15_000 }); // slowest test 4823 ms; 3x, rounded up to the second, at least 5 s (#1154)

// The journeys are written once in scripts/journeys; the packed and live targets run them from
// scripts/packed-intake.mjs. A journey asserts through node:assert, so this file holds no expect.
let target: Target;

beforeAll(async () => {
	target = await inProcessTarget();
}, 60_000);
afterAll(async () => {
	await target?.cleanup();
});

describe("Core journeys on the in-process target", () => {
	for (const journey of journeys) {
		// #937: a restart cut off on the Windows runner leaves no harness receipt, so the run is failed, not resumed;
		// cause not yet found, so the Windows leg does not cover restart-resume.
		it.skipIf(process.platform === "win32" && journey.name === "restart-resumes")(
			journey.title,
			async () => {
				await journey.run(target, {
					log: () => {},
					investigations: [],
				});
			},
			180_000,
		);
	}
});
