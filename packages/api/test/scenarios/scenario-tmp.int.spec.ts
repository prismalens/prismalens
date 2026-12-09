// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

const pl = new ScenarioApp();
afterAll(() => pl.dispose());

describe("a scenario's temp folder (#1372)", () => {
	it("is its own workspace's, so another test process's sweep of the system one never reaches its check folders", () => {
		expect([tmpdir(), existsSync(tmpdir())]).toEqual([join(pl.workspace, "tmp"), true]);
	});
});
