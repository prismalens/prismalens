// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homePaths } from "@prismalens/config";
import { expect, it } from "vitest";
import { removeInstanceDir } from "./agent-instance.service.js";

it("removes a valid instance folder", () => {
	const id = `c${"a".repeat(24)}`;
	const folder = homePaths().agentInstance(id);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "sentinel"), "instance");
	expect(removeInstanceDir(id)).toBe(true);
	expect(existsSync(folder)).toBe(false);
});

it.each(["..", "../..", `c${"a".repeat(24)}/../../x`, resolve("outside"), ""])("rejects invalid instance id %j without deleting data", (id) => {
	const sentinel = join(homePaths().agentInstance(""), "..", "sentinel");
	mkdirSync(join(sentinel, ".."), { recursive: true });
	writeFileSync(sentinel, "data");
	expect(removeInstanceDir(id)).toBe(false);
	expect(existsSync(sentinel)).toBe(true);
});
