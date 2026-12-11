// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homePaths } from "@prismalens/config";
import { expect, it } from "vitest";
import { removeInstanceDir, removeInstanceDirs } from "./agent-instance.service.js";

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

it("removes id-shaped directories and preserves other entries and data", () => {
	const root = homePaths().agentInstance("");
	const first = join(root, `c${"b".repeat(20)}`);
	const second = join(root, `c${"d".repeat(31)}`);
	const other = join(root, "other");
	const file = join(root, `c${"e".repeat(24)}`);
	const sentinel = join(root, "..", "..", "sentinel");
	mkdirSync(first, { recursive: true });
	mkdirSync(second, { recursive: true });
	mkdirSync(other, { recursive: true });
	writeFileSync(file, "file");
	writeFileSync(sentinel, "data");
	removeInstanceDirs();
	expect(existsSync(first)).toBe(false);
	expect(existsSync(second)).toBe(false);
	expect(existsSync(other)).toBe(true);
	expect(readFileSync(file, "utf8")).toBe("file");
	expect(readFileSync(sentinel, "utf8")).toBe("data");
});

it("does not throw when the instances folder is missing", () => {
	const root = homePaths().agentInstance("");
	rmSync(root, { recursive: true, force: true });
	expect(() => removeInstanceDirs()).not.toThrow();
	expect(existsSync(root)).toBe(false);
});
