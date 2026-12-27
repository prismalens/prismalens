// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { expect, it, vi } from "vitest";

/** What each read of a settings file finds, in order: half a file, then the whole of it. */
const reads = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		readFileSync: (path: string, ...rest: []) => {
			if (!path.endsWith("settings.json") && !path.endsWith("config.toml")) return fs.readFileSync(path, ...rest);
			const next = reads.shift();
			if (next === "locked") throw Object.assign(new Error("locked"), { code: "EBUSY" });
			return next;
		},
	};
});
const { localDefault } = await import("./local-default.js");

it.each([
	["claude-code", "{ half", "{}", "~/.claude/settings.json"],
	["codex", "locked", 'model = "x"', "~/.codex/config.toml"],
] as const)("a %s file that fails its read is unread, even if a second read would work", (agent, first, second, file) => {
	reads.splice(0, reads.length, first, second);
	const home = join("/", "home", "me");
	const found = localDefault(agent, { HOME: home }, { claudeManagedDir: null }).permission;
	expect([found?.level, found?.unread, found?.file.replaceAll("\\", "/")]).toEqual([null, true, file]);
	expect(reads).toEqual([second]);
});
