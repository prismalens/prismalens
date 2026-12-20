// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Recording the panel's comparison never holds a run's start (#975 OBJ-014). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunWorkspace } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparisonsFor } from "./investigation-run.js";

vi.setConfig({ testTimeout: 6_000 }); // slowest test 1994 ms; 3x, rounded up to the second, at least 5 s (#1154)

const ID = ["-c", "user.email=t@t.local", "-c", "user.name=T"];
const git = (args: string[], cwd: string) =>
	execFileSync("git", [...ID, ...args], { cwd }).toString().trim();

let root: string;
let repos: RunWorkspace["repos"];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-compare-"));
	git(["init", "-q", "-b", "main", root], root);
	for (const n of ["a", "b"]) {
		writeFileSync(join(root, `${n}.txt`), n);
		git(["add", "--", `${n}.txt`], root);
		git(["commit", "-q", "-m", n], root);
	}
	repos = [
		{
			name: "repo",
			dir: "/gone",
			sourceKind: "folder",
			url: root,
			subPath: null,
			connectionId: null,
			head: git(["rev-parse", "HEAD"], root),
			branch: "main",
			services: ["checkout"],
		},
	];
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("comparisonsFor", () => {
	it("records the parent pair of an untagged head", async () => {
		const pairs = await comparisonsFor(repos, new AbortController().signal);
		expect(pairs).toHaveLength(1);
		expect(pairs[0]?.between).toBe(1);
	});

	it("moves on without a pair once its deadline passes", async () => {
		const pairs = await comparisonsFor(repos, new AbortController().signal, 0);
		expect(pairs).toEqual([]);
	});

	it("stops when the run is stopped", async () => {
		const stop = new AbortController();
		const pending = comparisonsFor(repos, stop.signal);
		stop.abort();
		await expect(pending).resolves.toEqual([]);
	});
});
