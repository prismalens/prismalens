// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Which repositories a project's folder holds, on real git, and where their worktrees go. */
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { below, destinationFor, gitFolder, scanFolder } from "./project-folders.js";

vi.setConfig({ testTimeout: 13_000 }); // slowest test 4106 ms; 3x, rounded up to the second, at least 5 s (#1154)

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.email=t@t.local", "-c", "user.name=T", "-c", "protocol.file.allow=always", ...args],
		{ cwd, encoding: "utf8" },
	).trim();

let tmp: string;
const folder = (...parts: string[]) => {
	const dir = join(tmp, ...parts);
	mkdirSync(dir, { recursive: true });
	return dir;
};
function repo(...parts: string[]): string {
	const dir = folder(...parts);
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "v1");
	git(dir, "add", "a.txt");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

const paths = (scan: { found: { path: string }[] }) =>
	scan.found.map((f) => f.path).sort();

beforeAll(() => {
	tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-folders-")));
});
afterAll(() => {
	rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

describe("scanFolder", () => {
	it("finds clones one and two folders down, not three, and stops at a repository root", async () => {
		const root = folder("depth");
		const one = repo("depth", "one");
		const two = repo("depth", "group", "two");
		repo("depth", "g1", "g2", "three");
		repo("depth", "one", "nested");
		const scan = await scanFolder(root);
		expect(paths(scan)).toEqual([two, one]);
		expect([scan.root, scan.complete]).toEqual(["here", true]);
	});

	it("skips node_modules, a linked worktree, a submodule and a link, and finds an empty repository", async () => {
		const root = folder("skips");
		const empty = folder("skips", "empty");
		git(empty, "init", "-q");
		repo("skips", "node_modules", "dep");

		const outside = repo("outside", "main");
		git(outside, "worktree", "add", "-q", "--detach", join(root, "linked"));

		const lib = repo("outside", "lib");
		const host = repo("outside", "host");
		git(host, "submodule", "add", "-q", lib, "sub");
		// A submodule's checkout is a `.git` file into the host's `modules`, here inside the scanned folder.
		const sub = folder("skips", "submodule");
		writeFileSync(join(sub, ".git"), `gitdir: ${join(host, ".git", "modules", "sub")}\n`);
		expect(readFileSync(join(sub, ".git"), "utf8")).toMatch(/modules[\\/]sub/);

		symlinkSync(lib, join(root, "link"), process.platform === "win32" ? "junction" : "dir");

		expect(await gitFolder(join(root, "linked"))).toMatchObject({ kind: "worktree" });
		expect(await gitFolder(sub)).toEqual({ kind: "submodule" });
		const scan = await scanFolder(root);
		expect(paths(scan)).toEqual([empty]);
		expect(scan.complete).toBe(true);
	});

	it.each(["timeout", "denied"] as const)(
		"answers incomplete when a folder reads as %s",
		async (error) => {
			const root = folder(`partial-${error}`);
			const scan = await scanFolder(root, {
				browse: async (path) => ({ ok: false, path, error }),
			});
			expect(scan).toEqual({ root: "here", found: [], complete: false });
		},
	);

	it("finds a repository whose separate git directory sits under a folder named modules", async () => {
		const root = folder("separate");
		const store = folder("data", "modules");
		const api = folder("separate", "api");
		git(api, "init", "-q", `--separate-git-dir=${join(store, "api.git")}`);
		expect(await gitFolder(api)).toEqual({ kind: "repository", gitDir: realpathSync.native(join(store, "api.git")) });
		expect(paths(await scanFolder(root))).toEqual([api]);
	});

	// chmod does not stop a read on Windows, so there is no denied folder to set up there.
	it.skipIf(process.platform === "win32")(
		"answers incomplete when a repository two folders down cannot be searched",
		async () => {
			const root = folder("unsearchable");
			const locked = repo("unsearchable", "group", "repo");
			chmodSync(locked, 0o600);
			try {
				const scan = await scanFolder(root);
				expect(scan).toEqual({ root: "here", found: [], complete: false });
			} finally {
				chmodSync(locked, 0o755);
			}
		},
	);

	it("says a folder that is not there is gone", async () => {
		expect(await scanFolder(join(tmp, "nowhere"))).toEqual({ root: "gone", found: [], complete: true });
	});
});

describe("destinationFor", () => {
	it.each([
		["its place in the project", "a/api", "/x/a/api", [], "a/api"],
		["its name outside the project", null, "/x/api", [], "api"],
		["no leading dot", ".claude", "/x/.claude", [], "claude"],
		["no leading dot in any folder", ".claude/api", "/x/.claude/api", [], "claude/api"],
		["not equal to a taken one in another case", null, "/x/api", ["API"], "api-2"],
		["numbered past every taken one", null, "/x/api", ["api", "Api-2"], "api-3"],
		["not holding a taken one", null, "/x/a", ["A/api"], "a-2"],
		["not inside a taken one", "a/api", "/x/a/api", ["A"], "api"],
		["no trailing dot left by the length cut", null, `/x/${"a".repeat(79)}.b`, [], "a".repeat(79)],
	] as const)("%s", (_, rel, path, taken, expected) => {
		expect(destinationFor(rel, path, taken)).toBe(expected);
	});

	it("reads a path below its root with forward slashes, the root as empty and outside as null", () => {
		const root = join(tmp, "r");
		expect([below(root, join(root, "a", "b")), below(root, root), below(root, tmp)]).toEqual(["a/b", "", null]);
	});
});
