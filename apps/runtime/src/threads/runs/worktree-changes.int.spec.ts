// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The live worktree diff (#1020): real git on mkdtemp repos, so each fence
 * is what git did. The run's workspace is a worktree of a source repo, as a run makes it.
 */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { homeTree } from "../../host/config/index.js";
import type { RunWorkspace } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitSpawnError } from "../../agents/harness/git-spawn.js";
import { readWorktreeChanges, repoConfig } from "./worktree-changes.js";

vi.setConfig({ testTimeout: 25_000 }); // slowest test 8298 ms; 3x, rounded up to the second, at least 5 s (#1154)

// Counts every content read Node could make, and every git env the reader passes.
const fsHooks = vi.hoisted(() => ({
	opened: 0,
	envs: [] as Record<string, string>[],
	argv: [] as string[][],
	/** Moves the clock `skewMs` ahead once `reads` lstats matching `match` have finished. */
	passDeadlineAfter: null as null | { match: RegExp; reads: number; skewMs: number },
	beforeSpawn: null as null | ((args: string[]) => void),
	failSpawn: null as null | ((args: string[]) => Error | null),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...real,
		open: (...args: Parameters<typeof real.open>) => {
			fsHooks.opened++;
			return real.open(...args);
		},
		readFile: (...args: Parameters<typeof real.readFile>) => {
			fsHooks.opened++;
			return real.readFile(...args);
		},
		lstat: async (...args: Parameters<typeof real.lstat>) => {
			const st = await real.lstat(...args);
			const past = fsHooks.passDeadlineAfter;
			if (past && past.match.test(String(args[0]).replaceAll("\\", "/")) && --past.reads === 0)
				clockHooks.skew = past.skewMs;
			return st;
		},
	};
});
// The reader's deadline runs on `core/clock`; a test moves it past the deadline at a chosen read.
const clockHooks = vi.hoisted(() => ({ skew: 0 }));
vi.mock("../../host/clock.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("../../host/clock.js")>();
	return { ...real, now: () => real.now() + clockHooks.skew };
});
vi.mock("../../agents/harness/git-spawn.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("../../agents/harness/git-spawn.js")>();
	return {
		...real,
		spawnGit: (args: string[], opts: Parameters<typeof real.spawnGit>[1]) => {
			fsHooks.envs.push((opts?.env ?? {}) as Record<string, string>);
			fsHooks.argv.push(args);
			fsHooks.beforeSpawn?.(args);
			const failure = fsHooks.failSpawn?.(args);
			if (failure) return Promise.reject(failure);
			return real.spawnGit(args, opts);
		},
	};
});

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const ID = ["-c", "user.email=t@t.local", "-c", "user.name=T"];

function git(args: string[], cwd: string): string {
	return execFileSync("git", [...ID, ...args], { cwd, env: GIT_ENV })
		.toString()
		.trim();
}

function write(dir: string, files: Record<string, string | Buffer>) {
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(join(dir, p, ".."), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
}

let root: string;
let src: string;
let run: string;
let base: string;

function ws(dir = run, head = base): RunWorkspace {
	return {
		layout: "single",
		cwd: dir,
		repos: [
			{
				name: "repo",
				dir,
				sourceKind: "folder",
				url: src,
				subPath: null,
				connectionId: null,
				head,
				branch: "prismalens/shop-run",
			},
		],
	};
}

const read = (w: RunWorkspace | null, opts: { deadlineMs?: number; patch?: "none" } = {}) =>
	readWorktreeChanges(w, { roots: [root], ...opts });

async function changes(dir = run, head = base) {
	const out = await read(ws(dir, head));
	const repo = out.repos[0];
	if (repo?.state !== "ok") throw new Error(`not ok: ${JSON.stringify(repo)}`);
	return repo;
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-changes-spec-"));
	src = join(root, "src");
	git(["init", "-q", "-b", "main", src], root);
	// Line endings as written, whatever the host's git would convert.
	git(["config", "core.autocrlf", "false"], src);
	write(src, {
		"src/retry.ts": "export const retries = 3;\n",
		"README.md": "shop\n",
		"logo.bin": Buffer.from([0, 1, 2, 3]),
	});
	git(["add", "-A"], src);
	git(["commit", "-q", "-m", "one"], src);
	base = git(["rev-parse", "HEAD"], src);
	run = join(root, "pl-run");
	git(["worktree", "add", "-q", "-b", "prismalens/shop-run", run, base], src);
}, 30_000);

afterEach(() => {
	fsHooks.opened = 0;
	fsHooks.passDeadlineAfter = null;
	clockHooks.skew = 0;
	fsHooks.beforeSpawn = null;
	fsHooks.failSpawn = null;
	rmSync(root, { recursive: true, force: true });
});

describe("readWorktreeChanges (#1020)", () => {
	it("is empty for an untouched workspace, and names the commit it started at", async () => {
		const repo = await changes();
		expect(repo).toMatchObject({
			base,
			branch: "prismalens/shop-run",
			files: [],
			additions: 0,
			deletions: 0,
			omitted: null,
			truncated: false,
			sync: null,
		});
	});

	it("returns null sync when the run branch has no upstream", async () => {
		const repo = await changes();
		expect(repo.sync).toBeNull();
	});

	it("reports sync of ahead 2 and behind 1 with an upstream branch", async () => {
		git(["branch", "up", base], src);
		git(["branch", "--set-upstream-to=up"], run);
		write(run, { "src/ahead-1.ts": "1\n" });
		git(["add", "src/ahead-1.ts"], run);
		git(["commit", "-q", "-m", "run-1"], run);
		write(run, { "src/ahead-2.ts": "2\n" });
		git(["add", "src/ahead-2.ts"], run);
		git(["commit", "-q", "-m", "run-2"], run);
		const upWt = join(root, "up-wt");
		git(["worktree", "add", "-q", upWt, "up"], src);
		write(upWt, { "src/behind-1.ts": "3\n" });
		git(["add", "src/behind-1.ts"], upWt);
		git(["commit", "-q", "-m", "up-1"], upWt);

		const repo = await changes();
		expect(repo.sync).toEqual({ ahead: 2, behind: 1 });
	});

	it("shows edits, deletions and staged changes against the start, never the index", async () => {
		write(run, { "src/retry.ts": "export const retries = 5;\nexport const backoff = 2;\n" });
		rmSync(join(run, "README.md"));
		write(run, { "src/staged.ts": "staged\n" });
		git(["add", "src/staged.ts"], run);
		// A commit the agent made in the worktree still diffs against where the run began.
		write(run, { "src/committed.ts": "kept\n" });
		git(["add", "src/committed.ts"], run);
		git(["commit", "-q", "-m", "agent"], run);
		const indexFile = git(["rev-parse", "--path-format=absolute", "--git-path", "index"], run);
		const before = readFileSync(indexFile);
		// Pinned ahead of every file (no racy-git refresh): a rewrite in one clock tick keeps a real mtime (#1371).
		const pinned = new Date("2100-01-01T00:00:00Z");
		utimesSync(indexFile, pinned, pinned);
		const mtime = pinned.getTime();

		const repo = await changes();

		const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
		expect(byPath["src/retry.ts"]).toMatchObject({ status: "modified", additions: 2, deletions: 1 });
		expect(byPath["README.md"]).toMatchObject({ status: "deleted", additions: 0, deletions: 1 });
		// A plain new file counts its lines for the summary's totals (#1101 category 16).
		expect(byPath["src/staged.ts"]).toMatchObject({ status: "added", additions: 1, deletions: 0 });
		expect(byPath["src/committed.ts"]).toMatchObject({ status: "added", additions: 1, deletions: 0 });
		expect(repo.patch).toContain("+export const backoff = 2;");
		expect(repo.patch).not.toContain("staged");
		expect(readFileSync(indexFile).equals(before)).toBe(true);
		expect(statSync(indexFile).mtimeMs).toBe(mtime);
	});

	it("writes a non-ASCII path in the patch as the file list names it, unquoted", async () => {
		write(src, { "src/café.ts": "a\n" });
		git(["add", "-A"], src);
		git(["commit", "-q", "-m", "two"], src);
		const head = git(["rev-parse", "HEAD"], src);
		const other = join(root, "pl-run2");
		git(["worktree", "add", "-q", "-b", "prismalens/shop-run2", other, head], src);
		write(other, { "src/café.ts": "b\n" });
		const repo = await changes(other, head);
		expect(repo.files.map((f) => f.path)).toEqual(["src/café.ts"]);
		expect(repo.patch).toContain("diff --git a/src/café.ts b/src/café.ts");
	});

	it("lists binary files without their bytes", async () => {
		write(run, { "logo.bin": Buffer.from([0, 9, 9, 9]), "new.bin": Buffer.from([1, 0, 2]) });
		const repo = await changes();
		const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
		expect(byPath["logo.bin"]).toMatchObject({ status: "modified", additions: null, deletions: null });
		expect(byPath["new.bin"]).toMatchObject({ status: "added", additions: null });
		expect(repo.patch ?? "").not.toContain("new.bin");
	});

	it("a file a clean filter rewrites is modified only when it changed, and its bytes stay out of the patch", async () => {
		git(["config", "filter.crypt.clean", "sed s/plain/cipher/"], run);
		write(run, { ".gitattributes": "*.key filter=crypt\n", "a.key": "plain a\n", "b.key": "plain b\n" });
		git(["add", "-A"], run);
		git(["commit", "-q", "-m", "keys"], run);
		const head = git(["rev-parse", "HEAD"], run);
		git(["update-ref", "refs/heads/main", head], src);
		write(run, { "b.key": "plain b, edited\n", "src/retry.ts": "changed\n" });

		const repo = await changes(run, head);

		expect(repo.files.map((f) => [f.path, f.status])).toEqual([
			["b.key", "modified"],
			["src/retry.ts", "modified"],
		]);
		expect(repo.patch).toContain("src/retry.ts");
		expect(repo.patch).not.toContain(".key");
	});

	it("never runs a program the repo's config or attributes name", async () => {
		const marker = join(root, "pwned");
		const script = join(root, "evil.sh");
		writeFileSync(script, `#!/bin/sh\necho x > "${marker.replaceAll("\\", "/")}"\ncat\n`, { mode: 0o755 });
		const cmd = script.replaceAll("\\", "/");
		for (const [k, v] of [
			["core.fsmonitor", cmd],
			["diff.external", cmd],
			["diff.evil.command", cmd],
			["diff.evil.textconv", cmd],
			["filter.evil.clean", cmd],
			["filter.evil.process", cmd],
			["core.pager", cmd],
		] as const)
			git(["config", k, v], run);
		write(run, { ".gitattributes": "* diff=evil filter=evil\n", "src/retry.ts": "changed\n" });

		const repo = await changes();

		expect(repo.files.map((f) => f.path)).toContain("src/retry.ts");
		expect(existsSync(marker)).toBe(false);
	});

	it("keeps a path that leaves the workspace unread: symlinks, junctions and traversal", async () => {
		const outside = join(root, "outside");
		write(outside, { "secret.txt": "TOP-SECRET\n" });
		// A file symlink needs a privilege Windows rarely grants; the junction below needs none.
		const fileLinks = (() => {
			try {
				symlinkSync(join(outside, "secret.txt"), join(run, "link.txt"), "file");
				return true;
			} catch {
				return false;
			}
		})();
		symlinkSync(outside, join(run, "jumped"), "junction");

		const repo = await changes();

		expect(repo.patch ?? "").not.toContain("TOP-SECRET");
		if (fileLinks)
			expect(repo.files.find((f) => f.path === "link.txt")?.additions ?? null).toBeNull();
		expect(repo.files.some((f) => f.path.startsWith("jumped"))).toBe(true);
		for (const f of repo.files.filter((f) => f.path.startsWith("jumped")))
			expect(f.status).toBe("link");
	});

	it("shows a submodule and a nested repository as entries, never descending into them", async () => {
		const nested = join(run, "vendor", "lib");
		git(["init", "-q", "-b", "main", nested], root);
		write(nested, { "inner.ts": "INNER\n" });

		const repo = await changes();

		expect(repo.files).toContainEqual({
			path: "vendor/lib",
			status: "submodule",
			additions: null,
			deletions: null,
		});
		expect(repo.patch ?? "").not.toContain("INNER");
	});

	it("lists a gitlink of the start commit as a submodule entry", async () => {
		const oid = git(["rev-parse", "HEAD"], src);
		git(["update-index", "--add", "--cacheinfo", `160000,${oid},deps/sub`], src);
		git(["commit", "-q", "-m", "sub"], src);
		const withSub = git(["rev-parse", "HEAD"], src);
		const second = join(root, "pl-run-2");
		git(["worktree", "add", "-q", "--detach", second, withSub], src);

		const repo = await changes(second, withSub);

		expect(repo.files).toContainEqual({
			path: "deps/sub",
			status: "submodule",
			additions: null,
			deletions: null,
		});
	});

	it("says a deleted workspace, a junction in its place or an unknown commit is unavailable", async () => {
		rmSync(run, { recursive: true, force: true });
		expect((await read(ws())).repos[0]).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "removed",
		});
		const elsewhere = join(root, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, run, "junction");
		expect((await read(ws())).repos[0]).toMatchObject({
			reason: "not-a-workspace",
		});
		const fresh = join(root, "pl-run-3");
		git(["worktree", "add", "-q", "--detach", fresh, base], src);
		// With no base branch to measure from, only the start commit is left.
		git(["branch", "-m", "main", "trunk"], src);
		expect(
			(await read(ws(fresh, "f".repeat(40)))).repos[0],
		).toMatchObject({ reason: "commit-gone" });
		expect((await read(ws("relative/dir"))).repos[0]).toMatchObject({
			reason: "not-a-workspace",
		});
		expect(await read(null)).toEqual({ repos: [] });
	});

	it("says too large rather than sending a patch past the cap, and keeps the counts", async () => {
		const big = Array.from({ length: 60_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
		write(run, { "src/retry.ts": `${big}\n` });
		const repo = await changes();
		expect(repo.patch).toBeNull();
		expect(repo.omitted).toBe("too-large");
		expect(repo.additions).toBeGreaterThan(0);
	});

	it("never reads a linked untracked file; a plain new one gives only its line count", async () => {
		write(root, { "outside/secret.txt": "TOP-SECRET\n" });
		write(run, { "new.txt": "TOP-SECRET-TOO\n", "sub/inner.txt": "inner\n" });
		linkSync(join(root, "outside", "secret.txt"), join(run, "hard.txt"));
		symlinkSync(join(root, "outside"), join(run, "jumped"), "junction");
		fsHooks.opened = 0;

		const repo = await changes();

		// new.txt and sub/inner.txt, for their counts; never the hard link or the junction.
		expect(fsHooks.opened).toBe(2);
		expect(JSON.stringify(repo)).not.toContain("TOP-SECRET");
		const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
		for (const p of ["new.txt", "sub/inner.txt"])
			expect(byPath[p]).toMatchObject({ status: "added", additions: 1, deletions: 0 });
		// A second hard link is shown as linked, as a tracked one is.
		expect(byPath["hard.txt"]).toMatchObject({ status: "link", additions: null });
		const jumped = repo.files.filter((f) => f.path.startsWith("jumped"));
		expect(jumped.length).toBeGreaterThan(0);
		for (const f of jumped) expect(f.status).toBe("link");
	});

	it("says not a workspace when a folder above the recorded workspace became a junction", async () => {
		const loc = join(root, "loc");
		mkdirSync(loc);
		const deep = join(loc, "pl-deep");
		git(["worktree", "add", "-q", "--detach", deep, base], src);
		const evil = join(root, "evil");
		git(["init", "-q", "-b", "main", join(evil, "pl-deep")], root);
		write(join(evil, "pl-deep"), { "secret.txt": "TOP-SECRET\n" });
		renameSync(loc, join(root, "loc-moved"));
		symlinkSync(evil, loc, "junction");

		const out = await read(ws(deep));

		expect(out.repos[0]).toMatchObject({ state: "unavailable", reason: "not-a-workspace" });
		expect(JSON.stringify(out)).not.toContain("secret.txt");
	});

	it("says not a workspace when the configured location itself became a link", async () => {
		const loc = join(root, "loc");
		mkdirSync(loc);
		const deep = join(loc, "pl-deep");
		git(["worktree", "add", "-q", "--detach", deep, base], src);
		const evil = join(root, "evil");
		git(["init", "-q", "-b", "main", join(evil, "pl-deep")], root);
		write(join(evil, "pl-deep"), { "secret.txt": "TOP-SECRET\n" });
		renameSync(loc, join(root, "loc-moved"));
		symlinkSync(evil, loc, "junction");

		const out = await readWorktreeChanges(ws(deep), { roots: [loc] });

		expect(out.repos[0]).toMatchObject({ state: "unavailable", reason: "not-a-workspace" });
		expect(JSON.stringify(out)).not.toContain("secret.txt");
	});

	it("lists untracked files up to the cap, reading only those it lists for their counts", async () => {
		const many: Record<string, string> = {};
		for (let i = 0; i < 1005; i++) many[`gen/f${i}.txt`] = "x\n";
		write(run, many);
		fsHooks.opened = 0;

		const repo = await changes();

		// Each listed new file is read once for its line count (#1101 category 16); the 5 past the cap are not.
		expect(fsHooks.opened).toBe(1000);
		expect(repo.truncated).toBe(true);
		expect(repo.files.filter((f) => f.path.startsWith("gen/"))).toHaveLength(1000);
		expect(repo.additions).toBe(1000);
		expect(repo.patch).toBe("");
	});

	it("stops listing untracked files at the deadline", async () => {
		write(run, { "late.txt": "late\n", "src/retry.ts": "changed\n" });

		const out = await read(ws(), { deadlineMs: 1 });
		const repo = out.repos[0];

		expect(repo).toMatchObject({ state: "ok", truncated: true });
		if (repo?.state === "ok")
			expect(repo.files.some((f) => f.path === "late.txt")).toBe(false);
	});

	it("stops the untracked metadata pass at the deadline and says truncated", async () => {
		// Reads go 16 at a time; the clock passes the deadline as the first 16 finish, so no later read starts.
		const many: Record<string, string> = {};
		for (let i = 0; i < 250; i++) many[`slowgen/f${i}.txt`] = "x\n";
		write(run, many);
		fsHooks.passDeadlineAfter = { match: /\/slowgen\/f\d+\.txt$/, reads: 16, skewMs: 120_000 };

		const repo = (await read(ws(), { deadlineMs: 60_000 })).repos[0];

		expect(repo).toMatchObject({ state: "ok", truncated: true });
		const files = repo?.state === "ok" ? repo.files : [];
		expect(files.filter((f) => f.path.startsWith("slowgen/")).length).toBe(16);
	});

	it("never diffs a tracked file swapped for a hard link: it shows as a link", async () => {
		write(root, { "outside/secret.txt": "TOP-SECRET\n" });
		rmSync(join(run, "src", "retry.ts"));
		linkSync(join(root, "outside", "secret.txt"), join(run, "src", "retry.ts"));
		write(run, { "README.md": "shop, edited\n" });

		const repo = await changes();

		expect(JSON.stringify(repo)).not.toContain("TOP-SECRET");
		const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
		expect(byPath["src/retry.ts"]).toMatchObject({ status: "link", additions: null });
		expect(byPath["README.md"]).toMatchObject({ status: "modified", additions: 1 });
		expect(repo.patch).toContain("+shop, edited");
	});

	it("never diffs a tracked file reached through a junction: it shows as a link", async () => {
		write(root, { "outside/retry.ts": "TOP-SECRET\n" });
		renameSync(join(run, "src"), join(root, "src-moved"));
		symlinkSync(join(root, "outside"), join(run, "src"), "junction");

		const out = await read(ws());

		expect(JSON.stringify(out)).not.toContain("TOP-SECRET");
	});

	it("fails closed when the workspace is swapped before the content diff runs", async () => {
		const loc = join(root, "loc");
		mkdirSync(loc);
		const deep = join(loc, "pl-deep");
		git(["worktree", "add", "-q", "--detach", deep, base], src);
		write(deep, { "src/retry.ts": "changed\n" });
		const evil = join(root, "evil", "pl-deep");
		git(["worktree", "add", "-q", "--detach", evil, base], src);
		write(evil, { "src/retry.ts": "TOP-SECRET\n" });
		fsHooks.beforeSpawn = (args) => {
			if (!args.includes("--name-status")) return;
			fsHooks.beforeSpawn = null;
			renameSync(loc, join(root, "loc-moved"));
			symlinkSync(join(root, "evil"), loc, "junction");
		};

		const out = await read(ws(deep));

		expect(out.repos[0]).toMatchObject({ state: "unavailable", reason: "not-a-workspace" });
		expect(JSON.stringify(out)).not.toContain("TOP-SECRET");
	});

	// The line-ending probe reads the host's config as the checkout did (fix(api) worktree diff counts, #1101).
	it("runs every git call but the line-ending probe with no system or global config or attributes", async () => {
		fsHooks.envs = [];
		fsHooks.argv = [];
		await changes();
		const diffs = fsHooks.envs.filter((_, i) => fsHooks.argv[i]?.[0] !== "config");
		expect(diffs.length).toBeGreaterThan(3);
		for (const env of diffs)
			expect(env).toMatchObject({
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_ATTR_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			});
	});

	// A checkout made under the host's core.autocrlf compares under it too (fix(api) worktree diff counts, #1101).
	it("ignores the host's global attributes and ignore files, and takes its core.autocrlf", async () => {
		const host = join(root, "host");
		write(host, {
			".gitconfig": "[core]\n\tautocrlf = true\n",
			"xdg/git/attributes": "*.ts binary\n",
			"xdg/git/ignore": "hidden.txt\n",
		});
		const saved = { ...process.env };
		process.env.HOME = host;
		process.env.USERPROFILE = host;
		process.env.XDG_CONFIG_HOME = join(host, "xdg");
		process.env.GIT_CONFIG_GLOBAL = join(host, ".gitconfig");
		git(["config", "--unset", "core.autocrlf"], src);
		write(run, {
			"src/retry.ts": "export const retries = 3;\r\n",
			"README.md": "shop\r\nbooks\r\n",
			"hidden.txt": "seen\n",
		});
		try {
			const repo = await changes();
			const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
			expect(byPath["src/retry.ts"]).toBeUndefined();
			expect(byPath["README.md"]).toMatchObject({ status: "modified", additions: 1, deletions: 0 });
			expect(byPath["hidden.txt"]).toMatchObject({ status: "added" });
		} finally {
			for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL"])
				if (saved[k] === undefined) delete process.env[k];
				else process.env[k] = saved[k];
		}
	});

	it("omits patch when patch is none, fingerprinting modified, untracked and deleted files, and reuses the cached result when files are unchanged", async () => {
		write(run, { "src/retry.ts": "export const retries = 10;\n" });
		rmSync(join(run, "README.md"));
		write(run, { "new.txt": "created\n" });

		const first = await read(ws(), { patch: "none" });
		const repo1 = first.repos[0];

		expect(repo1?.state).toBe("ok");
		if (repo1?.state !== "ok") throw new Error("expected ok repo state");

		expect(repo1.patch).toBeNull();
		expect(repo1.omitted).toBe("per-file");
		expect(repo1.additions).toBe(2);
		expect(repo1.deletions).toBe(2);

		const byPath1 = Object.fromEntries(repo1.files.map((f) => [f.path, f]));
		expect(byPath1["src/retry.ts"]).toMatchObject({ status: "modified", additions: 1, deletions: 1 });
		expect(byPath1["README.md"]).toMatchObject({ status: "deleted", additions: 0, deletions: 1 });
		expect(byPath1["new.txt"]).toMatchObject({ status: "added", additions: 1, deletions: 0 });

		const second = await read(ws(), { patch: "none" });
		const repo2 = second.repos[0];

		expect(repo2?.state).toBe("ok");
		if (repo2?.state !== "ok") throw new Error("expected ok repo state");

		expect(repo2.patch).toBeNull();
		expect(repo2.omitted).toBe("per-file");
		expect(repo2.files).toEqual(repo1.files);
		expect(repo2.additions).toBe(2);
		expect(repo2.deletions).toBe(2);
	});

	it("recomputes changes when a file is modified after a patch-free read", async () => {
		write(run, { "src/retry.ts": "export const retries = 10;\n" });
		const first = await read(ws(), { patch: "none" });
		const repo1 = first.repos[0];
		expect(repo1?.state).toBe("ok");
		if (repo1?.state !== "ok") throw new Error("expected ok repo state");
		expect(repo1.files[0]?.path).toBe("src/retry.ts");
		expect(repo1.additions).toBe(1);
		expect(repo1.deletions).toBe(1);

		write(run, { "src/retry.ts": "export const retries = 20;\nexport const backoff = 5;\n" });
		const second = await read(ws(), { patch: "none" });
		const repo2 = second.repos[0];
		expect(repo2?.state).toBe("ok");
		if (repo2?.state !== "ok") throw new Error("expected ok repo state");
		expect(repo2.files[0]?.path).toBe("src/retry.ts");
		expect(repo2.additions).toBe(2);
		expect(repo2.deletions).toBe(1);
	});

	it("reads the same changes at the first try after its kept scratch folder was swept", async () => {
		write(run, { "src/retry.ts": "export const retries = 5;\n", "new.txt": "created\n" });
		fsHooks.envs = [];
		const first = await changes();
		const scratch = fsHooks.envs.map((env) => env.GIT_DIR).find(Boolean) as string;
		expect([dirname(scratch), basename(scratch).slice(0, 11)]).toEqual([
			homeTree.tmp(),
			"pl-changes-",
		]);
		rmSync(scratch, { recursive: true });

		await expect(changes()).resolves.toEqual(first);
	});

	it("keeps 16 scratch folders, removing the one used longest ago", async () => {
		const dirs = Array.from({ length: 17 }, (_, i) => join(root, `pl-kept-${i}`));
		for (const dir of dirs) git(["worktree", "add", "-q", "--detach", dir, base], src);
		const scratchOf = async (dir: string) => {
			fsHooks.envs = [];
			await changes(dir);
			return fsHooks.envs.map((env) => env.GIT_DIR).find(Boolean) as string;
		};
		const kept: string[] = [];
		for (const dir of dirs.slice(0, 16)) kept.push(await scratchOf(dir));
		expect(await scratchOf(dirs[0] as string)).toBe(kept[0]);
		await scratchOf(dirs[16] as string);

		await vi.waitFor(() => expect(existsSync(kept[1] as string)).toBe(false));
		expect(existsSync(kept[0] as string)).toBe(true);
		expect(existsSync(kept[2] as string)).toBe(true);
	}, 120_000);

	// The repo's config is cached by file stamp, so a change to either file must show (#1197 review).
	it("sees core.sparseCheckout set in config.worktree after a first read without it", async () => {
		git(["config", "extensions.worktreeConfig", "true"], src);
		expect((await repoConfig(run)).sparse).toBe(false);
		const file = git(["rev-parse", "--path-format=absolute", "--git-path", "config.worktree"], run);
		writeFileSync(file, "[core]\n\tsparseCheckout = true\n");
		expect((await repoConfig(run)).sparse).toBe(true);
	});

	it("reads a git config that matched no key as defaults, but a failed or timed-out one is thrown, not cached", async () => {
		const noKeys = new GitSpawnError("git config failed (exit 1)", 1, "", false);
		fsHooks.failSpawn = (args) => (args[0] === "config" ? noKeys : null);
		expect((await repoConfig(run)).sparse).toBe(false);

		const timeout = new GitSpawnError("git config timed out", null, "", true);
		git(["config", "core.sparseCheckout", "true"], src);
		fsHooks.failSpawn = (args) => (args[0] === "config" ? timeout : null);
		await expect(repoConfig(run)).rejects.toBe(timeout);
		await expect(repoConfig(run)).rejects.toBe(timeout);

		fsHooks.failSpawn = null;
		expect((await repoConfig(run)).sparse).toBe(true);
	});
});
