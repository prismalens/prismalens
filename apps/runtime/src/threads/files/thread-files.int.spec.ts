// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The Files tab's reads, on real folders: what is on disk is what they answer. */
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type CanonicalEvent,
	type RunWorkspace,
	THREAD_FILE_MAX_BYTES,
	THREAD_FILES_FOUND_MAX,
} from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	editedThreadFiles,
	listThreadFolder,
	readThreadFile,
	searchThreadFiles,
} from "./thread-files.js";

vi.setConfig({ testTimeout: 15_000 });

// Files carry the file system's time, which the suite's own clock may run days ahead of.
const disk = vi.hoisted(() => ({ now: 0 }));
vi.mock("../../host/clock.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../host/clock.js")>()),
	now: () => disk.now,
}));

let top: string;
beforeEach(() => {
	top = realpathSync(mkdtempSync(join(tmpdir(), "pl-thread-files-")));
	disk.now = statSync(top).mtimeMs;
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

function write(files: Record<string, string | Buffer>, dir = top) {
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
}
/** Changed long enough ago for its time to stand for it. */
const settle = (path: string, at = 1_700_000_000) =>
	utimesSync(join(top, path), at, at);

/** Changed this moment by the app's clock, which CI also runs days ahead of the disk's. */
const justNow = (path: string) =>
	utimesSync(join(top, path), new Date(), new Date());

const folder = (cwd = top): RunWorkspace => ({ layout: "folder", cwd, repos: [] });
const repos = (
	layout: RunWorkspace["layout"],
	cwd: string,
	dirs: Record<string, string>,
): RunWorkspace => ({
	layout,
	cwd,
	repos: Object.entries(dirs).map(([name, dir]) => ({
		name,
		dir,
		sourceKind: "folder" as const,
		url: dir,
		subPath: null,
		connectionId: null,
		head: "a".repeat(40),
		branch: "main",
	})),
});

/** Takes reading away from everyone, as a protected folder or file is; answers how to give it back. */
function lock(path: string): () => void {
	const at = join(top, path);
	if (process.platform !== "win32") {
		chmodSync(at, 0o000);
		return () => chmodSync(at, 0o700);
	}
	const icacls = (...a: string[]) => execFileSync("icacls", [at, ...a], { stdio: "pipe" });
	icacls("/deny", "*S-1-1-0:(RD)");
	return () => icacls("/remove:d", "*S-1-1-0");
}
/** Root reads whatever the permissions say. */
const asRoot = process.getuid?.() === 0;

describe("what the system does not let PrismaLens read", () => {
	it.skipIf(asRoot)("says a folder and a file are unreadable, not deleted or empty (skipped as root: root reads both)", async () => {
		write({ "locked/a.txt": "a", "secret.txt": "b" });
		const unlock = [lock("locked"), lock("secret.txt")];
		try {
			expect(await listThreadFolder(folder(), { root: ".", path: "locked" })).toEqual({
				state: "unavailable",
				reason: "unreadable",
			});
			expect(await readThreadFile(folder(), { root: ".", path: "secret.txt" })).toEqual({
				state: "unavailable",
				reason: "unreadable",
			});
		} finally {
			for (const undo of unlock) undo();
		}
	});
});

describe("listing a folder", () => {
	it("names one folder's own entries, with no git involved and .git left out", async () => {
		write({ "b.txt": "", "a/deep/c.txt": "", ".git/HEAD": "", ".env": "" });
		justNow(".");
		expect(await listThreadFolder(folder(), { root: "." })).toEqual({
			state: "ok",
			folders: ["a"],
			files: [".env", "b.txt"],
			stamp: null,
		});
		expect(
			await listThreadFolder(folder(), { root: ".", path: "a" }),
		).toMatchObject({ state: "ok", folders: ["deep"], files: [] });
	});

	it("answers same until the folder changes, and never for one that changed a moment ago", async () => {
		write({ "a.txt": "" });
		justNow(".");
		const fresh = await listThreadFolder(folder(), { root: "." });
		expect(fresh).toMatchObject({ state: "ok", stamp: null });
		settle(".");
		const first = await listThreadFolder(folder(), { root: "." });
		const since = first.state === "ok" ? (first.stamp ?? "") : "";
		expect(since).toMatch(/^1700000000000:/);
		expect(await listThreadFolder(folder(), { root: ".", since })).toEqual({
			state: "same",
		});
		write({ "b.txt": "" });
		expect(
			await listThreadFolder(folder(), { root: ".", since }),
		).toMatchObject({ state: "ok", files: ["a.txt", "b.txt"] });
	});

	it("gives each worktree its root, and the folder they share only its loose files", async () => {
		write({ "api/x.ts": "", "web/y.ts": "", "notes.md": "" });
		const ws = repos("multi", top, {
			api: join(top, "api"),
			web: join(top, "web"),
		});
		expect(await listThreadFolder(ws, { root: "web" })).toMatchObject({
			files: ["y.ts"],
		});
		expect(await listThreadFolder(ws, { root: "." })).toMatchObject({
			state: "ok",
			folders: [],
			files: ["notes.md"],
		});
	});

	it("says a folder is gone when it was deleted, and when no root has that name", async () => {
		const gone = { state: "unavailable", reason: "gone" };
		expect(await listThreadFolder(folder(join(top, "no")), { root: "." })).toEqual(gone);
		expect(await listThreadFolder(folder(), { root: "other" })).toEqual(gone);
	});

	it("says a no-project thread's own folder is empty while it is not made", async () => {
		const own: RunWorkspace = {
			layout: "unmapped",
			cwd: join(top, "unmapped"),
			repos: [],
		};
		expect(await listThreadFolder(own, { root: "." })).toEqual({
			state: "ok",
			folders: [],
			files: [],
			stamp: null,
		});
		expect(await listThreadFolder(own, { root: ".", path: "sub" })).toEqual({
			state: "unavailable",
			reason: "gone",
		});
	});

	it("shows a link that leads outside as a row and never follows it", async () => {
		write({ "in/a.txt": "", "out/secret.txt": "secret" });
		symlinkSync(join(top, "out"), join(top, "in", "away"), "junction");
		mkdirSync(join(top, "in", "real"));
		symlinkSync(join(top, "in", "real"), join(top, "in", "near"), "junction");
		const ws = folder(join(top, "in"));
		expect(await listThreadFolder(ws, { root: "." })).toMatchObject({
			folders: ["near", "real"],
			files: ["a.txt", "away"],
		});
		const outside = { state: "unavailable", reason: "outside" };
		expect(await listThreadFolder(ws, { root: ".", path: "away" })).toEqual(outside);
		expect(
			await readThreadFile(ws, { root: ".", path: "away/secret.txt" }),
		).toEqual(outside);
		expect((await searchThreadFiles(ws, "secret")).total).toBe(0);
	});
});

describe("reading a file", () => {
	it("sends the text on disk now, and same while it stays", async () => {
		write({ "a.txt": "one" });
		settle("a.txt");
		const read = (since?: string) =>
			readThreadFile(folder(), { root: ".", path: "a.txt", since });
		expect(await read()).toEqual({
			state: "ok",
			contents: "one",
			stamp: "1700000000000:3",
		});
		expect(await read("1700000000000:3")).toEqual({ state: "same" });
		write({ "a.txt": "two" });
		justNow("a.txt");
		expect(await read("1700000000000:3")).toEqual({
			state: "ok",
			contents: "two",
			stamp: null,
		});
	});

	it("says why there is no text", async () => {
		write({
			"d/x": "",
			"pic.png": Buffer.from([1, 0, 2]),
			"big.log": Buffer.alloc(THREAD_FILE_MAX_BYTES + 1, "a"),
			"full.log": Buffer.alloc(THREAD_FILE_MAX_BYTES, "a"),
		});
		const why = async (path: string) => {
			const got = await readThreadFile(folder(), { root: ".", path });
			return got.state === "unavailable" ? got.reason : got.state;
		};
		expect(await why("nope.txt")).toBe("gone");
		expect(await why("d")).toBe("not-a-file");
		expect(await why("pic.png")).toBe("binary");
		expect(await why("big.log")).toBe("too-large");
		expect(await why("full.log")).toBe("ok");
	});
});

describe("searching", () => {
	it("finds a file in a folder nobody opened, in every root, best names first", async () => {
		write({
			"api/deep/er/token.ts": "",
			"api/node_modules/p/token.js": "",
			"api/token/readme.md": "",
			"web/my-token.ts": "",
			"web/other.ts": "",
		});
		const ws = repos("in_place", join(top, "api"), {
			api: join(top, "api"),
			web: join(top, "web"),
		});
		expect(await searchThreadFiles(ws, "TOKEN")).toEqual({
			files: [
				{ root: "api", path: "deep/er/token.ts" },
				{ root: "web", path: "my-token.ts" },
				{ root: "api", path: "token/readme.md" },
				{ root: "api", path: "node_modules/p/token.js" },
			],
			total: 4,
		});
		expect((await searchThreadFiles(ws, "deep token")).files).toEqual([
			{ root: "api", path: "deep/er/token.ts" },
		]);
		expect(await searchThreadFiles(ws, "nothing")).toEqual({ files: [], total: 0 });
	});

	it("sends the best matches and counts them all", async () => {
		write(
			Object.fromEntries(
				Array.from({ length: THREAD_FILES_FOUND_MAX + 3 }, (_, i) => [`f${i}.log`, ""]),
			),
		);
		const got = await searchThreadFiles(folder(), "log");
		expect(got.files).toHaveLength(THREAD_FILES_FOUND_MAX);
		expect(got.total).toBe(THREAD_FILES_FOUND_MAX + 3);
	});
});

describe("files the agent's edits named", () => {
	const at = "2026-01-01T00:00:00.000Z";
	const call = (
		id: string,
		name: string,
		path: string,
		ok = true,
	): CanonicalEvent[] => [
		{
			kind: "agent_step",
			at,
			agent: "",
			text: "",
			toolCalls: [{ toolCallId: id, name, args: { file_path: path } }],
		} as unknown as CanonicalEvent,
		{
			kind: "tool_result",
			at,
			result: { toolCallId: id, name, ok, output: "" },
		} as unknown as CanonicalEvent,
	];

	it("marks written and edited files once, and no failed, read or outside one", () => {
		expect(
			editedThreadFiles(folder("/w/notes"), [
				...call("1", "Write", "/w/notes/new.md"),
				...call("2", "Edit", "/w/notes/new.md"),
				...call("3", "Edit", "old.md"),
				...call("4", "Edit", "failed.md", false),
				...call("5", "Read", "read.md"),
				...call("6", "Edit", "/elsewhere/x.md"),
			]),
		).toEqual({
			files: [
				{ root: ".", path: "new.md", how: "added" },
				{ root: ".", path: "old.md", how: "modified" },
			],
		});
	});
});
