// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Real-git tests for edit-and-rewind's file operations (#1193): rewind, undo, restore of an
 * interrupted operation, and the write-time checks, on a temp repo with turn snapshots.
 */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { REWIND_PATHS_MAX, type RunWorkspace } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	openStore,
	statesAt,
	storeGit,
	takeSnapshot,
	withStoreLock,
} from "./worktree-snapshots.js";
import {
	interruptedWritten,
	markOp,
	markStoreOp,
	type NamedPaths,
	previewRestoreFiles,
	previewRewindFiles,
	type RepoOpResult,
	readScopedChanges,
	restoreFiles,
	revertChanges,
	rewindFiles,
	type ScopeContext,
	snapshotNow,
	snapshotTurn,
	storeOps,
	undoRewindFiles,
	writeStates,
} from "./worktree-scopes.js";

/** Runs before each lstat the code under test makes, so a test can act at a check. */
const fsHooks = vi.hoisted(() => ({
	lstat: null as ((path: string) => void) | null,
	/** Every file call on a path that holds `pl-outside-name`; the call is answered here and never made. */
	outside: [] as string[],
	watch<T extends object>(fs: T, names: readonly (keyof T)[]): T {
		const watched = names.map((name) => {
			const real = fs[name] as (...a: unknown[]) => unknown;
			const call = (...a: unknown[]) => {
				if (!String(a[0]).includes("pl-outside-name")) return real(...a);
				this.outside.push(`${String(name)} ${String(a[0])}`);
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			};
			return [name, Object.assign(call, real)] as const;
		});
		return { ...fs, ...Object.fromEntries(watched) };
	},
}));
vi.mock("node:fs", async (importOriginal) =>
	fsHooks.watch(await importOriginal<typeof import("node:fs")>(), [
		"existsSync",
		"lstatSync",
		"openSync",
		"readFileSync",
		"realpathSync",
		"statSync",
	]),
);
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = fsHooks.watch(await importOriginal<typeof import("node:fs/promises")>(), [
		"access",
		"lstat",
		"open",
		"readFile",
		"realpath",
		"stat",
	]);
	const lstat = (...a: Parameters<typeof fs.lstat>) => {
		fsHooks.lstat?.(String(a[0]));
		return fs.lstat(...a);
	};
	return { ...fs, unlink: vi.fn(fs.unlink), lstat };
});

vi.setConfig({ testTimeout: 50_000 }); // slowest test 16448 ms; 3x, rounded up to the second, at least 5 s (#1154)

const A0 = "one\ntwo\nthree\n";
const A1 = "one\nTWO by the agent\nthree\n";
const A2 = "one\nTWO again, by the replacement turn\nthree\n";
const NEW = "written by the agent\n";
const R0 = "# repo\n";
const R1 = "# repo\n\nEdited by hand.\n";
const MESSAGE_SEQ = 1;
const TURN_SEQ = 2;

/** A directory link a test can make: a junction needs no privilege on Windows. */
const dirLink = (target: string, at: string) =>
	symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");

describe("rewind, undo and restore of a thread's files (#1193)", () => {
	let baseDir: string;
	let loc: string;
	let root: string;
	let runId: string;
	let ws: RunWorkspace;
	let ctx: ScopeContext;
	const sig = new AbortController().signal;

	const git = (args: string[], cwd = root) =>
		execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
			cwd,
			encoding: "utf8",
		}).trim();
	const read = (p: string) =>
		existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : null;
	const store = () => openStore(runId, 0, ws.repos[0] as RunWorkspace["repos"][number], [loc]);
	const turn = async (seq: number, work: () => void) => {
		await snapshotTurn(ws, runId, "start", seq, sig, [loc]);
		work();
		await snapshotTurn(ws, runId, "end", seq, sig, [loc]);
	};
	const okPreview = async (named: readonly NamedPaths[]) => {
		const [p] = await previewRewindFiles(ws, MESSAGE_SEQ, named, ctx);
		if (p?.state !== "ok") throw new Error(`expected an ok preview, got ${JSON.stringify(p)}`);
		return p;
	};
	const done = (r: RepoOpResult) => {
		if (r.state !== "done") throw new Error(`expected done, got ${JSON.stringify(r)}`);
		return r;
	};
	/** The agent's turn: it edits a.txt and creates agent.txt, naming both in its tool calls. */
	const agentTurn = () =>
		turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			writeFileSync(join(root, "agent.txt"), NEW);
		});
	const NAMED: NamedPaths[] = [{ seq: TURN_SEQ + 1, paths: ["a.txt", "agent.txt"] }];
	const rewind = async (o: { include?: string[] } = {}) => {
		const p = await okPreview(NAMED);
		const op = randomUUID();
		const r = await rewindFiles(ws, "repo", ctx, {
			op,
			rewindId: randomUUID(),
			fromSeq: MESSAGE_SEQ,
			named: NAMED,
			include: new Set(o.include ?? []),
			expect: { head: p.head, tree: p.tree },
		});
		return { op, r };
	};

	let restoreHome: () => void;

	beforeEach(() => {
		baseDir = mkdtempSync(join(tmpdir(), "pl-rewind-spec-"));
		restoreHome = openTestHome(join(baseDir, "data")).restore;
		runId = "11111111-2222-4333-8444-666666666666";
		loc = join(baseDir, "wt");
		root = join(loc, `pl-${runId}`);
		mkdirSync(root, { recursive: true });
		git(["init", "-q", "-b", "main"]);
		git(["config", "core.autocrlf", "false"]);
		writeFileSync(join(root, "a.txt"), A0);
		writeFileSync(join(root, "README.md"), R0);
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "init"]);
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
					head: git(["rev-parse", "HEAD"]),
					branch: "main",
				},
			],
		};
		ctx = { runId, running: false, canWrite: true, roots: [loc] };
	});

	afterEach(() => {
		restoreHome();
		fsHooks.lstat = null;
		fsHooks.outside.length = 0;
		rmSync(baseDir, { recursive: true, force: true });
	});

	it("preview lists the agent's two files to set back, keeps the user's README edit as yours, counts 0 commits, and writes nothing", async () => {
		await agentTurn();
		writeFileSync(join(root, "README.md"), R1);

		const p = await okPreview(NAMED);

		expect(p.revert.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
			{ path: "a.txt", status: "modified" },
			{ path: "agent.txt", status: "added" },
		]);
		expect(p.kept).toEqual([{ path: "README.md", why: "yours" }]);
		expect(p.duringTurn).toEqual([]);
		expect(p.commits).toBe(0);
		expect([read("a.txt"), read("agent.txt"), read("README.md")]).toEqual([A1, NEW, R1]);
	});

	it("rewind sets a.txt back to its content at the message, deletes the agent's new file, and keeps the README the user saved since", async () => {
		await agentTurn();
		writeFileSync(join(root, "README.md"), R1);

		const { op, r } = await rewind();

		const d = done(r);
		expect(d.op).toBe(op);
		expect(d.reverted.toSorted()).toEqual(["a.txt", "agent.txt"]);
		expect(d.kept).toEqual([{ path: "README.md", why: "yours" }]);
		expect([read("a.txt"), read("agent.txt"), read("README.md")]).toEqual([A0, null, R1]);
	});

	it("a path named by an earlier turn but changed unnamed by the last turn that changed it is kept as during-turn", async () => {
		await agentTurn();
		await turn(TURN_SEQ + 2, () => writeFileSync(join(root, "a.txt"), A2));

		const p = await okPreview(NAMED);

		expect(p.duringTurn).toEqual(["a.txt"]);
		expect(p.revert).toEqual([{ path: "agent.txt", status: "added" }]);
	});

	it("a path a tool named through the worktree's folder as recorded, behind a link, counts as named, as macOS's /var to /private/var", async () => {
		const via = join(baseDir, "via");
		dirLink(baseDir, via);
		loc = join(via, "wt");
		ctx = { ...ctx, roots: [loc] };
		const linked = join(loc, `pl-${runId}`);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), dir: linked };
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			rmSync(join(root, "README.md"));
		});
		const p = await okPreview([
			{ seq: TURN_SEQ, paths: [join(linked, "a.txt"), join(linked, "README.md")] },
		]);
		expect(p.duringTurn).toEqual([]);
		expect(p.revert).toEqual([
			{ path: "README.md", status: "deleted" },
			{ path: "a.txt", status: "modified" },
		]);
	});

	it("a path a tool named outside the worktree is left out as text, with no file call on it", async () => {
		await agentTurn();
		const outside = [
			"\\\\pl-outside-name\\share\\a.txt",
			"//pl-outside-name/share/a.txt",
			"\\\\?\\UNC\\pl-outside-name\\share\\a.txt",
			join(baseDir, "pl-outside-name", "a.txt"),
		];

		const p = await okPreview([{ seq: TURN_SEQ + 1, paths: [...outside, "agent.txt"] }]);

		expect(fsHooks.outside).toEqual([]);
		expect([p.revert, p.duringTurn]).toEqual([[{ path: "agent.txt", status: "added" }], ["a.txt"]]);
	});

	it("a path a turn changed but no tool call named is kept as during-turn, and set back only when included", async () => {
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			writeFileSync(join(root, "build.log.txt"), "generated\n");
		});
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: [join(root, "a.txt")] }];
		const p = await okPreview(named);
		expect(p.duringTurn).toEqual(["build.log.txt"]);
		expect(p.revert).toEqual([{ path: "a.txt", status: "modified" }]);

		const kept = done(
			await rewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named,
				include: new Set(),
				expect: { head: p.head, tree: p.tree },
			}),
		);
		expect(kept.reverted).toEqual(["a.txt"]);
		expect(kept.kept).toEqual([{ path: "build.log.txt", why: "during-turn" }]);
		expect(read("build.log.txt")).toBe("generated\n");

		const again = await okPreview(named);
		expect(again.duringTurn).toEqual(["build.log.txt"]);
		const included = done(
			await rewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named,
				include: new Set(["build.log.txt"]),
				expect: { head: again.head, tree: again.tree },
			}),
		);
		expect(included.reverted).toEqual(["build.log.txt"]);
		expect(read("build.log.txt")).toBe(null);
	});

	it("undo restores every file the rewind wrote to its pre-rewind bytes exactly (LF)", async () => {
		await agentTurn();
		writeFileSync(join(root, "README.md"), R1);
		const before = ["a.txt", "agent.txt", "README.md"].map((p) => readFileSync(join(root, p)));
		const { op } = await rewind();

		const u = done(
			await undoRewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				rewindId: randomUUID(),
				afterSeq: 100,
			}),
		);

		expect(u.reverted.toSorted()).toEqual(["a.txt", "agent.txt"]);
		expect(u.kept).toEqual([]);
		const after = ["a.txt", "agent.txt", "README.md"].map((p) => readFileSync(join(root, p)));
		expect(after.map((b, i) => b.equals(before[i] as Buffer))).toEqual([true, true, true]);
	});

	it("undo after a replacement turn rewrote a.txt still restores the rewind's backup (R5)", async () => {
		await agentTurn();
		const { op } = await rewind();
		await turn(101, () => writeFileSync(join(root, "a.txt"), A2));

		const u = done(
			await undoRewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				rewindId: randomUUID(),
				afterSeq: 100,
			}),
		);

		expect(u.reverted.toSorted()).toEqual(["a.txt", "agent.txt"]);
		expect([read("a.txt"), read("agent.txt")]).toEqual([A1, NEW]);
	});

	it("undo keeps a file the user saved before a replacement turn changed it again as both, and leaves its bytes", async () => {
		await agentTurn();
		const { op } = await rewind();
		writeFileSync(join(root, "a.txt"), "the user's save\n");
		await turn(101, () => writeFileSync(join(root, "a.txt"), A2));

		const u = done(
			await undoRewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				rewindId: randomUUID(),
				afterSeq: 100,
			}),
		);

		expect(u.reverted).toEqual(["agent.txt"]);
		expect(u.kept).toEqual([{ path: "a.txt", why: "both" }]);
		expect([read("a.txt"), read("agent.txt")]).toEqual([A2, NEW]);
	});

	it("undo keeps a file the user saved after the rewind as yours and leaves its bytes", async () => {
		await agentTurn();
		const { op } = await rewind();
		writeFileSync(join(root, "a.txt"), "the user's own fix\n");

		const u = done(
			await undoRewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				rewindId: randomUUID(),
				afterSeq: 100,
			}),
		);

		expect(u.reverted).toEqual(["agent.txt"]);
		expect(u.kept).toEqual([{ path: "a.txt", why: "yours" }]);
		expect(read("a.txt")).toBe("the user's own fix\n");
	});

	it("a stale preview is refused with stale before any write, leaving only the meta and backup refs", async () => {
		await agentTurn();
		const p = await okPreview(NAMED);
		writeFileSync(join(root, "README.md"), R1);
		const op = randomUUID();

		const r = await rewindFiles(ws, "repo", ctx, {
			op,
			rewindId: randomUUID(),
			fromSeq: MESSAGE_SEQ,
			named: NAMED,
			include: new Set(),
			expect: { head: p.head, tree: p.tree },
		});

		expect(r).toEqual({ state: "refused", repo: "repo", reason: "stale", paths: [] });
		expect([read("a.txt"), read("agent.txt")]).toEqual([A1, NEW]);
		const ops = await storeOps((await store()).gitDir);
		expect([...(ops.get(op)?.refs ?? [])].toSorted()).toEqual(["backup", "meta"]);
	});

	it("an operation interrupted after its meta ref is listed by its store with kind, rewind id, repo and place among the turns, and names no written path", async () => {
		await agentTurn();
		const p = await okPreview(NAMED);
		writeFileSync(join(root, "README.md"), R1);
		const op = randomUUID();
		const rewindId = randomUUID();
		await rewindFiles(ws, "repo", ctx, {
			op,
			rewindId,
			fromSeq: MESSAGE_SEQ,
			named: NAMED,
			include: new Set(),
			expect: { head: p.head, tree: p.tree },
		});
		const { gitDir } = await store();

		const found = (await storeOps(gitDir)).get(op);
		expect(found?.meta).toEqual({
			kind: "rewind",
			rewindId,
			thread: runId,
			repo: "repo",
			afterTurn: TURN_SEQ,
			order: 0,
		});
		await markStoreOp(gitDir, op, "interrupted");
		expect([...((await storeOps(gitDir)).get(op)?.refs ?? [])].toSorted()).toEqual([
			"backup",
			"interrupted",
			"meta",
		]);
		expect(await interruptedWritten(gitDir, op, await snapshotNow(ws, "repo", ctx))).toEqual([]);
	});

	it("an operation interrupted mid-write names only the path it wrote, and Restore puts that path's backup back", async () => {
		await agentTurn();
		const { op } = await rewind();
		const { gitDir } = await store();
		// The crash point: a.txt written, agent.txt not yet; no receipt or after.
		writeFileSync(join(root, "agent.txt"), NEW);
		await storeGit(gitDir, ["update-ref", "-d", `refs/pl/op/${op}/receipt`]);
		await storeGit(gitDir, ["update-ref", "-d", `refs/pl/op/${op}/after`]);
		expect([...((await storeOps(gitDir)).get(op)?.refs ?? [])].toSorted()).toEqual([
			"backup",
			"meta",
			"target",
		]);

		const written = await interruptedWritten(gitDir, op, await snapshotNow(ws, "repo", ctx));
		expect(written).toEqual(["a.txt"]);

		const plan = await previewRestoreFiles(ws, "repo", ctx, op);
		if (typeof plan === "string") throw new Error(`expected a plan, got ${plan}`);
		expect(plan.overwrite).toEqual(["a.txt"]);
		expect([plan.created, plan.damaged]).toEqual([[], []]);
		const r = done(
			await restoreFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				expect: { head: plan.head, tree: plan.tree },
				include: new Set(),
			}),
		);
		expect(r.reverted).toEqual(["a.txt"]);
		expect(r.kept).toEqual([]);
		expect([read("a.txt"), read("agent.txt")]).toEqual([A1, NEW]);
	});

	it("Restore lists a file edited since the interruption as damaged and leaves it unless ticked", async () => {
		await agentTurn();
		const { op } = await rewind();
		writeFileSync(join(root, "a.txt"), "edited after the crash\n");

		const plan = await previewRestoreFiles(ws, "repo", ctx, op);
		if (typeof plan === "string") throw new Error(`expected a plan, got ${plan}`);
		expect([plan.overwrite, plan.damaged]).toEqual([["agent.txt"], ["a.txt"]]);
		const r = done(
			await restoreFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				expect: { head: plan.head, tree: plan.tree },
				include: new Set(),
			}),
		);

		expect(r.reverted).toEqual(["agent.txt"]);
		expect(r.kept).toEqual([{ path: "a.txt", why: "damaged" }]);
		expect([read("a.txt"), read("agent.txt")]).toEqual(["edited after the crash\n", NEW]);
	});

	it("Restore writes a damaged file's backup back when the user ticks it", async () => {
		await agentTurn();
		const { op } = await rewind();
		writeFileSync(join(root, "a.txt"), "edited after the crash\n");

		const plan = await previewRestoreFiles(ws, "repo", ctx, op);
		if (typeof plan === "string") throw new Error(`expected a plan, got ${plan}`);
		expect(plan.damaged).toEqual(["a.txt"]);
		const r = done(
			await restoreFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: op,
				expect: { head: plan.head, tree: plan.tree },
				include: new Set(["a.txt"]),
			}),
		);

		expect(r.reverted.toSorted()).toEqual(["a.txt", "agent.txt"]);
		expect(r.kept).toEqual([]);
		expect([read("a.txt"), read("agent.txt")]).toEqual([A1, NEW]);
	});

	it("a path whose attributes set a filter or ident is kept as filtered and never written", async () => {
		writeFileSync(join(root, ".gitattributes"), "f.txt filter=pl-none\ni.txt ident\n");
		writeFileSync(join(root, "f.txt"), "f0\n");
		writeFileSync(join(root, "i.txt"), "i0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "attributes"]);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]) };
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: ["a.txt", "f.txt", "i.txt"] }];
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			writeFileSync(join(root, "f.txt"), "f1\n");
			writeFileSync(join(root, "i.txt"), "i1\n");
		});
		const p = await okPreview(named);

		const r = done(
			await rewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named,
				include: new Set(),
				expect: { head: p.head, tree: p.tree },
			}),
		);

		expect(r.reverted).toEqual(["a.txt"]);
		expect(r.kept.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
			{ path: "f.txt", why: "filtered" },
			{ path: "i.txt", why: "filtered" },
		]);
		expect([read("a.txt"), read("f.txt"), read("i.txt")]).toEqual([A0, "f1\n", "i1\n"]);
	});

	it("a file saved after the backup is kept as changed-while-rewinding and not overwritten", async () => {
		await agentTurn();
		const s = await store();
		const result = await withStoreLock(s.gitDir, async () => {
			const backup = await takeSnapshot(s);
			const states = await statesAt(s, backup.commit, ["a.txt"]);
			const target = await statesAt(s, ws.repos[0]?.head as string, ["a.txt"]);
			writeFileSync(join(root, "a.txt"), "saved during the rewind\n");
			return writeStates(s, { base: backup.commit, sources: [], targets: target, backup: states });
		});

		expect(result).toEqual({
			receipt: [],
			kept: [{ path: "a.txt", why: "changed-while-rewinding" }],
			linked: null,
		});
		expect(read("a.txt")).toBe("saved during the rewind\n");
	});

	it("a folder replaced by a link after the backup stops the writes, sets back what was written, and writes nothing through the link (R17)", async () => {
		mkdirSync(join(root, "sub"));
		writeFileSync(join(root, "sub", "f.txt"), "s0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "sub"]);
		const outside = join(baseDir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "f.txt"), "OUTSIDE\n");
		writeFileSync(join(root, "a.txt"), A1);
		const s = await store();
		const result = await withStoreLock(s.gitDir, async () => {
			const backup = await takeSnapshot(s);
			const paths = ["a.txt", "sub/f.txt"];
			const states = await statesAt(s, backup.commit, paths);
			const a0 = (await statesAt(s, git(["rev-parse", "HEAD"]), ["a.txt"])).get("a.txt") as string;
			const target = new Map(paths.map((p) => [p, a0]));
			rmSync(join(root, "sub"), { recursive: true });
			dirLink(outside, join(root, "sub"));
			return writeStates(s, { base: backup.commit, sources: [], targets: target, backup: states });
		});

		expect(result).toEqual({ receipt: [], kept: [], linked: "sub/f.txt" });
		expect(read("a.txt")).toBe(A1);
		expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("OUTSIDE\n");
	});

	it("a save made after a write and before a link stops the writes is kept, not rolled back over", async () => {
		mkdirSync(join(root, "sub"));
		writeFileSync(join(root, "sub", "f.txt"), "s0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "sub"]);
		const outside = join(baseDir, "outside");
		mkdirSync(outside);
		writeFileSync(join(root, "a.txt"), A1);
		const s = await store();
		const result = await withStoreLock(s.gitDir, async () => {
			const backup = await takeSnapshot(s);
			const paths = ["a.txt", "sub/f.txt"];
			const states = await statesAt(s, backup.commit, paths);
			const a0 = (await statesAt(s, git(["rev-parse", "HEAD"]), ["a.txt"])).get("a.txt") as string;
			const racing: typeof s = {
				...s,
				git: async (args, o) => {
					const out = await s.git(args, o);
					if (args[0] === "checkout-index" && args.at(-1) === "a.txt") {
						writeFileSync(join(root, "a.txt"), "saved meanwhile\n");
						rmSync(join(root, "sub"), { recursive: true });
						dirLink(outside, join(root, "sub"));
					}
					return out;
				},
			};
			return writeStates(racing, {
				base: backup.commit,
				sources: [],
				targets: new Map(paths.map((p) => [p, a0])),
				backup: states,
			});
		});

		expect(result).toEqual({
			receipt: [],
			kept: [{ path: "a.txt", why: "changed-while-rewinding" }],
			linked: "sub/f.txt",
		});
		expect(read("a.txt")).toBe("saved meanwhile\n");
	});

	it("a save made while a path's own bytes are read is kept, not written over", async () => {
		const own = join(baseDir, "own");
		writeFileSync(own, read("a.txt") ?? "");
		writeFileSync(join(root, "a.txt"), A1);
		const s = await store();
		const result = await withStoreLock(s.gitDir, async () => {
			const backup = await takeSnapshot(s);
			const states = await statesAt(s, backup.commit, ["a.txt"]);
			const target = await statesAt(s, ws.repos[0]?.head as string, ["a.txt"]);
			return writeStates(s, {
				base: backup.commit,
				sources: [],
				targets: target,
				backup: states,
				exact: () => {
					writeFileSync(join(root, "a.txt"), "saved meanwhile\n");
					return own;
				},
			});
		});

		expect(result).toEqual({
			receipt: [],
			kept: [{ path: "a.txt", why: "changed-while-rewinding" }],
			linked: null,
		});
		expect(read("a.txt")).toBe("saved meanwhile\n");
	});

	it("an attribute check git cannot run stops the writes before any file is written", async () => {
		writeFileSync(join(root, "a.txt"), A1);
		const s = await store();
		const run = withStoreLock(s.gitDir, async () => {
			const backup = await takeSnapshot(s);
			const states = await statesAt(s, backup.commit, ["a.txt"]);
			const target = await statesAt(s, ws.repos[0]?.head as string, ["a.txt"]);
			const failing: typeof s = {
				...s,
				git: (args, o) =>
					args[0] === "check-attr" ? Promise.reject(new Error("spawn E2BIG")) : s.git(args, o),
			};
			return writeStates(failing, { base: backup.commit, sources: [], targets: target, backup: states });
		});

		await expect(run).rejects.toThrow("spawn E2BIG");
		expect(read("a.txt")).toBe(A1);
	});

	it("a delete the filesystem refuses stops the writes and leaves the operation recoverable, not recorded as written", async () => {
		await agentTurn();
		const p = await okPreview(NAMED);
		const op = randomUUID();
		vi.mocked(unlink).mockRejectedValueOnce(
			Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
		);

		await expect(
			rewindFiles(ws, "repo", ctx, {
				op,
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named: NAMED,
				include: new Set(),
				expect: { head: p.head, tree: p.tree },
			}),
		).rejects.toThrow("EACCES");

		expect(read("agent.txt")).toBe(NEW);
		const { gitDir } = await store();
		expect([...((await storeOps(gitDir)).get(op)?.refs ?? [])].toSorted()).toEqual([
			"backup",
			"meta",
			"target",
		]);
	});

	/** Two named files the agent's turn changed: `first` is written before `sub/f.txt`'s link check. */
	const twoFiles = async (first: string) => {
		mkdirSync(join(root, "sub"));
		mkdirSync(join(root, dirname(first)), { recursive: true });
		writeFileSync(join(root, first), "x0\n");
		writeFileSync(join(root, "sub", "f.txt"), "s0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "two"]);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]) };
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: [first, "sub/f.txt"] }];
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, first), "x1\n");
			writeFileSync(join(root, "sub", "f.txt"), "s1\n");
		});
		return { named, preview: await okPreview(named) };
	};
	/** Runs `swap` once, when the writer checks `sub` after it has set `first` back. */
	const onSubCheckAfter = (first: string, swap: () => void) => {
		let fired = false;
		fsHooks.lstat = (p) => {
			const at = p.replaceAll("\\", "/");
			if (!fired && at.endsWith(`/pl-${runId}/sub`) && read(first) === "x0\n") {
				fired = true;
				swap();
			}
		};
	};

	it("a link refusal reports the file its rollback left as the user saved it, and keeps that save", async () => {
		const { named, preview } = await twoFiles("a/x.txt");
		const outside = join(baseDir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "f.txt"), "OUTSIDE\n");
		onSubCheckAfter("a/x.txt", () => {
			writeFileSync(join(root, "a", "x.txt"), "saved meanwhile\n");
			rmSync(join(root, "sub"), { recursive: true });
			dirLink(outside, join(root, "sub"));
		});

		const r = await rewindFiles(ws, "repo", ctx, {
			op: randomUUID(),
			rewindId: randomUUID(),
			fromSeq: MESSAGE_SEQ,
			named,
			include: new Set(),
			expect: { head: preview.head, tree: preview.tree },
		});

		expect(r).toEqual({
			state: "refused",
			repo: "repo",
			reason: "linked",
			paths: ["sub/f.txt"],
			kept: [{ path: "a/x.txt", why: "changed-while-rewinding" }],
		});
		expect(read("a/x.txt")).toBe("saved meanwhile\n");
		expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("OUTSIDE\n");
	});

	it("a turn revert's link refusal reports the file its rollback left as the user saved it, and keeps that save", async () => {
		await twoFiles("a/x.txt");
		const scoped = (await readScopedChanges(ws, "turn", TURN_SEQ, ctx)).repos[0];
		if (scoped?.state !== "ok" || !scoped.scoped) throw new Error("expected the turn's scoped diff");
		const outside = join(baseDir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "f.txt"), "OUTSIDE\n");
		onSubCheckAfter("a/x.txt", () => {
			writeFileSync(join(root, "a", "x.txt"), "saved meanwhile\n");
			rmSync(join(root, "sub"), { recursive: true });
			dirLink(outside, join(root, "sub"));
		});

		const r = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				turn: TURN_SEQ,
				from: scoped.scoped.from,
				target: { kind: "turn", seq: TURN_SEQ },
				expect: {},
			},
			ctx,
		);

		expect(r).toEqual({
			state: "refused",
			reason: "linked",
			paths: ["sub/f.txt"],
			block: null,
			kept: [{ path: "a/x.txt", why: "changed-while-rewinding" }],
		});
		expect(read("a/x.txt")).toBe("saved meanwhile\n");
		expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("OUTSIDE\n");
	});

	it("a written file whose folder also became a link stops the rollback with an error and leaves the operation recoverable", async () => {
		const { named, preview } = await twoFiles("d/x.txt");
		const outside = join(baseDir, "outside");
		const outsideD = join(baseDir, "outside-d");
		mkdirSync(outside);
		mkdirSync(outsideD);
		writeFileSync(join(outside, "f.txt"), "OUTSIDE\n");
		writeFileSync(join(outsideD, "x.txt"), "OUT\n");
		onSubCheckAfter("d/x.txt", () => {
			rmSync(join(root, "d"), { recursive: true });
			dirLink(outsideD, join(root, "d"));
			rmSync(join(root, "sub"), { recursive: true });
			dirLink(outside, join(root, "sub"));
		});
		const op = randomUUID();

		await expect(
			rewindFiles(ws, "repo", ctx, {
				op,
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named,
				include: new Set(),
				expect: { head: preview.head, tree: preview.tree },
			}),
		).rejects.toThrow("Rollback could not set back d/x.txt: a folder above it became a link");

		expect(readFileSync(join(outsideD, "x.txt"), "utf8")).toBe("OUT\n");
		const { gitDir } = await store();
		expect([...((await storeOps(gitDir)).get(op)?.refs ?? [])].toSorted()).toEqual([
			"backup",
			"meta",
			"target",
		]);
	});

	it("an Undo that fails between its writes leaves its operation recoverable, and Restore puts the written file back", async () => {
		writeFileSync(join(root, "b.txt"), "b0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "b"]);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]) };
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: ["a.txt", "b.txt"] }];
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			rmSync(join(root, "b.txt"));
		});
		const p = await okPreview(named);
		const rewound = done(
			await rewindFiles(ws, "repo", ctx, {
				op: randomUUID(),
				rewindId: randomUUID(),
				fromSeq: MESSAGE_SEQ,
				named,
				include: new Set(),
				expect: { head: p.head, tree: p.tree },
			}),
		);
		expect([read("a.txt"), read("b.txt")]).toEqual([A0, "b0\n"]);
		const undoOp = randomUUID();
		// Undo writes a.txt back to A1, then fails to delete b.txt.
		vi.mocked(unlink).mockRejectedValueOnce(
			Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
		);

		await expect(
			undoRewindFiles(ws, "repo", ctx, { op: undoOp, of: rewound.op, rewindId: randomUUID(), afterSeq: 100 }),
		).rejects.toThrow("EACCES");

		expect([read("a.txt"), read("b.txt")]).toEqual([A1, "b0\n"]);
		const { gitDir } = await store();
		expect(await interruptedWritten(gitDir, undoOp, await snapshotNow(ws, "repo", ctx))).toEqual(["a.txt"]);
		const plan = await previewRestoreFiles(ws, "repo", ctx, undoOp);
		if (typeof plan === "string") throw new Error(`expected a plan, got ${plan}`);
		const r = done(
			await restoreFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: undoOp,
				expect: { head: plan.head, tree: plan.tree },
				include: new Set(),
			}),
		);
		expect(r.reverted).toEqual(["a.txt"]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A0, "b0\n"]);
	});

	it("a changed path under a folder the user replaced by a link makes the preview unavailable and refuses the rewind as linked, writing nothing (R17)", async () => {
		mkdirSync(join(root, "sub"));
		writeFileSync(join(root, "sub", "f.txt"), "s0\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "sub"]);
		ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]) };
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: ["a.txt", "sub/f.txt"] }];
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			writeFileSync(join(root, "sub", "f.txt"), "s1\n");
		});
		const outside = join(baseDir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "f.txt"), "OUTSIDE\n");
		rmSync(join(root, "sub"), { recursive: true });
		dirLink(outside, join(root, "sub"));
		const [preview] = await previewRewindFiles(ws, MESSAGE_SEQ, named, ctx);
		expect(preview).toEqual({ repo: "repo", state: "unavailable", reason: "linked" });

		const s = await store();
		const now = await takeSnapshot(s, { ref: "refs/pl/test/now" });
		const tree = (await storeGit(s.gitDir, ["rev-parse", `${now.commit}^{tree}`])).trim();
		const r = await rewindFiles(ws, "repo", ctx, {
			op: randomUUID(),
			rewindId: randomUUID(),
			fromSeq: MESSAGE_SEQ,
			named,
			include: new Set(),
			expect: { head: now.head, tree },
		});

		expect(r).toEqual({ state: "refused", repo: "repo", reason: "linked", paths: [] });
		expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("OUTSIDE\n");
		expect(read("a.txt")).toBe(A1);
	});

	it(`more than REWIND_PATHS_MAX (${REWIND_PATHS_MAX}) files to set back makes the preview unavailable as too-many and refuses the rewind, writing nothing`, async () => {
		const names = Array.from({ length: REWIND_PATHS_MAX + 1 }, (_, i) => `n/f${String(i).padStart(3, "0")}.txt`);
		mkdirSync(join(root, "n"));
		await turn(TURN_SEQ, () => {
			for (const n of names) writeFileSync(join(root, n), "x\n");
		});
		const named: NamedPaths[] = [{ seq: TURN_SEQ, paths: names }];

		const [preview] = await previewRewindFiles(ws, MESSAGE_SEQ, named, ctx);
		expect(preview).toEqual({ repo: "repo", state: "unavailable", reason: "too-many" });

		const s = await store();
		const now = await takeSnapshot(s, { ref: "refs/pl/test/now" });
		const tree = (await storeGit(s.gitDir, ["rev-parse", `${now.commit}^{tree}`])).trim();
		const r = await rewindFiles(ws, "repo", ctx, {
			op: randomUUID(),
			rewindId: randomUUID(),
			fromSeq: MESSAGE_SEQ,
			named,
			include: new Set(),
			expect: { head: now.head, tree },
		});

		expect(r).toEqual({ state: "refused", repo: "repo", reason: "too-many", paths: [] });
		expect(names.map((n) => read(n)).filter((t) => t !== "x\n")).toEqual([]);
	}, 150_000); // 24.5 s here writing 201 files; 6x, the runner took over 50 s (#937)

	it(`preview caps duringTurn at REWIND_PATHS_MAX (${REWIND_PATHS_MAX}) paths`, async () => {
		const unnamed = Array.from({ length: REWIND_PATHS_MAX + 1 }, (_, i) => `u/f${String(i).padStart(3, "0")}.txt`);
		mkdirSync(join(root, "u"));
		await turn(TURN_SEQ, () => {
			writeFileSync(join(root, "a.txt"), A1);
			for (const n of unnamed) writeFileSync(join(root, n), "x\n");
		});

		const p = await okPreview([{ seq: TURN_SEQ, paths: ["a.txt"] }]);

		expect(p.revert).toEqual([{ path: "a.txt", status: "modified" }]);
		expect(p.duringTurn).toEqual(unnamed.slice(0, REWIND_PATHS_MAX));
	});

	/** Several turns and operations in one test, on a busy machine. */
	const CHAIN_MS = 180_000;
	/** Rewinds to `fromSeq` against a fresh preview, and commits it as RewindService does. */
	const rewindTo = async (fromSeq: number, named: readonly NamedPaths[]) => {
		const [p] = await previewRewindFiles(ws, fromSeq, named, ctx);
		if (p?.state !== "ok") throw new Error(`expected an ok preview, got ${JSON.stringify(p)}`);
		const op = randomUUID();
		const r = done(
			await rewindFiles(ws, "repo", ctx, {
				op,
				rewindId: randomUUID(),
				fromSeq,
				named,
				include: new Set(),
				expect: { head: p.head, tree: p.tree },
			}),
		);
		await markOp(ws, "repo", ctx, op, "committed");
		return { op, reverted: r.reverted.toSorted(), kept: r.kept };
	};
	const undoOf = async (of: string, afterSeq: number) => {
		const op = randomUUID();
		const r = done(await undoRewindFiles(ws, "repo", ctx, { op, of, rewindId: randomUUID(), afterSeq }));
		await markOp(ws, "repo", ctx, op, "committed");
		return { op, reverted: r.reverted.toSorted(), kept: r.kept };
	};
	const put = (p: string, body: string) => writeFileSync(join(root, p), body);

	describe("where the disk holds no execute bit (core.fileMode false, as on Windows)", () => {
		beforeEach(() => {
			git(["config", "core.fileMode", "false"]);
			put("run.sh", "echo 0\n");
			git(["add", "-A"]);
			git(["update-index", "--chmod=+x", "run.sh"]);
			git(["commit", "-q", "-m", "script"]);
			ws.repos[0] = { ...(ws.repos[0] as RunWorkspace["repos"][number]), head: git(["rev-parse", "HEAD"]) };
		});
		const SCRIPT: NamedPaths[] = [{ seq: 3, paths: ["run.sh"] }];

		it("rewind sets back a file that is executable in HEAD, and Undo brings the agent's edit back", async () => {
			await turn(2, () => put("run.sh", "echo 1\n"));

			const r = await rewindTo(1, SCRIPT);

			expect([r.reverted, r.kept, read("run.sh")]).toEqual([["run.sh"], [], "echo 0\n"]);
			const u = await undoOf(r.op, 10);
			expect([u.reverted, u.kept, read("run.sh")]).toEqual([["run.sh"], [], "echo 1\n"]);
		}, CHAIN_MS);

		it("an executable file the agent deleted comes back with no mode change in the diff, and Undo deletes it again", async () => {
			await turn(2, () => rmSync(join(root, "run.sh")));

			const r = await rewindTo(1, SCRIPT);

			expect([r.reverted, r.kept, read("run.sh")]).toEqual([["run.sh"], [], "echo 0\n"]);
			const diff = (await readScopedChanges(ws, "all", undefined, ctx)).repos[0];
			expect(diff).toMatchObject({ state: "ok", files: [] });
			const u = await undoOf(r.op, 10);
			expect([u.reverted, u.kept, read("run.sh")]).toEqual([["run.sh"], [], null]);
		}, CHAIN_MS);
	});

	it("Undo of rewind A, after a later rewind B was undone, restores A's backup though B's operations wrote the files since", async () => {
		await turn(2, () => put("a.txt", A1));
		const a = await rewindTo(1, [{ seq: 3, paths: ["a.txt"] }]);
		await turn(11, () => put("a.txt", A2));
		await turn(21, () => put("b.txt", NEW));
		const b = await rewindTo(20, [{ seq: 22, paths: ["b.txt"] }]);
		await turn(31, () => put("a.txt", "three\n"));
		expect((await undoOf(b.op, 30)).reverted).toEqual(["a.txt", "b.txt"]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A2, NEW]);

		const u = await undoOf(a.op, 10);

		expect([u.reverted, u.kept]).toEqual([["a.txt", "b.txt"], []]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A1, null]);
	}, CHAIN_MS);

	/** Rewrites an operation's meta as a version that kept no place among the turns wrote it. */
	const withoutPlace = async (op: string) => {
		const { git: run } = await store();
		const ref = `refs/pl/op/${op}/meta`;
		const { afterTurn, order, ...meta } = JSON.parse(await run(["log", "-1", "--format=%B", ref]));
		if (afterTurn === undefined || order === undefined) throw new Error("the meta held no place");
		const tree = (await run(["rev-parse", `${ref}^{tree}`])).trim();
		const commit = (await run(["commit-tree", tree, "-m", JSON.stringify(meta)])).trim();
		await run(["update-ref", ref, commit]);
	};

	it("Undo of a rewind whose record has no place among the turns restores its backup, and keeps a file the user saved since", async () => {
		await turn(2, () => {
			put("a.txt", A1);
			put("b.txt", NEW);
			put("agent.txt", NEW);
		});
		const a = await rewindTo(1, [{ seq: 3, paths: ["a.txt", "b.txt", "agent.txt"] }]);
		await withoutPlace(a.op);
		await turn(11, () => put("a.txt", A2));
		put("agent.txt", "saved by hand\n");

		const u = await undoOf(a.op, 10);

		expect([u.reverted, u.kept]).toEqual([["a.txt", "b.txt"], [{ path: "agent.txt", why: "yours" }]]);
		expect([read("a.txt"), read("b.txt"), read("agent.txt")]).toEqual([A1, NEW, "saved by hand\n"]);
	}, CHAIN_MS);

	it("Undo of a rewind whose record has no place counts a later rewind's writes as after it, with no turn between", async () => {
		await turn(2, () => put("b.txt", NEW));
		await turn(6, () => put("a.txt", A1));
		const a = await rewindTo(5, [{ seq: 7, paths: ["a.txt"] }]);
		await withoutPlace(a.op);
		const b = await rewindTo(1, [{ seq: 3, paths: ["b.txt"] }]);
		expect([b.reverted, read("a.txt"), read("b.txt")]).toEqual([["b.txt"], A0, null]);

		const u = await undoOf(a.op, 10);

		expect([u.reverted, u.kept]).toEqual([["a.txt", "b.txt"], []]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A1, NEW]);
	}, CHAIN_MS);

	it("a rewind further back sets back what the turn after an earlier rewind changed", async () => {
		await turn(2, () => put("b.txt", NEW));
		await turn(6, () => put("a.txt", A1));
		await rewindTo(5, [{ seq: 7, paths: ["a.txt"] }]);
		await turn(11, () => put("a.txt", A2));

		const r = await rewindTo(1, [
			{ seq: 3, paths: ["b.txt"] },
			{ seq: 12, paths: ["a.txt"] },
		]);

		expect([r.reverted, r.kept]).toEqual([["a.txt", "b.txt"], []]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A0, null]);
	}, CHAIN_MS);

	it("content a rewind put back belongs to the turn that wrote it: a rewind before that turn sets it back too", async () => {
		await turn(2, () => put("a.txt", A1));
		await turn(6, () => put("a.txt", A2));
		await rewindTo(5, [{ seq: 7, paths: ["a.txt"] }]);
		expect(read("a.txt")).toBe(A1);

		const r = await rewindTo(1, [{ seq: 3, paths: ["a.txt"] }]);

		expect([r.reverted, r.kept, read("a.txt")]).toEqual([["a.txt"], [], A0]);
	}, CHAIN_MS);

	it("a user's save between a rewind and the next turn is still kept as both by a rewind further back", async () => {
		await turn(2, () => put("a.txt", A1));
		await turn(6, () => put("agent.txt", NEW));
		await rewindTo(5, [{ seq: 7, paths: ["agent.txt"] }]);
		put("a.txt", "saved by hand\n");
		await turn(11, () => put("a.txt", A2));

		const r = await rewindTo(1, [{ seq: 12, paths: ["a.txt"] }]);

		expect([r.reverted, r.kept, read("a.txt")]).toEqual([[], [{ path: "a.txt", why: "both" }], A2]);
	}, CHAIN_MS);

	it("a rewind's own writes are not in the outside scope, and the user's save after it is", async () => {
		await turn(2, () => put("a.txt", A1));
		await turn(6, () => put("a.txt", A2));
		await rewindTo(5, [{ seq: 7, paths: ["a.txt"] }]);
		put("README.md", R1);

		const diff = (await readScopedChanges(ws, "outside", undefined, ctx)).repos[0];

		if (diff?.state !== "ok") throw new Error(`expected an ok diff, got ${JSON.stringify(diff)}`);
		expect([diff.files.map((f) => f.path), diff.scoped?.outside]).toEqual([["README.md"], ["README.md"]]);
	}, CHAIN_MS);

	it("a file a filter rewrote when the turn began is kept as filtered once the turn removed the attribute, its bytes untouched", async () => {
		git(["config", "filter.Crypt.clean", "sed s/plain/cipher/"]);
		put(".gitattributes", "*.key filter=Crypt\n");
		put("s.key", "plain one\n");
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "filtered"]);
		put("s.key", "plain two, saved before the turn\n");
		await turn(2, () => {
			put(".gitattributes", "\n");
			put("s.key", "plain three, by the agent\n");
		});

		const r = await rewindTo(1, [{ seq: 3, paths: [".gitattributes", "s.key"] }]);

		expect([r.reverted, r.kept]).toEqual([[".gitattributes"], [{ path: "s.key", why: "filtered" }]]);
		expect([read(".gitattributes"), read("s.key")]).toEqual([
			"*.key filter=Crypt\n",
			"plain three, by the agent\n",
		]);
	}, CHAIN_MS);

	it("Undo leaves alone a file that only a later Restore of another operation put back", async () => {
		await turn(2, () => put("b.txt", NEW));
		const cut = await rewindTo(1, [{ seq: 3, paths: ["b.txt"] }]);
		const s = await store();
		for (const k of ["receipt", "after", "committed"])
			await s.git(["update-ref", "-d", `refs/pl/op/${cut.op}/${k}`]);
		await turn(6, () => put("a.txt", A1));
		const a = await rewindTo(5, [{ seq: 7, paths: ["a.txt"] }]);
		const plan = await previewRestoreFiles(ws, "repo", ctx, cut.op);
		if (typeof plan === "string") throw new Error(`expected a plan, got ${plan}`);
		const restored = done(
			await restoreFiles(ws, "repo", ctx, {
				op: randomUUID(),
				of: cut.op,
				expect: { head: plan.head, tree: plan.tree },
				include: new Set(),
			}),
		);
		expect([restored.reverted, read("b.txt")]).toEqual([["b.txt"], NEW]);

		const u = await undoOf(a.op, 10);

		expect([u.reverted, u.kept]).toEqual([["a.txt"], []]);
		expect([read("a.txt"), read("b.txt")]).toEqual([A1, NEW]);
	}, CHAIN_MS);
});
