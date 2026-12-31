// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The clean preview counts exactly what a manual clean frees and changes nothing (#1491), on real git. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { openHome } from "../../host/config/index.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanStorage } from "./clean-storage.js";

vi.setConfig({ testTimeout: 60_000 });

const DAY = 86_400_000;
const GIT_ENV = {
	...process.env,
	GIT_TERMINAL_PROMPT: "0",
	GIT_AUTHOR_NAME: "T",
	GIT_AUTHOR_EMAIL: "t@t.local",
	GIT_COMMITTER_NAME: "T",
	GIT_COMMITTER_EMAIL: "t@t.local",
};
const git = (args: string[], cwd: string) =>
	execFileSync("git", args, { cwd, env: GIT_ENV }).toString().trim();

let root: string;
let home: string;
let osTemp: string;

beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-inspect-")));
	home = join(root, "home");
	osTemp = join(root, "os-temp");
	mkdirSync(home);
	mkdirSync(osTemp);
	// The clean reads the OS temp folder: only this test's own may be in reach.
	for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, osTemp);
	vi.stubEnv("PRISMALENS_HOME", home);
	openHome(home);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

function put(path: string, size: number, ageDays = 0): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, "x".repeat(size));
	age(ageDays, path);
	return path;
}

/** Sets mtimes; a folder's goes after the last write into it. */
function age(days: number, ...paths: string[]): void {
	const when = new Date(Date.now() - days * DAY);
	for (const path of paths) utimesSync(path, when, when);
}

/** Every file (with its hash) and folder under `dir`. */
function inventory(dir: string): Record<string, string> {
	const found: Record<string, string> = {};
	const walk = (at: string) => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (entry.isDirectory()) {
				found[relative(dir, path)] = "folder";
				walk(path);
			} else
				found[relative(dir, path)] = createHash("sha256")
					.update(readFileSync(path))
					.digest("hex");
		}
	};
	walk(dir);
	return found;
}

function fileBytes(path: string): number {
	const info = lstatSync(path);
	if (!info.isDirectory()) return info.size;
	return readdirSync(path).reduce(
		(sum, name) => sum + fileBytes(join(path, name)),
		0,
	);
}

it("inspect returns the bytes a manual clean then frees, over the default and a chosen worktree root, and changes no file or git registration", async () => {
	const remote = join(root, "remote.git");
	const repo = join(root, "repo");
	git(["init", "-q", "--bare", "-b", "main", remote], root);
	git(["init", "-q", "-b", "main", repo], root);
	writeFileSync(join(repo, "a.txt"), "v1");
	git(["add", "."], repo);
	git(["commit", "-q", "-m", "init"], repo);
	git(["remote", "add", "origin", remote], repo);
	git(["push", "-q", "origin", "main"], repo);
	const worktree = (parent: string, id: string) => {
		const dir = join(parent, `pl-${id}`);
		git(["worktree", "add", "-q", "--detach", dir, "HEAD"], repo);
		git(["worktree", "lock", "--reason", `prismalens run ${id}`, dir], repo);
		return dir;
	};
	const chosen = join(root, "chosen");
	const orphan = worktree(join(home, "worktrees"), "orphan");
	const elsewhere = worktree(chosen, "elsewhere");
	const dirty = worktree(join(home, "worktrees"), "dirty");
	const active = worktree(join(home, "worktrees"), "active");
	put(join(dirty, "new.txt"), 7);
	age(30, orphan, elsewhere, dirty, active);

	const state = (id: string) => join(home, "state", "runs", id);
	const backup = (ms: number) =>
		put(join(home, "data", "backups", `prismalens.a-b.${ms}.db`), 36 + ms);
	const oldDir = join(home, "tmp", "old-dir");
	const oldTemp = join(osTemp, "prismalens-old");
	const removed = [
		put(join(home, "cache", "images", "a.bin"), 11),
		put(join(home, "cache", "images", "a.json"), 13),
		put(join(home, "cache", "update", "check.json"), 17),
		put(join(home, "cache", "other", "deep", "f"), 19),
		put(join(home, "tmp", "old-file"), 23, 2),
		put(join(oldDir, "f"), 29, 2),
		put(join(oldTemp, "f"), 31, 2),
		backup(1),
		backup(2),
		put(join(state("done"), "config", "settings.json"), 41, 30),
		put(join(state("done"), "gh", "hosts.yml"), 43, 30),
		put(join(state("gone"), "home", "f"), 47, 30),
		put(join(state("gone"), "unmapped", "f"), 53, 30),
	];
	age(2, oldDir, oldTemp);
	const kept = [
		backup(3),
		backup(4),
		backup(5),
		put(join(home, "tmp", "young"), 5),
		put(join(state("active"), "config", "settings.json"), 59, 30),
		put(join(state("paused"), "config", "settings.json"), 61, 30),
		put(join(state("left"), "harness.left"), 2, 30),
		put(join(state("left"), "config", "settings.json"), 67, 30),
		put(join(home, "data", "attachments", "a1"), 71, 30),
	];
	const rows: Record<string, { status: string; endReason: string | null }> = {
		active: { status: "running", endReason: null },
		done: { status: "completed", endReason: null },
		paused: { status: "failed", endReason: "interrupted" },
		left: { status: "completed", endReason: null },
	};
	const lookup = async (id: string) => rows[id] ?? null;
	// cache 11+13+17+19, tmp 23+29, OS temp 31, backups 37+38, run state 41+43+47+53
	const expected = 402 + fileBytes(orphan) + fileBytes(elsewhere);
	const snapshot = () => ({
		files: inventory(root),
		worktrees: git(["worktree", "list", "--porcelain"], repo),
	});
	const before = snapshot();

	const preview = await cleanStorage(home, "inspect", lookup, [chosen]);

	expect(snapshot()).toEqual(before);
	expect({
		bytes: preview.bytes,
		skipped: preview.skipped.map((s) => s.path),
	}).toEqual({ bytes: expected, skipped: [dirty] });

	const manual = await cleanStorage(home, "manual", lookup, [chosen]);

	expect({
		bytes: manual.bytes,
		skipped: manual.skipped.map((s) => s.path),
	}).toEqual({ bytes: expected, skipped: [dirty] });
	expect([...removed, orphan, elsewhere].filter((p) => existsSync(p))).toEqual(
		[],
	);
	expect([...kept, dirty, active].filter((p) => !existsSync(p))).toEqual([]);
});
