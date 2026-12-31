// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homePaths } from "../../host/config/index.js";
import { expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { AgentInstanceService, removeInstanceDir, removeInstanceDirs } from "./agent-instance.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";

vi.mock("../../store/prisma/prisma.service.js", () => ({ PrismaService: class {} }));

it("removes the home and rejects when reset deletes the instance during resolve", async () => {
	const id = `c${"f".repeat(24)}`;
	const folder = homePaths().agentInstance(id);
	const row = { id, harness: "codex", label: "Isolated", createdAt: new Date("2026-01-01T00:00:00Z") };
	let release!: (value: typeof row) => void;
	const firstRead = new Promise<typeof row>((resolve) => { release = resolve; });
	const findUnique = vi.fn().mockReturnValueOnce(firstRead).mockResolvedValue(null);
	const prisma = { agentInstance: { findUnique } } as unknown as PrismaService;
	const resolving = new AgentInstanceService(prisma).resolve({ harness: "codex", instance: id });
	mkdirSync(folder, { recursive: true });
	rmSync(folder, { recursive: true, force: true });
	release(row);
	await expect(resolving).rejects.toEqual(new HarnessSettingsError(`Agent instance ${id} does not exist. Choose another agent in Settings → Agents.`));
	expect(existsSync(folder)).toBe(false);
});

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
