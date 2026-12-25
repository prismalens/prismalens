// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Real-git tests for turn snapshots, diff scopes and revert (#1101 category 16).
 */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunWorkspace, ScopedDiff } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	forgetNow,
	openStore,
	takeSnapshot,
	turnSnapshots,
	withStoreLock,
} from "./worktree-snapshots.js";
import {
	readChangesFile,
	readChangesPatch,
	readScopedChanges,
	revertChanges,
	snapshotTurn,
	warmSnapshots,
} from "./worktree-scopes.js";

vi.mock(import("./worktree-summary-cache.js"), async (importOriginal) => {
	const cache = await importOriginal();
	return { createWorktreeSummaryCache: () => cache.createWorktreeSummaryCache(2) };
});

const gitHook = vi.hoisted(() => ({
	before: null as null | ((args: string[], cwd: string | undefined) => void | Promise<void>),
}));

// Runs `gitHook.before` ahead of every git call the stores make, so a test can fail one.
vi.mock(import("../../core/harness/git-spawn.js"), async (importOriginal) => {
	const real = await importOriginal();
	return {
		...real,
		spawnGit: async (...[args, opts]: Parameters<typeof real.spawnGit>) => {
			await gitHook.before?.(args, opts.cwd);
			return real.spawnGit(args, opts);
		},
	};
});

const writeHook = vi.hoisted(() => ({
	during: null as null | ((path: string) => Promise<void>),
}));

// A rewrite empties an existing file before it fills it; `writeHook.during` runs in between.
vi.mock(import("node:fs/promises"), async (importOriginal) => {
	const real = await importOriginal();
	const writeFile: typeof real.writeFile = async (file, data, options) => {
		const flag = typeof options === "object" ? options?.flag : undefined;
		const path = String(file);
		if (writeHook.during && (flag ?? "w") === "w" && (await real.lstat(path).catch(() => null))) {
			await real.writeFile(path, "");
			await writeHook.during(path);
		}
		return real.writeFile(file, data, options);
	};
	return { ...real, default: { ...real, writeFile }, writeFile };
});

vi.setConfig({ testTimeout: 69_000 }); // slowest test 22982 ms; 3x, rounded up to the second, at least 5 s (#1154)

const canSymlink = (() => {
	const dir = mkdtempSync(join(tmpdir(), "pl-symlink-check-"));
	try {
		writeFileSync(join(dir, "target.txt"), "x");
		symlinkSync(join(dir, "target.txt"), join(dir, "link.txt"), "file");
		return true;
	} catch {
		return false;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
})();

describe("worktree-scopes (#1101 category 16)", () => {
	let baseDir: string;
	let loc: string;
	let root: string;
	let runId: string;
	let ws: RunWorkspace;
	let ctx: { runId: string; running: boolean; canWrite: boolean; roots: string[] };
	const sig = new AbortController().signal;

	const git = (args: string[], cwd = root) =>
		execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
			cwd,
			encoding: "utf8",
		}).trim();

	let restoreHome: () => void;

	beforeEach(() => {
		baseDir = mkdtempSync(join(tmpdir(), "pl-scopes-spec-"));
		restoreHome = openTestHome(join(baseDir, "data")).restore;
		runId = "11111111-2222-4333-8444-555555555555";
		loc = join(baseDir, "wt");
		root = join(loc, `pl-${runId}`);
		mkdirSync(root, { recursive: true });

		git(["init", "-q", "-b", "main"]);
		git(["config", "core.autocrlf", "false"]);
		writeFileSync(
			join(root, "a.txt"),
			"one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		writeFileSync(join(root, ".gitignore"), "ignored.log\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "init"]);
		const head = git(["rev-parse", "HEAD"]);

		ws = {
			layout: "single",
			cwd: root,
			repos: [
				{
					name: "repo",
					dir: root,
					sourceKind: "folder",
					url: root,
					subPath: null,
					connectionId: null,
					head,
					branch: "main",
				},
			],
		};
		ctx = { runId, running: false, canWrite: true, roots: [loc] };
	});

	afterEach(() => {
		restoreHome();
		rmSync(baseDir, { recursive: true, force: true });
	});

	it("scope all lists exact status, path, +/- for modified tracked file and untracked file; gitignored file is not listed", async () => {
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		writeFileSync(join(root, "new.txt"), "hello world\n");
		writeFileSync(join(root, "ignored.log"), "secret\n");

		const res = await readScopedChanges(ws, "all", undefined, ctx);
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);

		const byPath = Object.fromEntries(repo.files.map((f) => [f.path, f]));
		expect(byPath["a.txt"]).toEqual({
			path: "a.txt",
			status: "modified",
			additions: 1,
			deletions: 1,
		});
		expect(byPath["new.txt"]).toEqual({
			path: "new.txt",
			status: "added",
			additions: 1,
			deletions: 0,
		});
		expect(byPath["ignored.log"]).toBeUndefined();
	});

	it("scope turn with snapshotTurn start/end around agent edits lists only the turn's files; scoped.turn equals the turn id; scoped.live false after end", async () => {
		await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		await snapshotTurn(ws, runId, "end", 10, sig, [loc]);

		const res = await readScopedChanges(ws, "turn", 10, ctx);
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);

		expect(repo.files.map((f) => f.path)).toEqual(["a.txt"]);
		const scoped = repo.scoped as ScopedDiff;
		expect(scoped.turn).toBe(10);
		expect(scoped.live).toBe(false);
	});

	it("a repo whose snapshot fails is reported and costs the next repo nothing", async () => {
		const good = ws.repos[0] as RunWorkspace["repos"][number];
		const two: RunWorkspace = {
			...ws,
			layout: "multi",
			repos: [{ ...good, name: "gone", dir: join(loc, "gone") }, good],
		};
		await expect(snapshotTurn(two, runId, "start", 10, sig, [loc])).rejects.toMatchObject({ reason: "removed" });
		const store = await openStore(runId, 1, good, [loc]);
		expect((await turnSnapshots(store)).map((t) => [t.seq, !!t.start])).toEqual([[10, true]]);
	});

	it("while a store is opened again, git on that store keeps reading the repository's objects and excludes", async () => {
		const repo = ws.repos[0] as RunWorkspace["repos"][number];
		writeFileSync(join(root, ".git", "info", "exclude"), "private.txt\n");
		writeFileSync(join(root, "private.txt"), "kept out\n");
		const store = await openStore(runId, 0, repo, [loc]);
		const read = async () => {
			await store.git(["read-tree", repo.head], { work: true });
			return store.git(["ls-files", "--others", "--exclude-standard"], { work: true });
		};
		expect(await read()).toBe("");

		// What a reader got at each moment a file of the store was part way through a rewrite.
		const wrong: string[] = [];
		writeHook.during = async (path) => {
			if (!path.startsWith(store.gitDir)) return;
			const got = await read().then(
				(untracked) => (untracked ? `listed ${untracked.trim()}` : null),
				(e: Error) => `failed: ${e.message}`,
			);
			if (got) wrong.push(`during a write of ${path.slice(store.gitDir.length + 1)}, git ${got}`);
		};
		try {
			await openStore(runId, 0, repo, [loc]);
		} finally {
			writeHook.during = null;
		}

		expect(wrong).toEqual([]);
		expect(await read()).toBe("");
	});

	it("a store opened again applies a line added to the repository's excludes since the last open", async () => {
		const repo = ws.repos[0] as RunWorkspace["repos"][number];
		const exclude = join(root, ".git", "info", "exclude");
		writeFileSync(exclude, "private.txt\n");
		writeFileSync(join(root, "private.txt"), "kept out\n");
		writeFileSync(join(root, "later.txt"), "kept out later\n");
		const untracked = async () => {
			const store = await openStore(runId, 0, repo, [loc]);
			await store.git(["read-tree", repo.head], { work: true });
			return store.git(["ls-files", "--others", "--exclude-standard"], { work: true });
		};
		expect(await untracked()).toBe("later.txt\n");

		writeFileSync(exclude, "private.txt\nlater.txt\n");

		expect(await untracked()).toBe("");
	});

	it("after warmSnapshots, a turn's first start snapshot reads no tree and an unchanged HEAD is not warmed twice", async () => {
		const seen: string[] = [];
		gitHook.before = (args) => void seen.push(args.find((a) => !a.startsWith("-")) ?? "");
		try {
			await warmSnapshots(ws, runId, sig, [loc]);
			expect(seen.filter((a) => a === "read-tree")).toEqual(["read-tree"]);
			seen.length = 0;
			await warmSnapshots(ws, runId, sig, [loc]);
			expect(seen.filter((a) => a === "diff-files")).toEqual([]);
			await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
			expect(seen.filter((a) => a === "read-tree")).toEqual([]);
		} finally {
			gitHook.before = null;
		}
		const store = await openStore(runId, 0, ws.repos[0] as RunWorkspace["repos"][number], [loc]);
		expect((await turnSnapshots(store)).map((t) => [t.seq, !!t.start])).toEqual([[10, true]]);
	});

	// The refs are read in the lock the snapshot is taken in: a turn end queued ahead is in the answer (#1197 review).
	it("a turn end snapshot queued ahead of the read is in the diff it returns", async () => {
		await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		const store = await openStore(runId, 0, ws.repos[0] as RunWorkspace["repos"][number], [loc]);
		let release: () => void = () => {};
		const held = withStoreLock(store.gitDir, () => new Promise<void>((r) => (release = r)));
		const end = withStoreLock(store.gitDir, async () => {
			forgetNow(store);
			return takeSnapshot(store, { ref: "refs/pl/turn/10/end" });
		});
		const read = readScopedChanges(ws, "turn", 10, ctx);
		await new Promise((r) => setTimeout(r, 1500));
		release();
		await Promise.all([held, end]);

		const repo = (await read).repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);
		expect(repo.files.map((f) => f.path)).toEqual(["a.txt"]);
		expect((repo.scoped as ScopedDiff).live).toBe(false);
	});

	it("a file written after the turn's end appears in scoped.outside and in scope outside, and not in scope turn", async () => {
		await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		await snapshotTurn(ws, runId, "end", 10, sig, [loc]);

		writeFileSync(join(root, "after.txt"), "outside file\n");

		const turnRes = await readScopedChanges(ws, "turn", 10, ctx);
		const turnRepo = turnRes.repos[0];
		expect(turnRepo?.state).toBe("ok");
		if (turnRepo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(turnRepo)}`);
		expect(turnRepo.files.some((f) => f.path === "after.txt")).toBe(false);
		const turnScoped = turnRepo.scoped as ScopedDiff;
		expect(turnScoped.outside).toEqual(["after.txt"]);

		const outsideRes = await readScopedChanges(ws, "outside", undefined, ctx);
		const outsideRepo = outsideRes.repos[0];
		expect(outsideRepo?.state).toBe("ok");
		if (outsideRepo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(outsideRepo)}`);
		expect(outsideRepo.files.map((f) => f.path)).toEqual(["after.txt"]);
	});

	it("scope turn with no snapshot answers {state: unavailable, reason: no-snapshot}", async () => {
		const res = await readScopedChanges(ws, "turn", 99, ctx);
		const repo = res.repos[0];
		expect(repo).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "no-snapshot",
		});
	});

	it("a hard-linked file is listed with status link and in scoped.skipped, and its content never appears in patch", async () => {
		const outside = join(baseDir, "outside");
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.txt"), "TOP-SECRET-HARDLINK\n");
		linkSync(join(outside, "secret.txt"), join(root, "hard.txt"));

		const res = await readScopedChanges(ws, "all", undefined, ctx);
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);

		const f = repo.files.find((file) => file.path === "hard.txt");
		expect(f).toEqual({
			path: "hard.txt",
			status: "link",
			additions: null,
			deletions: null,
		});
		const scoped = repo.scoped as ScopedDiff;
		expect(scoped.skipped).toContain("hard.txt");
		expect(repo.patch ?? "").not.toContain("TOP-SECRET-HARDLINK");
	});

	it.skipIf(!canSymlink)(
		"a symlinked untracked file is listed with status link and in scoped.skipped, and its content never appears in patch (skipped on win32 without symlink privilege)",
		async () => {
			const outside = join(baseDir, "outside-sym");
			mkdirSync(outside, { recursive: true });
			writeFileSync(join(outside, "secret.txt"), "TOP-SECRET-SYMLINK\n");
			symlinkSync(join(outside, "secret.txt"), join(root, "symlink.txt"), "file");

			const res = await readScopedChanges(ws, "all", undefined, ctx);
			const repo = res.repos[0];
			expect(repo?.state).toBe("ok");
			if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);

			const f = repo.files.find((file) => file.path === "symlink.txt");
			expect(f).toEqual({
				path: "symlink.txt",
				status: "link",
				additions: null,
				deletions: null,
			});
			const scoped = repo.scoped as ScopedDiff;
			expect(scoped.skipped).toContain("symlink.txt");
			expect(repo.patch ?? "").not.toContain("TOP-SECRET-SYMLINK");
		},
	);

	it("hunk revert of the second hunk changes only those lines, returns state done and a revertId; repeating it with old expect returns refused stale", async () => {
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const hunks = (all.patch ?? "")
			.split("\n")
			.filter((l) => l.startsWith("@@"));
		expect(hunks).toHaveLength(2);

		const allScoped = all.scoped as ScopedDiff;
		const result = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: hunks[1] as string },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);

		expect(result.state).toBe("done");
		if (result.state !== "done") throw new Error(`expected done, got ${JSON.stringify(result)}`);
		expect(result.paths).toEqual(["a.txt"]);
		expect(typeof result.revertId).toBe("string");
		expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);

		const repeat = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: hunks[1] as string },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);
		expect(repeat).toEqual({
			state: "refused",
			reason: "stale",
			paths: ["a.txt"],
			block: null,
		});
	});

	it("undo of that revert restores the exact previous text", async () => {
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const hunks = (all.patch ?? "")
			.split("\n")
			.filter((l) => l.startsWith("@@"));
		const allScoped = all.scoped as ScopedDiff;
		const rev = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: hunks[1] as string },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);
		expect(rev.state).toBe("done");
		if (rev.state !== "done") throw new Error(`expected done, got ${JSON.stringify(rev)}`);

		const undoRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "undo", revertId: rev.revertId },
				expect: {},
			},
			ctx,
		);
		expect(undoRes).toEqual({
			state: "done",
			revertId: expect.any(String),
			paths: ["a.txt"],
			kept: [],
		});
		expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
	});

	it("file revert of an untracked file deletes it", async () => {
		writeFileSync(join(root, "new.txt"), "untracked content\n");
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		const rev = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "new.txt" },
				expect: { "new.txt": allScoped.states["new.txt"] as string },
			},
			ctx,
		);
		expect(rev).toEqual({
			state: "done",
			revertId: expect.any(String),
			paths: ["new.txt"],
			kept: [],
		});
		expect(existsSync(join(root, "new.txt"))).toBe(false);
	});

	it("file revert of a path whose attributes run a filter writes nothing and reports it kept as filtered (#1193)", async () => {
		writeFileSync(join(root, ".gitattributes"), "f.txt filter=pl-none\n");
		writeFileSync(join(root, "f.txt"), "f0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "attributes"]);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]).trim() };
		writeFileSync(join(root, "f.txt"), "f1\n");
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const allScoped = all.scoped as ScopedDiff;

		const rev = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "f.txt" },
				expect: { "f.txt": allScoped.states["f.txt"] as string },
			},
			ctx,
		);

		expect(rev).toEqual({
			state: "done",
			revertId: expect.any(String),
			paths: [],
			kept: [{ path: "f.txt", why: "filtered" }],
		});
		const store = await openStore(runId, 0, ws.repos[0] as RunWorkspace["repos"][number], ctx.roots);
		const id = rev.state === "done" ? rev.revertId : "";
		expect(readdirSync(join(store.gitDir, "exact", id))).toEqual([]);
		expect(readFileSync(join(root, "f.txt"), "utf8")).toBe("f1\n");
	});

	it.each([["false"], ["true"]])(
		"undoing a turn's or a file's revert puts edited, added, deleted, renamed and staged files back exactly, with core.autocrlf %s",
		async (autocrlf) => {
			const bytes = (p: string) =>
				existsSync(join(root, p)) ? readFileSync(join(root, p)).toString("base64") : null;
			const put = (p: string, text: string | Buffer) => writeFileSync(join(root, p), text);
			for (const p of ["gone.txt", "old.txt", "staged.txt", "staged-gone.txt"])
				put(p, `${p}\nline two\n`);
			git(["add", "-A"]);
			git(["commit", "-q", "-m", "more files"]);
			ws.repos[0] = {
				...(ws.repos[0] as RunWorkspace["repos"][number]),
				head: git(["rev-parse", "HEAD"]),
			};
			git(["config", "core.autocrlf", autocrlf]);
			const all = [
				"a.txt",
				"dir/added.txt",
				"crlf.txt",
				"blob.bin",
				"gone.txt",
				"old.txt",
				"renamed.txt",
				"staged.txt",
				"staged-new.txt",
				"staged-gone.txt",
			];

			await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
			put("a.txt", "ONE\ntwo\nthree\n");
			mkdirSync(join(root, "dir"));
			put("dir/added.txt", "added\n");
			put("crlf.txt", "one\r\ntwo\r\n");
			put("blob.bin", Buffer.from([0, 13, 10, 255, 10, 0]));
			rmSync(join(root, "gone.txt"));
			git(["mv", "old.txt", "renamed.txt"]);
			put("staged.txt", "staged\n");
			put("staged-new.txt", "staged new\n");
			git(["rm", "-q", "staged-gone.txt"]);
			git(["add", "staged.txt", "staged-new.txt"]);
			put("staged.txt", "staged, then edited\n");
			await snapshotTurn(ws, runId, "end", 10, sig, [loc]);

			const look = () => ({
				files: Object.fromEntries(all.map((p) => [p, bytes(p)])),
				index: git(["ls-files", "--stage"]),
				status: git(["status", "--porcelain=v2", "--untracked-files=all"]),
			});
			const after = look();
			const scoped = await readScopedChanges(ws, "turn", 10, ctx);
			const repo = scoped.repos[0];
			if (repo?.state !== "ok" || !repo.scoped) throw new Error("the turn has no diff");
			const { from, states } = repo.scoped;
			const call = (target: Parameters<typeof revertChanges>[1]["target"], expectAt = {}) =>
				revertChanges(
					ws,
					{ id: runId, repo: "repo", scope: "turn", turn: 10, from, target, expect: expectAt },
					ctx,
				);

			const turn = await call({ kind: "turn", seq: 10 });
			if (turn.state !== "done") throw new Error(`turn not reverted: ${turn.reason}`);
			expect([...turn.paths].sort()).toEqual([...all].sort());
			expect(bytes("renamed.txt")).toBeNull();
			expect(readFileSync(join(root, "gone.txt"), "utf8").replace(/\r/g, "")).toBe(
				"gone.txt\nline two\n",
			);
			expect(await call({ kind: "undo", revertId: turn.revertId })).toMatchObject({
				state: "done",
				kept: [],
			});
			expect(look()).toEqual(after);

			const reverted: string[] = [];
			const undone: object[] = [];
			for (const path of all) {
				const one = await call({ kind: "file", path }, { [path]: states[path] ?? "absent" });
				if (one.state !== "done") throw new Error(`${path} not reverted: ${one.reason}`);
				if (JSON.stringify(look().files) !== JSON.stringify(after.files)) reverted.push(path);
				await call({ kind: "undo", revertId: one.revertId });
				undone.push({ path, ...look() });
			}
			expect(undone).toEqual(all.map((path) => ({ path, ...after })));
			expect(reverted).toEqual(all);
		},
	);

	it("turn undo when a turn path changed since the end returns reason conflict with exactly that path, and writes nothing (assert file texts unchanged)", async () => {
		await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
		await snapshotTurn(ws, runId, "end", 10, sig, [loc]);

		writeFileSync(
			join(root, "a.txt"),
			"MODIFIED_AFTER\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);

		const res = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				from: "",
				target: { kind: "turn", seq: 10 },
				expect: {},
			},
			ctx,
		);
		expect(res).toEqual({
			state: "refused",
			reason: "conflict",
			paths: ["a.txt"],
			block: null,
		});
		expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(
			"MODIFIED_AFTER\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
	});

	it("turn undo when files equal the end state restores the start state and keeps a file the user created outside the turn", async () => {
		await snapshotTurn(ws, runId, "start", 10, sig, [loc]);
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n",
		);
		writeFileSync(join(root, "new.txt"), "agent file\n");
		await snapshotTurn(ws, runId, "end", 10, sig, [loc]);

		writeFileSync(join(root, "user.txt"), "user file outside turn\n");

		const res = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				from: "",
				target: { kind: "turn", seq: 10 },
				expect: {},
			},
			ctx,
		);
		expect(res).toEqual({
			state: "done",
			revertId: expect.any(String),
			paths: expect.arrayContaining(["a.txt", "new.txt"]),
			kept: [],
		});
		expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(
			"one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		expect(existsSync(join(root, "new.txt"))).toBe(false);
		expect(readFileSync(join(root, "user.txt"), "utf8")).toBe(
			"user file outside turn\n",
		);
	});

	it("canWrite:false returns {state: refused, reason: blocked, block: view-only}; running:true returns block running; a workspace with layout in_place returns block borrowed", async () => {
		writeFileSync(join(root, "a.txt"), "changed\n");
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		const r1 = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			{ ...ctx, canWrite: false },
		);
		expect(r1).toEqual({
			state: "refused",
			reason: "blocked",
			paths: [],
			block: "view-only",
		});

		const r2 = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			{ ...ctx, running: true },
		);
		expect(r2).toEqual({
			state: "refused",
			reason: "blocked",
			paths: [],
			block: "running",
		});

		const inPlaceWs: RunWorkspace = {
			...ws,
			layout: "in_place",
			borrowed: {
				path: root,
				head: ws.repos[0]?.head ?? "",
				branch: "main",
				dirty: { staged: 0, unstaged: 0, untracked: 0 },
			},
		};
		const r3 = await revertChanges(
			inPlaceWs,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);
		expect(r3).toEqual({
			state: "refused",
			reason: "blocked",
			paths: [],
			block: "borrowed",
		});
	});

	it("a worktree folder not named pl-<runId> under the roots is refused with block borrowed", async () => {
		const otherRoot = join(loc, "other-folder");
		mkdirSync(otherRoot, { recursive: true });
		git(["init", "-q", "-b", "main"], otherRoot);
		git(["config", "core.autocrlf", "false"], otherRoot);
		writeFileSync(join(otherRoot, "a.txt"), "hello\n");
		git(["add", "-A"], otherRoot);
		git(["commit", "-q", "-m", "init"], otherRoot);
		const head = git(["rev-parse", "HEAD"], otherRoot);

		const otherWs: RunWorkspace = {
			layout: "single",
			cwd: otherRoot,
			repos: [
				{
					name: "repo",
					dir: otherRoot,
					sourceKind: "folder",
					url: otherRoot,
					subPath: null,
					connectionId: null,
					head,
					branch: "main",
				},
			],
		};

		writeFileSync(join(otherRoot, "a.txt"), "changed\n");
		const all = (await readScopedChanges(otherWs, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		const res = await revertChanges(
			otherWs,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);
		expect(res).toEqual({
			state: "refused",
			reason: "blocked",
			paths: [],
			block: "borrowed",
		});
	});

	it("directory collision: target state has file d but on disk d is a directory holding an ignored file -> refused with reason linked and the directory and its file still exist", async () => {
		writeFileSync(join(root, "d"), "original file\n");
		git(["add", "d"]);
		git(["commit", "-q", "-m", "add d"]);
		const head = git(["rev-parse", "HEAD"]);
		ws.repos[0]!.head = head;

		rmSync(join(root, "d"));
		mkdirSync(join(root, "d"), { recursive: true });
		writeFileSync(join(root, "d", "ignored.log"), "colliding file\n");

		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		const res = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "d" },
				expect: { d: allScoped.states["d"] as string },
			},
			ctx,
		);
		expect(res).toEqual({
			state: "refused",
			reason: "linked",
			paths: ["d"],
			block: null,
		});
		expect(existsSync(join(root, "d"))).toBe(true);
		expect(existsSync(join(root, "d", "ignored.log"))).toBe(true);
	});

	it("readChangesFile returns {state: ok, contents} for a snapshot commit, and {state: unavailable, reason: no-workspace} for a commit no snapshot reaches (e.g. 40 zeros)", async () => {
		writeFileSync(join(root, "new.txt"), "hello snapshot file\n");
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		const okRes = await readChangesFile(
			ws,
			runId,
			"repo",
			allScoped.to,
			"new.txt",
			[loc],
		);
		expect(okRes).toEqual({
			state: "ok",
			contents: "hello snapshot file\n",
		});

		const zeroRes = await readChangesFile(
			ws,
			runId,
			"repo",
			"0".repeat(40),
			"a.txt",
			[loc],
		);
		expect(zeroRes).toEqual({
			state: "unavailable",
			reason: "no-workspace",
		});
	});

	it("the user's repository gains no refs and its index file bytes are unchanged after snapshots and reverts", async () => {
		const refsBefore = git(["for-each-ref"]);
		const indexFile = git([
			"rev-parse",
			"--path-format=absolute",
			"--git-path",
			"index",
		]);
		const indexBytesBefore = readFileSync(indexFile);

		writeFileSync(join(root, "a.txt"), "modified for ref check\n");
		writeFileSync(join(root, "untracked.txt"), "untracked file\n");
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);
		await snapshotTurn(ws, runId, "end", 1, sig, [loc]);

		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");

		const allScoped = all.scoped as ScopedDiff;
		await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "untracked.txt" },
				expect: { "untracked.txt": allScoped.states["untracked.txt"] as string },
			},
			ctx,
		);

		const refsAfter = git(["for-each-ref"]);
		const indexBytesAfter = readFileSync(indexFile);

		expect(refsAfter).toBe(refsBefore);
		expect(indexBytesAfter.equals(indexBytesBefore)).toBe(true);
	});

	it("readScopedChanges returns empty repos when ws is null or layout is folder", async () => {
		const nullRes = await readScopedChanges(null, "all", undefined, ctx);
		expect(nullRes).toEqual({ repos: [] });

		const folderWs: RunWorkspace = {
			...ws,
			layout: "folder",
		};
		const folderRes = await readScopedChanges(folderWs, "all", undefined, ctx);
		expect(folderRes).toEqual({ repos: [] });
	});

	it("readScopedChanges with scope uncommitted after a commit inside worktree lists only uncommitted files", async () => {
		writeFileSync(join(root, "committed.txt"), "committed\n");
		git(["add", "committed.txt"]);
		git(["commit", "-q", "-m", "add committed.txt"]);

		writeFileSync(join(root, "uncommitted.txt"), "uncommitted\n");

		const res = await readScopedChanges(ws, "uncommitted", undefined, ctx);
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error("not ok");

		expect(repo.files.map((f) => f.path)).toEqual(["uncommitted.txt"]);
	});

	it("readScopedChanges with scope outside returns no-snapshot when no turn has ended", async () => {
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);

		const res = await readScopedChanges(ws, "outside", undefined, ctx);
		const repo = res.repos[0];
		expect(repo).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "no-snapshot",
		});
	});

	it("readScopedChanges returns state unavailable when repo directory is removed", async () => {
		const missingDir = join(loc, "removed-dir");
		const brokenWs: RunWorkspace = {
			...ws,
			repos: [
				{
					...ws.repos[0]!,
					dir: missingDir,
				},
			],
		};

		const res = await readScopedChanges(brokenWs, "all", undefined, ctx);
		const repo = res.repos[0];
		expect(repo).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "removed",
		});
	});

	it("snapshotTurn with aborted signal or null ws exits safely without writing refs", async () => {
		await expect(snapshotTurn(null, runId, "start", 1, sig, [loc])).resolves.toBeUndefined();

		const controller = new AbortController();
		controller.abort();
		await snapshotTurn(ws, runId, "start", 99, controller.signal, [loc]);

		const res = await readScopedChanges(ws, "turn", 99, ctx);
		expect(res.repos[0]?.state).toBe("unavailable");
	});

	it("readChangesFile handles unknown repo, unsafe path, absent file, empty file, binary file, and large file", async () => {
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const commit = (all.scoped as ScopedDiff).to;

		// Unknown repo name
		const badRepo = await readChangesFile(ws, runId, "nonexistent", commit, "a.txt", [loc]);
		expect(badRepo).toEqual({ state: "unavailable", reason: "no-workspace" });

		// Unsafe path
		const unsafe = await readChangesFile(ws, runId, "repo", commit, "../unsafe.txt", [loc]);
		expect(unsafe).toEqual({ state: "unavailable", reason: "no-workspace" });

		// Absent path at commit
		const absent = await readChangesFile(ws, runId, "repo", commit, "missing.txt", [loc]);
		expect(absent).toEqual({ state: "unavailable", reason: "absent" });

		// Empty file (size 0)
		writeFileSync(join(root, "empty.txt"), "");
		// "Now" snapshots coalesce for 2 s; a re-read after a write waits that out (hence 30 s).
		await new Promise((r) => setTimeout(r, 2100));
		const allWithEmpty = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allWithEmpty?.state !== "ok") throw new Error("not ok");
		const commitWithEmpty = (allWithEmpty.scoped as ScopedDiff).to;

		const emptyRes = await readChangesFile(ws, runId, "repo", commitWithEmpty, "empty.txt", [loc]);
		expect(emptyRes).toEqual({ state: "ok", contents: "" });

		// Binary file containing NUL byte
		writeFileSync(join(root, "binary.bin"), Buffer.from([0, 1, 2, 3]));
		await new Promise((r) => setTimeout(r, 2100));
		const allWithBinary = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allWithBinary?.state !== "ok") throw new Error("not ok");
		const commitWithBinary = (allWithBinary.scoped as ScopedDiff).to;

		const binRes = await readChangesFile(ws, runId, "repo", commitWithBinary, "binary.bin", [loc]);
		expect(binRes).toEqual({ state: "unavailable", reason: "binary" });

		// Large file > WORKTREE_FILE_MAX_BYTES (512 KB)
		const bigBuf = Buffer.alloc(512 * 1024 + 1, "x");
		writeFileSync(join(root, "big.txt"), bigBuf);
		// Must commit or stage to have git object for cat-file
		git(["add", "big.txt"]);
		git(["commit", "-q", "-m", "add big"]);
		const headCommit = git(["rev-parse", "HEAD"]);
		ws.repos[0]!.head = headCommit;

		await new Promise((r) => setTimeout(r, 2100));
		const allWithBig = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allWithBig?.state !== "ok") throw new Error("not ok");
		const commitWithBig = (allWithBig.scoped as ScopedDiff).to;

		const bigRes = await readChangesFile(ws, runId, "repo", commitWithBig, "big.txt", [loc]);
		expect(bigRes).toEqual({ state: "unavailable", reason: "too-large" });
	}, 30_000);

	it("revertChanges refuses null ws, unknown repo, unknown revert id and unknown turn seq without writing a revert ref", async () => {
		// Null ws
		const nullRes = await revertChanges(
			null,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: "",
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(nullRes).toEqual({ state: "refused", reason: "unavailable", paths: [], block: null });

		// Unknown repo
		const badRepoRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "nonexistent",
				scope: "all",
				from: "",
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(badRepoRes).toEqual({ state: "refused", reason: "unavailable", paths: [], block: null });

		// Undo of an unknown revert id
		const badUndoRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: "",
				target: { kind: "undo", revertId: "999999" },
				expect: {},
			},
			ctx,
		);
		expect(badUndoRes).toEqual({ state: "refused", reason: "no-snapshot", paths: [], block: null });

		// Turn undo for unknown seq
		const badTurnRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				from: "",
				target: { kind: "turn", seq: 999 },
				expect: {},
			},
			ctx,
		);
		expect(badTurnRes).toEqual({ state: "refused", reason: "no-snapshot", paths: [], block: null });

		const store = join(baseDir, "data", "data", "snapshots", runId, "0.git");
		expect(existsSync(store)).toBe(true);
		const refs = git(["--git-dir", store, "for-each-ref", "refs/pl/revert"]);
		expect(refs).toBe("");
	});

	it("revertChanges refuses a hunk revert on an added file with not-a-hunk", async () => {
		writeFileSync(join(root, "untracked-for-hunk.txt"), "hello new file\n");
		const allAdd = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allAdd?.state !== "ok") throw new Error("not ok");
		const allAddScoped = allAdd.scoped as ScopedDiff;

		const notAHunkRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allAddScoped.from,
				target: {
					kind: "hunk",
					path: "untracked-for-hunk.txt",
					header: "@@ -0,0 +1 @@",
				},
				expect: {
					"untracked-for-hunk.txt": allAddScoped.states["untracked-for-hunk.txt"] as string,
				},
			},
			ctx,
		);
		expect(notAHunkRes).toEqual({
			state: "refused",
			reason: "not-a-hunk",
			paths: ["untracked-for-hunk.txt"],
			block: null,
		});
	});

	it("revertChanges refuses a stale from commit and a hunk header that matches nothing with stale", async () => {
		const staleFromRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: "0".repeat(40),
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(staleFromRes).toEqual({
			state: "refused",
			reason: "stale",
			paths: ["a.txt"],
			block: null,
		});

		// Hunk revert whose header matches nothing -> stale
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		const allMod = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allMod?.state !== "ok") throw new Error("not ok");
		const allModScoped = allMod.scoped as ScopedDiff;

		const nonMatchingHunk = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allModScoped.from,
				target: {
					kind: "hunk",
					path: "a.txt",
					header: "@@ -999,0 +999,0 @@ non-existent",
				},
				expect: {
					"a.txt": allModScoped.states["a.txt"] as string,
				},
			},
			ctx,
		);
		expect(nonMatchingHunk).toEqual({
			state: "refused",
			reason: "stale",
			paths: ["a.txt"],
			block: null,
		});
	});

	it("readChangesPatch returns unavailable no-workspace for null workspace, unknown repo, unsafe path, unreachable from commit, unreachable to commit, and omitted roots", async () => {
		const q = { repo: "repo", from: "0".repeat(40), to: "0".repeat(40), path: "a.txt" };
		const nullRes = await readChangesPatch(null, runId, q, [loc]);
		expect(nullRes).toEqual({ state: "unavailable", reason: "no-workspace" });

		const unknownRepoRes = await readChangesPatch(
			ws,
			runId,
			{ ...q, repo: "unknown" },
			[loc],
		);
		expect(unknownRepoRes).toEqual({ state: "unavailable", reason: "no-workspace" });

		const unsafeRes = await readChangesPatch(
			ws,
			runId,
			{ ...q, path: "../secret.txt" },
			[loc],
		);
		expect(unsafeRes).toEqual({ state: "unavailable", reason: "no-workspace" });

		const unreachableFrom = await readChangesPatch(
			ws,
			runId,
			{ repo: "repo", from: "0".repeat(40), to: "0".repeat(40), path: "a.txt" },
			[loc],
		);
		expect(unreachableFrom).toEqual({ state: "unavailable", reason: "no-workspace" });

		writeFileSync(join(root, "a.txt"), "modified\n");
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const allScoped = all.scoped as ScopedDiff;

		const unreachableTo = await readChangesPatch(
			ws,
			runId,
			{ repo: "repo", from: allScoped.from, to: "0".repeat(40), path: "a.txt" },
			[loc],
		);
		expect(unreachableTo).toEqual({ state: "unavailable", reason: "no-workspace" });

		const omittedRoots = await readChangesPatch(ws, runId, {
			repo: "repo",
			from: allScoped.from,
			to: allScoped.to,
			path: "a.txt",
		});
		expect(omittedRoots).toEqual({ state: "unavailable", reason: "no-workspace" });
	});

	it("readChangesPatch returns ok with diff text and state for modified file, and marks deleted file absent", async () => {
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		const allMod = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allMod?.state !== "ok") throw new Error("not ok");
		const modScoped = allMod.scoped as ScopedDiff;

		const modRes = await readChangesPatch(
			ws,
			runId,
			{
				repo: "repo",
				from: modScoped.from,
				to: modScoped.to,
				path: "a.txt",
			},
			[loc],
		);
		expect(modRes.state).toBe("ok");
		if (modRes.state !== "ok") throw new Error("expected ok patch");
		expect(modRes.at).toBe(modScoped.states["a.txt"]);
		expect(modRes.patch).toContain("-one\n+ONE\n");

		rmSync(join(root, "a.txt"));
		// Now snapshots coalesce for 2 s; a re-read after a write waits that out.
		await new Promise((r) => setTimeout(r, 2100));
		const allDel = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (allDel?.state !== "ok") throw new Error("not ok");
		const delScoped = allDel.scoped as ScopedDiff;

		const delRes = await readChangesPatch(
			ws,
			runId,
			{
				repo: "repo",
				from: modScoped.from,
				to: delScoped.to,
				path: "a.txt",
			},
			[loc],
		);
		expect(delRes.state).toBe("ok");
		if (delRes.state !== "ok") throw new Error("expected ok patch");
		expect(delRes.at).toBe("absent");
		expect(delRes.patch).toContain("-one\n");
	}, 30_000);

	it("readScopedChanges returns too-large when total diff exceeds maximum bytes", async () => {
		for (let i = 0; i < 5; i++) {
			writeFileSync(join(root, `big${i}.txt`), `${"x".repeat(450 * 1024)}\n`);
		}

		const allRes = await readScopedChanges(ws, "all", undefined, ctx);
		const repo = allRes.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error("not ok");
		expect(repo.patch).toBeNull();
		expect(repo.omitted).toBe("too-large");
	});

	it("readChangesPatch returns too-large when file diff exceeds maximum bytes", async () => {
		const chunkA = `${"a".repeat(100)}\n`;
		const chunkB = `${"b".repeat(100)}\n`;
		writeFileSync(join(root, "huge.txt"), chunkA.repeat(25_000));
		git(["add", "huge.txt"]);
		git(["commit", "-q", "-m", "huge A"]);
		const fromCommit = git(["rev-parse", "HEAD"]);

		writeFileSync(join(root, "huge.txt"), chunkB.repeat(25_000));
		git(["add", "huge.txt"]);
		git(["commit", "-q", "-m", "huge B"]);
		const toCommit = git(["rev-parse", "HEAD"]);
		ws.repos[0]!.head = toCommit;

		const patchRes = await readChangesPatch(
			ws,
			runId,
			{
				repo: "repo",
				from: fromCommit,
				to: toCommit,
				path: "huge.txt",
			},
			[loc],
		);
		expect(patchRes).toEqual({
			state: "unavailable",
			reason: "too-large",
		});
	});

	it("readScopedChanges with patch none omits patch and states, returning omitted per-file", async () => {
		writeFileSync(join(root, "a.txt"), "modified\n");
		const res = await readScopedChanges(ws, "all", undefined, ctx, { patch: "none" });
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error("not ok");

		expect(repo.patch).toBeNull();
		expect(repo.omitted).toBe("per-file");
		const scoped = repo.scoped as ScopedDiff;
		expect(scoped.states).toEqual({});
	});

	it("readChangesFile handles null workspace and omitted roots", async () => {
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const commit = (all.scoped as ScopedDiff).to;

		const nullRes = await readChangesFile(
			null,
			runId,
			"repo",
			commit,
			"a.txt",
			[loc],
		);
		expect(nullRes).toEqual({ state: "unavailable", reason: "no-workspace" });

		const omittedRoots = await readChangesFile(
			ws,
			runId,
			"repo",
			commit,
			"a.txt",
		);
		expect(omittedRoots).toEqual({ state: "unavailable", reason: "no-workspace" });
	});

	it("reachable uses ref tip ancestry and caches reached commit results", async () => {
		const head = ws.repos[0]!.head;
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);

		const first = await readChangesFile(ws, runId, "repo", head, "a.txt", [loc]);
		expect(first).toEqual({
			state: "ok",
			contents: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		});

		const second = await readChangesFile(ws, runId, "repo", head, "a.txt", [loc]);
		expect(second).toEqual({
			state: "ok",
			contents: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		});
	});

	it("scope turn without turn identifier picks latest turn snapshot, and live turn resolves to now", async () => {
		const noTurn = await readScopedChanges(ws, "turn", undefined, ctx);
		expect(noTurn.repos[0]).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "no-snapshot",
		});

		await snapshotTurn(ws, runId, "start", 7, sig, [loc]);
		const liveRes = await readScopedChanges(ws, "turn", undefined, { ...ctx, running: true });
		const repo = liveRes.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error("not ok");

		const scoped = repo.scoped as ScopedDiff;
		expect(scoped.turn).toBe(7);
		expect(scoped.live).toBe(true);
	});

	it.each([
		["a stopped run", false, false, { state: "unavailable", repo: "repo", reason: "no-snapshot" }],
		["a running run whose last turn it is", true, false, { state: "ok", scoped: { turn: 7, live: true } }],
		["a running run whose later turn has started", true, true, { state: "unavailable", repo: "repo", reason: "no-snapshot" }],
	] as const)("a turn with a start snapshot and no end snapshot reads as %s", async (_name, running, laterTurn, want) => {
		await snapshotTurn(ws, runId, "start", 7, sig, [loc]);
		if (laterTurn) await snapshotTurn(ws, runId, "start", 8, sig, [loc]);
		const repo = (await readScopedChanges(ws, "turn", 7, { ...ctx, running })).repos[0];
		expect(repo).toMatchObject(want);
	});

	it("outside scope when turn ended but no files changed outside produces empty pathspec", async () => {
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);
		writeFileSync(join(root, "a.txt"), "turn one content\n");
		await snapshotTurn(ws, runId, "end", 1, sig, [loc]);
		await snapshotTurn(ws, runId, "start", 2, sig, [loc]);

		const res = await readScopedChanges(ws, "outside", undefined, ctx);
		const repo = res.repos[0];
		expect(repo?.state).toBe("ok");
		if (repo?.state !== "ok") throw new Error("not ok");

		expect(repo.files).toEqual([]);
		const scoped = repo.scoped as ScopedDiff;
		expect(scoped.outside).toEqual([]);
	});

	it("readScopedChanges returns unavailable not-a-workspace when core.sparseCheckout is configured", async () => {
		git(["config", "core.sparseCheckout", "true"]);
		const res = await readScopedChanges(ws, "all", undefined, ctx);
		expect(res.repos[0]).toEqual({
			state: "unavailable",
			repo: "repo",
			reason: "not-a-workspace",
		});
	});

	it("revertChanges refuses with blocked folder when workspace layout is folder", async () => {
		const folderWs: RunWorkspace = {
			...ws,
			layout: "folder",
		};
		const res = await revertChanges(
			folderWs,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: ws.repos[0]!.head,
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(res).toEqual({
			state: "refused",
			reason: "blocked",
			paths: [],
			block: "folder",
		});
	});

	it("revertChanges refuses with no-snapshot when target path has no changes or turn changed no files", async () => {
		await snapshotTurn(ws, runId, "start", 5, sig, [loc]);
		await snapshotTurn(ws, runId, "end", 5, sig, [loc]);

		const emptyTurnRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				from: "",
				target: { kind: "turn", seq: 5 },
				expect: {},
			},
			ctx,
		);
		expect(emptyTurnRes).toEqual({
			state: "refused",
			reason: "no-snapshot",
			paths: [],
			block: null,
		});

		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const allScoped = all.scoped as ScopedDiff;

		const unchangedFileRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(unchangedFileRes).toEqual({
			state: "refused",
			reason: "no-snapshot",
			paths: [],
			block: null,
		});
	});

	it("revertChanges refuses with linked when target path is skipped link", async () => {
		const outside = join(baseDir, "outside-linked");
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.txt"), "SECRET\n");
		linkSync(join(outside, "secret.txt"), join(root, "hard.txt"));

		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const allScoped = all.scoped as ScopedDiff;

		const res = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "hard.txt" },
				expect: {},
			},
			ctx,
		);
		expect(res).toEqual({
			state: "refused",
			reason: "linked",
			paths: ["hard.txt"],
			block: null,
		});
	});

	it("revertChanges refuses with not-a-hunk for invalid regular mode or mismatched file mode, and stale for omitted expect or missing diff hunks", async () => {
		writeFileSync(
			join(root, "a.txt"),
			"ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		const all = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
		if (all?.state !== "ok") throw new Error("not ok");
		const allScoped = all.scoped as ScopedDiff;

		const invalidModeRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: "@@ -1,4 +1,4 @@" },
				expect: { "a.txt": "invalid-mode-string" },
			},
			ctx,
		);
		expect(invalidModeRes).toEqual({
			state: "refused",
			reason: "not-a-hunk",
			paths: ["a.txt"],
			block: null,
		});

		const mismatchedModeRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: "@@ -1,4 +1,4 @@" },
				expect: {
					"a.txt": "100755 0123456789abcdef0123456789abcdef01234567",
				},
			},
			ctx,
		);
		expect(mismatchedModeRes).toEqual({
			state: "refused",
			reason: "not-a-hunk",
			paths: ["a.txt"],
			block: null,
		});

		const omittedExpectRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "file", path: "a.txt" },
				expect: {},
			},
			ctx,
		);
		expect(omittedExpectRes).toEqual({
			state: "refused",
			reason: "stale",
			paths: ["a.txt"],
			block: null,
		});

		writeFileSync(
			join(root, "a.txt"),
			"one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n",
		);
		// Coalesce wait so now commit has identical text to original from commit
		await new Promise((r) => setTimeout(r, 2100));
		const emptyDiffRes = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "all",
				from: allScoped.from,
				target: { kind: "hunk", path: "a.txt", header: "@@ -1,4 +1,4 @@" },
				expect: { "a.txt": allScoped.states["a.txt"] as string },
			},
			ctx,
		);
		expect(emptyDiffRes).toEqual({
			state: "refused",
			reason: "stale",
			paths: ["a.txt"],
			block: null,
		});
	}, 30_000);

	it("readScopedChanges with patch none evicts oldest between cache entries when capacity is exceeded and reloads cached summary from store file", async () => {
		const runId2 = "22222222-2222-4333-8444-555555555555";
		const root2 = join(loc, `pl-${runId2}`);
		mkdirSync(root2, { recursive: true });
		git(["init", "-q", "-b", "main"], root2);
		git(["config", "core.autocrlf", "false"], root2);
		writeFileSync(join(root2, "b.txt"), "hello\n");
		git(["add", "-A"], root2);
		git(["commit", "-q", "-m", "init"], root2);
		const head2 = git(["rev-parse", "HEAD"], root2);

		const ws2: RunWorkspace = {
			layout: "single",
			cwd: root2,
			repos: [
				{
					name: "repo",
					dir: root2,
					sourceKind: "folder",
					url: root2,
					subPath: null,
					connectionId: null,
					head: head2,
					branch: "main",
				},
			],
		};
		const ctx2 = { runId: runId2, running: false, canWrite: true, roots: [loc] };

		const resInit = await readScopedChanges(ws2, "all", undefined, ctx2, { patch: "none" });
		const initRepo = resInit.repos[0];
		if (initRepo?.state !== "ok") throw new Error("not ok");
		expect(initRepo.files).toEqual([]);
		const diskFile = join(baseDir, "data", "data", "snapshots", runId2, "0.git", "pl-between.json");
		const summary = JSON.parse(readFileSync(diskFile, "utf8")) as { key: string };
		const diskFiles = [{ path: "cached.txt", status: "added", additions: 1, deletions: 0 }];
		writeFileSync(diskFile, JSON.stringify({ key: summary.key, files: diskFiles }));
		const warm = await readScopedChanges(ws2, "all", undefined, ctx2, { patch: "none" });
		expect(warm.repos[0]).toMatchObject({ state: "ok", files: initRepo.files });

		const repo = ws.repos[0];
		if (!repo) throw new Error("missing repository fixture");
		const store = await openStore(runId, 0, repo, ctx.roots);
		const cacheFile = join(store.gitDir, "pl-between.json");
		const seqFile = join(root, "seq.txt");
		writeFileSync(seqFile, "step one\n");
		await readScopedChanges(ws, "all", undefined, ctx, { patch: "none" });
		const oldest = JSON.parse(readFileSync(cacheFile, "utf8")) as { key: string };

		writeFileSync(seqFile, "step one\nstep two\n");
		forgetNow(store);
		const finalRes = await readScopedChanges(ws, "all", undefined, ctx, { patch: "none" });
		const finalRepo = finalRes.repos[0];
		expect(finalRepo?.state).toBe("ok");
		if (finalRepo?.state !== "ok") throw new Error("not ok");
		expect(finalRepo.omitted).toBe("per-file");
		expect(finalRepo.files).toEqual([{ path: "seq.txt", status: "added", additions: 2, deletions: 0 }]);

		expect(existsSync(cacheFile)).toBe(true);

		const resReload = await readScopedChanges(ws2, "all", undefined, ctx2, { patch: "none" });
		const reloadRepo = resReload.repos[0];
		expect(reloadRepo?.state).toBe("ok");
		if (reloadRepo?.state !== "ok") throw new Error("not ok");
		expect(reloadRepo.files).toEqual(diskFiles);

		writeFileSync(cacheFile, JSON.stringify({ key: oldest.key, files: diskFiles }));
		writeFileSync(seqFile, "step one\n");
		forgetNow(store);
		const evicted = await readScopedChanges(ws, "all", undefined, ctx, { patch: "none" });
		expect(evicted.repos[0]).toMatchObject({ state: "ok", files: diskFiles });
	}, 60_000);

	describe("a turn revert on a multi-repo workspace", () => {
		const START = "one\ntwo\n";
		const EDITED = "ONE\ntwo\n";
		let alpha: string;
		let beta: string;
		let multi: RunWorkspace;
		let multiCtx: typeof ctx;

		beforeEach(async () => {
			const multiId = "33333333-2222-4333-8444-555555555555";
			const multiRoot = join(loc, `pl-${multiId}`);
			alpha = join(multiRoot, "alpha");
			beta = join(multiRoot, "beta");
			const repos = [
				{ name: "alpha", dir: alpha, file: "a.txt" },
				{ name: "beta", dir: beta, file: "b.txt" },
			].map((r) => {
				mkdirSync(r.dir, { recursive: true });
				git(["init", "-q", "-b", "main"], r.dir);
				git(["config", "core.autocrlf", "false"], r.dir);
				writeFileSync(join(r.dir, r.file), START);
				git(["add", "-A"], r.dir);
				git(["commit", "-q", "-m", "init"], r.dir);
				return {
					name: r.name,
					dir: r.dir,
					sourceKind: "folder" as const,
					url: r.dir,
					subPath: null,
					connectionId: null,
					head: git(["rev-parse", "HEAD"], r.dir),
					branch: "main",
				};
			});
			multi = { layout: "multi", cwd: multiRoot, repos };
			multiCtx = { runId: multiId, running: false, canWrite: true, roots: [loc] };
			await snapshotTurn(multi, multiId, "start", 10, sig, [loc]);
			writeFileSync(join(alpha, "a.txt"), EDITED);
			writeFileSync(join(beta, "b.txt"), EDITED);
			await snapshotTurn(multi, multiId, "end", 10, sig, [loc]);
		}, 60_000);

		const turnRevert = (repo: string, context: Parameters<typeof revertChanges>[2] = multiCtx) =>
			revertChanges(
				multi,
				{
					id: multiCtx.runId,
					repo,
					scope: "turn",
					from: "",
					target: { kind: "turn", seq: 10 },
					expect: {},
				},
				context,
			);

		const firstScope = async () => {
			const first = (await readScopedChanges(multi, "turn", 10, multiCtx)).repos[0];
			if (first?.state !== "ok" || !first.scoped) throw new Error("missing alpha scope");
			return first.scoped;
		};

		const restore = (revertId: string) =>
			revertChanges(
				multi,
				{
					id: multiCtx.runId,
					repo: "alpha",
					scope: "turn",
					from: "",
					target: { kind: "undo", revertId },
					expect: {},
				},
				multiCtx,
			);

		it("agent Undo exposes the group redo id on a fresh read until both edits are restored", async () => {
			const rev = await turnRevert("alpha", { ...multiCtx, agentUndo: true });
			if (rev.state !== "done") throw new Error(`turn refused: ${rev.reason}`);
			expect(typeof rev.revertId).toBe("string");
			expect((await firstScope()).redo).toBe(rev.revertId);
			expect((await firstScope()).undone).toBe(rev.revertId);
			expect((await restore(rev.revertId)).state).toBe("done");
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(EDITED);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe(EDITED);
			expect((await firstScope()).redo).toBeUndefined();
			expect((await firstScope()).undone).toBeUndefined();
		});

		it("an interrupted group blocks another turn undo until the original id restores alpha", async () => {
			const rev = await turnRevert("alpha");
			if (rev.state !== "done") throw new Error(`turn refused: ${rev.reason}`);
			writeFileSync(join(beta, "b.txt"), EDITED);
			const repo = multi.repos[0];
			if (!repo) throw new Error("missing alpha");
			const store = await openStore(multiCtx.runId, 0, repo, [loc]);
			const ref = `refs/pl/revert/${rev.revertId}`;
			const second = multi.repos[1];
			if (!second) throw new Error("missing beta");
			const betaStore = await openStore(multiCtx.runId, 1, second, [loc]);
			// Simulate exit after Alpha finished and before Beta wrote its first file.
			git(["--git-dir", store.gitDir, "update-ref", `${ref}/pending`, `${ref}/before`]);
			git(["--git-dir", betaStore.gitDir, "update-ref", "-d", `${ref}/after`]);
			const completion = (dir: string) => git(["--git-dir", dir, "for-each-ref", "--format=%(refname)", `${ref}/after`]);
			expect(completion(store.gitDir)).toBe(`${ref}/after`);
			expect(completion(betaStore.gitDir)).toBe("");
			expect((await readScopedChanges(multi, "turn", 10, multiCtx)).repos.map(r => r.repo)).toEqual(["alpha", "beta"]);
			expect((await firstScope()).interrupted).toEqual([rev.revertId]);
			expect(await turnRevert("alpha")).toMatchObject({
				state: "refused",
				reason: "interrupted",
			});
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(START);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe(EDITED);
			expect((await restore(rev.revertId)).state).toBe("done");
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(EDITED);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe(EDITED);
			expect((await firstScope()).interrupted).toEqual([]);
		});

		it("turn revert naming only the first repo restores the files of both repos", async () => {
			const res = await turnRevert("alpha");
			expect(res).toEqual({
				state: "done",
				revertId: expect.any(String),
				paths: ["alpha/a.txt", "beta/b.txt"],
				kept: [],
			});
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(START);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe(START);
		});

		it("undo with the returned revertId puts the edits of both repos back", async () => {
			const rev = await turnRevert("alpha");
			if (rev.state !== "done") throw new Error(`expected done, got ${JSON.stringify(rev)}`);
			const undo = await revertChanges(
				multi,
				{
					id: multiCtx.runId,
					repo: "alpha",
					scope: "turn",
					from: "",
					target: { kind: "undo", revertId: rev.revertId },
					expect: {},
				},
				multiCtx,
			);
			expect(undo).toEqual({
				state: "done",
				revertId: expect.any(String),
				paths: ["alpha/a.txt", "beta/b.txt"],
				kept: [],
			});
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(EDITED);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe(EDITED);
		});

		it("a conflict in the second repo is refused as beta/b.txt and leaves the first repo's edit in place", async () => {
			writeFileSync(join(beta, "b.txt"), "CHANGED_AFTER\ntwo\n");
			const res = await turnRevert("alpha");
			expect(res).toEqual({
				state: "refused",
				reason: "conflict",
				paths: ["beta/b.txt"],
				block: null,
			});
			expect(readFileSync(join(alpha, "a.txt"), "utf8")).toBe(EDITED);
			expect(readFileSync(join(beta, "b.txt"), "utf8")).toBe("CHANGED_AFTER\ntwo\n");
		});
	});

	describe("a turn revert on a multi-repo workspace when git fails or a path is filtered", () => {
		const START = "one\ntwo\n";
		const EDITED = "ONE\ntwo\n";
		let alpha: string;
		let beta: string;
		let multi: RunWorkspace;
		let multiCtx: typeof ctx;

		afterEach(() => {
			gitHook.before = null;
		});

		// alpha holds a.txt; beta holds b.txt and c.txt, so beta takes two writes after alpha's one.
		const setup = async (betaAttributes?: string) => {
			const multiId = "44444444-2222-4333-8444-555555555555";
			const multiRoot = join(loc, `pl-${multiId}`);
			alpha = join(multiRoot, "alpha");
			beta = join(multiRoot, "beta");
			const repos = [
				{ name: "alpha", dir: alpha, files: ["a.txt"] },
				{ name: "beta", dir: beta, files: ["b.txt", "c.txt"] },
			].map((r) => {
				mkdirSync(r.dir, { recursive: true });
				git(["init", "-q", "-b", "main"], r.dir);
				git(["config", "core.autocrlf", "false"], r.dir);
				for (const f of r.files) writeFileSync(join(r.dir, f), START);
				if (r.name === "beta" && betaAttributes)
					writeFileSync(join(r.dir, ".gitattributes"), betaAttributes);
				git(["add", "-A"], r.dir);
				git(["commit", "-q", "-m", "init"], r.dir);
				return {
					name: r.name,
					dir: r.dir,
					sourceKind: "folder" as const,
					url: r.dir,
					subPath: null,
					connectionId: null,
					head: git(["rev-parse", "HEAD"], r.dir),
					branch: "main",
				};
			});
			multi = { layout: "multi", cwd: multiRoot, repos };
			multiCtx = { runId: multiId, running: false, canWrite: true, roots: [loc] };
			await snapshotTurn(multi, multiId, "start", 10, sig, [loc]);
			for (const f of ["a.txt"]) writeFileSync(join(alpha, f), EDITED);
			for (const f of ["b.txt", "c.txt"]) writeFileSync(join(beta, f), EDITED);
			await snapshotTurn(multi, multiId, "end", 10, sig, [loc]);
		};

		const turnRevert = () =>
			revertChanges(
				multi,
				{
					id: multiCtx.runId,
					repo: "alpha",
					scope: "turn",
					from: "",
					target: { kind: "turn", seq: 10 },
					expect: {},
				},
				multiCtx,
			);

		const text = (repo: string, file: string) =>
			readFileSync(join(repo === "alpha" ? alpha : beta, file), "utf8");

		it.each(["journal", "rollback"] as const)("keeps the store locked until started %s work settles on sibling failure", async (phase) => {
			await setup();
			const repo = multi.repos[0];
			if (!repo) throw new Error("missing alpha");
			const store = await openStore(multiCtx.runId, 0, repo, [loc]);
			const order: string[] = [];
			let rollingBack = false;
			let calls = 0;
			let competitor: Promise<void> | undefined;
			gitHook.before = async (args) => {
				if (phase === "rollback" && args.includes("checkout-index") && args.at(-1) === "c.txt") {
					rollingBack = true;
					throw new Error("start rollback");
				}
				const journal = args.includes("update-ref") && args.at(-2)?.endsWith("/target");
				if (phase === "journal" ? !journal : !rollingBack || !args.includes("check-attr")) return;
				if (++calls === 2) throw new Error("sibling failed");
				if (calls !== 1) return;
				competitor = withStoreLock(store.gitDir, async () => { order.push("acquired"); });
				// Give an early rejection a full event-loop turn to release the lock.
				await new Promise<void>((done) => setImmediate(done));
				order.push("settled");
			};
			const outcome = await turnRevert().catch((e: Error) => e.message);
			await competitor;
			expect(order).toEqual(["settled", "acquired"]);
			expect(calls).toBe(2);
			expect(outcome).toEqual(phase === "journal" ? "sibling failed" : { state: "refused", reason: "interrupted", block: null, paths: [] });
		});

		it("a failed second write in beta, after alpha's file and beta's first file were written, rolls back all three files to the turn's end", async () => {
			await setup();
			const written: string[] = [];
			let failed = false;
			gitHook.before = (args, cwd) => {
				if (!args.includes("checkout-index") || !cwd) return;
				const path = args[args.length - 1] as string;
				if (!failed && cwd.endsWith("beta") && path === "c.txt") {
					failed = true;
					throw new Error("injected checkout-index failure");
				}
				if (!failed) written.push(`${cwd.endsWith("beta") ? "beta" : "alpha"}/${path}`);
			};

			await expect(turnRevert()).rejects.toThrow("injected checkout-index failure");

			expect(written).toEqual(["alpha/a.txt", "beta/b.txt"]);
			expect(text("alpha", "a.txt")).toBe(EDITED);
			expect(text("beta", "b.txt")).toBe(EDITED);
			expect(text("beta", "c.txt")).toBe(EDITED);
		});

		it("a filtered path in beta refuses the turn revert before any file of alpha is written", async () => {
			await setup("b.txt filter=pl-none\n");
			const writes: string[][] = [];
			gitHook.before = (args) => {
				if (args.includes("checkout-index")) writes.push(args);
			};

			const res = await turnRevert();

			expect(res).toEqual({
				state: "refused",
				reason: "conflict",
				paths: ["beta/b.txt"],
				block: null,
			});
			expect(writes).toEqual([]);
			expect(text("alpha", "a.txt")).toBe(EDITED);
			expect(text("beta", "b.txt")).toBe(EDITED);
			expect(text("beta", "c.txt")).toBe(EDITED);
		});

		it("a failed after-ref write never reports done and puts no revert id in the answer or the error", async () => {
			await setup();
			let failed = false;
			gitHook.before = (args) => {
				const at = args.indexOf("update-ref");
				if (failed || at < 0 || !String(args[at + 1]).endsWith("/after")) return;
				failed = true;
				throw new Error("injected after-ref failure");
			};

			const outcome = await turnRevert().then(
				(value) => ({ value }),
				(error: unknown) => ({ error }),
			);

			expect(failed).toBe(true);
			const shown =
				"error" in outcome
					? String((outcome.error as Error).message)
					: JSON.stringify(outcome.value);
			expect(shown).not.toContain("turn-");
			expect("value" in outcome ? outcome.value.state : "threw").not.toBe("done");
		});
	});

	it("the outside scope lists 700 files with long names, and no git call's arguments near Windows's 32k limit", async () => {
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);
		await snapshotTurn(ws, runId, "end", 1, sig, [loc]);
		const names = Array.from({ length: 700 }, (_, i) => `made-outside-the-turn-${"x".repeat(40)}-${1000 + i}.txt`);
		for (const n of names) writeFileSync(join(root, n), "x\n");
		let longest = 0;
		gitHook.before = (args) => {
			longest = Math.max(longest, args.join(" ").length);
		};

		const repo = (await readScopedChanges(ws, "outside", undefined, ctx)).repos[0];
		gitHook.before = null;

		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);
		expect(repo.files.map((f) => f.path)).toEqual(names);
		expect(longest).toBeLessThan(20_000);
	});

	it("a file the turn deleted is not in the outside scope when the user puts a folder in its place", async () => {
		await snapshotTurn(ws, runId, "start", 1, sig, [loc]);
		rmSync(join(root, "a.txt"));
		await snapshotTurn(ws, runId, "end", 1, sig, [loc]);
		mkdirSync(join(root, "a.txt"));
		writeFileSync(join(root, "a.txt", "child"), "by hand\n");

		const repo = (await readScopedChanges(ws, "outside", undefined, ctx)).repos[0];

		if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);
		expect(repo.files).toEqual([{ path: "a.txt/child", status: "added", additions: 1, deletions: 0 }]);
	});

	describe("files a clean filter rewrites", () => {
		const PLAIN = "plain secret\n";
		const pointer = (body: string) =>
			`version https://git-lfs.github.com/spec/v1\noid sha256:${createHash("sha256").update(body).digest("hex")}\nsize ${body.length}\n`;
		/** Whether the store itself or the repo behind it holds these exact bytes. */
		const holds = async (body: string) => {
			const oid = execFileSync("git", ["hash-object", "--stdin"], { cwd: root, input: body, encoding: "utf8" }).trim();
			const store = await openStore(runId, 0, ws.repos[0]!, [loc]);
			return store.git(["cat-file", "-e", oid]).then(
				() => true,
				() => false,
			);
		};
		const all = async () => {
			const repo = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
			if (repo?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(repo)}`);
			return repo;
		};
		const commit = () => {
			git(["commit", "-q", "-m", "filtered"]);
			ws.repos[0] = { ...ws.repos[0]!, head: git(["rev-parse", "HEAD"]) };
		};

		it("an encrypted file unchanged since checkout is not modified; edited or new ones are listed; their plain text is never stored", async () => {
			git(["config", "filter.Crypt.clean", "sed s/plain/cipher/"]);
			writeFileSync(join(root, ".gitattributes"), "*.key filter=Crypt\n");
			writeFileSync(join(root, "a.key"), PLAIN);
			git(["add", "-A"]);
			commit();
			expect(git(["show", "HEAD:a.key"])).toBe("cipher secret");

			expect((await all()).files).toEqual([]);
			expect(await holds(PLAIN)).toBe(false);

			forgetNow(await openStore(runId, 0, ws.repos[0]!, [loc]));
			writeFileSync(join(root, "a.key"), "plain secret, edited\n");
			writeFileSync(join(root, "new.key"), "plain and new\n");
			const after = await all();

			expect(after.files.map((f) => [f.path, f.status])).toEqual([
				["a.key", "modified"],
				["new.key", "added"],
			]);
			expect(after.patch).not.toContain("plain secret, edited");
			expect(after.patch).not.toContain("plain and new");
			expect([await holds("plain secret, edited\n"), await holds("plain and new\n")]).toEqual([false, false]);
		});

		it("a turn revert is refused, writing nothing, when the turn removed the attribute that filtered a file it changed", async () => {
			git(["config", "filter.Crypt.clean", "sed s/plain/cipher/"]);
			writeFileSync(join(root, ".gitattributes"), "*.key filter=Crypt\n");
			writeFileSync(join(root, "s.key"), PLAIN);
			git(["add", "-A"]);
			git(["commit", "-q", "-m", "crypt"]);
			writeFileSync(join(root, "s.key"), "plain, saved before the turn\n");
			await snapshotTurn(ws, runId, "start", 1, sig, [loc]);
			writeFileSync(join(root, ".gitattributes"), "\n");
			writeFileSync(join(root, "s.key"), "plain, by the agent\n");
			await snapshotTurn(ws, runId, "end", 1, sig, [loc]);
			const diff = (await readScopedChanges(ws, "turn", 1, ctx)).repos[0];
			if (diff?.state !== "ok" || !diff.scoped) throw new Error("expected an ok turn diff");

			const res = await revertChanges(
				ws,
				{ id: runId, repo: "repo", scope: "turn", turn: 1, from: diff.scoped.from, target: { kind: "turn", seq: 1 }, expect: {} },
				ctx,
			);

			expect(res).toEqual({ state: "refused", reason: "conflict", paths: ["s.key"], block: null });
			expect([".gitattributes", "s.key"].map((p) => readFileSync(join(root, p), "utf8"))).toEqual([
				"\n",
				"plain, by the agent\n",
			]);
		});

		it("a Git LFS file rewritten with the same bytes is not modified, and an edit shows as its new pointer", async () => {
			git(["config", "filter.lfs.clean", "false"]);
			git(["config", "filter.lfs.process", ""]);
			const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: pointer("big one"), encoding: "utf8" }).trim();
			writeFileSync(join(root, ".gitattributes"), "*.bin filter=lfs\n");
			git(["add", ".gitattributes"]);
			git(["update-index", "--add", "--cacheinfo", `100644,${oid},big.bin`]);
			commit();
			writeFileSync(join(root, "big.bin"), "big one");

			expect((await all()).files).toEqual([]);

			forgetNow(await openStore(runId, 0, ws.repos[0]!, [loc]));
			writeFileSync(join(root, "big.bin"), "big two");
			const after = await all();

			expect(after.files).toEqual([{ path: "big.bin", status: "modified", additions: 1, deletions: 1 }]);
			const file = await readChangesFile(ws, runId, "repo", after.scoped!.to, "big.bin", [loc]);
			expect(file).toEqual({ state: "ok", contents: pointer("big two") });
			expect(await holds("big two")).toBe(false);
		});
	});
});
