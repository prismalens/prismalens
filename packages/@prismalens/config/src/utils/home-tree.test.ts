// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { backupsNewestFirst, homeTree } from "./home-tree.js";

it("lists only backup files in timestamp order and handles a missing directory", () => {
	const root = mkdtempSync(join(tmpdir(), "pl-backups-"));
	try {
		expect(backupsNewestFirst(join(root, "missing"))).toEqual([]);
		writeFileSync(join(root, "prismalens.20260301_z-20260401_y.1000.db"), "");
		writeFileSync(join(root, "prismalens.20260101_a-20260201_b.2000.db"), "");
		writeFileSync(join(root, "prismalens.invalid.3000.db"), "");
		mkdirSync(join(root, "prismalens.a-b.4000.db"));
		expect(backupsNewestFirst(root)).toEqual([
			{ name: "prismalens.20260101_a-20260201_b.2000.db", at: 2000 },
			{ name: "prismalens.20260301_z-20260401_y.1000.db", at: 1000 },
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


it("opens a fresh home and returns the data, state, cache and workspace paths", () => {
	const home = mkdtempSync(join(tmpdir(), "pl-home-tree-"));
	vi.stubEnv("PRISMALENS_HOME", home);
	try {
		expect(homeTree.database()).toBe(join(home, "data", "prismalens.db"));
		expect(existsSync(join(home, "home.json"))).toBe(true);
		expect(statSync(join(home, "data")).isDirectory()).toBe(true);
		expect(homeTree.tmp(false)).toBe(join(home, "tmp"));
		expect(existsSync(join(home, "tmp"))).toBe(false);
		expect(homeTree.tmp()).toBe(join(home, "tmp"));
		expect(statSync(join(home, "tmp")).isDirectory()).toBe(true);
		expect(homeTree.dataRuns("r1")).toBe(join(home, "data", "runs", "r1"));
		expect(homeTree.stateRuns("r1")).toBe(join(home, "state", "runs", "r1"));
		const marker = JSON.parse(readFileSync(join(home, "home.json"), "utf8")) as { instanceId: string };
		expect(homeTree.browserWeb()).toBe(join(home, "data", "browser", "web", marker.instanceId));
		expect(homeTree.attachments()).toBe(join(home, "data", "attachments"));
		expect(homeTree.snapshots()).toBe(join(home, "data", "snapshots"));
		expect(homeTree.imageCache()).toBe(join(home, "cache", "images"));
		expect(homeTree.repos()).toBe(join(home, "repos"));
		expect(homeTree.worktrees()).toBe(join(home, "worktrees"));
	} finally {
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	}
});
