// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Real git: what a branch would add to its base, read for the card that opens a pull request. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { branchFacts } from "./branch-facts.js";

vi.setConfig({ testTimeout: 15_000 });

let root: string;
let dir: string;
const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: dir, encoding: "utf8" }).trim();
const commit = (files: Record<string, string | Buffer>) => {
	for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
	git("add", "-A");
	git("commit", "-q", "-m", "work");
	return git("rev-parse", "HEAD");
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-branch-facts-"));
	dir = join(root, "work");
	mkdirSync(dir);
	git("init", "-q", "-b", "main");
	git("config", "core.autocrlf", "false");
	const base = commit({ "a.txt": "one\ntwo\n", "old name.txt": "same\n" });
	git("update-ref", "refs/remotes/origin/main", base);
	git("switch", "-q", "-c", "feat");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("branchFacts", () => {
	it("counts the branch's own commits and lines from where it left the base, not what the base gained since", async () => {
		commit({ "a.txt": "one\n2\nthree\n" });
		git("mv", "old name.txt", "new name.txt");
		const head = commit({ "logo.bin": Buffer.from([0, 1, 2, 0]) });
		git("switch", "-q", "main");
		git("update-ref", "refs/remotes/origin/main", commit({ "later.txt": "x\n" }));
		expect(await branchFacts(dir, head, "main")).toEqual({
			commits: 2,
			changes: {
				total: 4,
				additions: 3,
				deletions: 2,
				files: [
					{ path: "a.txt", additions: 2, deletions: 1 },
					{ path: "logo.bin" },
					{ path: "new name.txt", additions: 1, deletions: 0 },
					{ path: "old name.txt", additions: 0, deletions: 1 },
				],
			},
		});
	});

	it("counts to the commit it is given, not to a newer one", async () => {
		const asked = commit({ "a.txt": "one\n" });
		commit({ "b.txt": "b\n" });
		expect(await branchFacts(dir, asked, "main")).toMatchObject({ commits: 1, changes: { total: 1 } });
	});

	it("a branch with nothing of its own is a known zero", async () => {
		expect(await branchFacts(dir, git("rev-parse", "HEAD"), "main")).toEqual({
			commits: 0,
			changes: { total: 0, additions: 0, deletions: 0, files: [] },
		});
	});

	it.each(["never-fetched", "main..feat"])("says nothing for a base this checkout has no copy of: %s", async (base) => {
		expect(await branchFacts(dir, commit({ "a.txt": "one\n" }), base)).toEqual({});
	});
});
