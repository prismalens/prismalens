// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The agents' history readers (#1239 (a)), over an in-memory home per OS layout. SQLite stores
 * are real `node:sqlite` files whose schemas copy the agents' own (read from their stores).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { historyEnvKeys, historyRows } from "./agents.js";
import type {
	HistoryDeps,
	HistoryFs,
	HistoryResult,
	HistorySqlite,
} from "./history.js";
import { HistoryFormatError, loadHistoryReader, loadHistoryRoots } from "./history/common.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const KIB = 1024;

type Os = "linux" | "darwin" | "win32";
const pathOf = (os: Os) => (os === "win32" ? win32 : posix);

interface Entry {
	text: string;
	mtimeMs: number;
	/** Bytes on disk when bigger than `text` (a huge transcript is only its head here). */
	size?: number;
	zst?: boolean;
}

const dbRoot = mkdtempSync(join(tmpdir(), "pl-history-test-"));
afterAll(() => rmSync(dbRoot, { recursive: true, force: true }));
let dbSeq = 0;

/** An in-memory home: files, folders, real SQLite files, and a log of every path opened. */
class Home {
	readonly P;
	readonly files = new Map<string, Entry>();
	readonly dirs = new Set<string>();
	readonly dirTimes = new Map<string, number>();
	readonly dbs = new Map<string, string>();
	readonly opened: string[] = [];
	readonly heads: { path: string; maxBytes: number }[] = [];
	readonly zstReads: { path: string; maxBytes: number }[] = [];
	readonly stats: string[] = [];
	private readonly denied = new Map<string, string>();

	constructor(readonly os: Os) {
		this.P = pathOf(os);
	}

	private key = (p: string) => this.P.normalize(p);

	file(p: string, text: string, mtimeMs = NOW, extra: Partial<Entry> = {}) {
		this.files.set(this.key(p), { text, mtimeMs, ...extra });
		return this;
	}

	dir(p: string, mtimeMs = NOW) {
		this.dirs.add(this.key(p));
		this.dirTimes.set(this.key(p), mtimeMs);
		return this;
	}

	/** Every read of `p` but a folder listing throws `code`; a listing answers null, as the scan's does. */
	deny(p: string, code = "EACCES") {
		this.denied.set(this.key(p), code);
		return this;
	}

	private readonly closed = new Map<string, string>();

	/** `p` can be listed and dated, but opening it throws `code`. */
	denyOpen(p: string, code = "EACCES") {
		this.closed.set(this.key(p), code);
		return this;
	}

	private guard(k: string, opening = false) {
		const code = this.denied.get(k) ?? (opening ? this.closed.get(k) : undefined);
		if (code) throw Object.assign(new Error(code), { code });
	}

	/** A real SQLite file behind virtual path `p`. */
	db(p: string, ddl: string[], mtimeMs = NOW) {
		const real = join(dbRoot, `db${++dbSeq}.sqlite`);
		const db = new DatabaseSync(real);
		for (const s of ddl) db.exec(s);
		db.close();
		this.dbs.set(this.key(p), real);
		this.file(p, "", mtimeMs);
		return this;
	}

	private isDir(k: string) {
		if (this.dirs.has(k)) return true;
		const sep = this.P.sep;
		const prefix = k.endsWith(sep) ? k : k + sep;
		for (const f of this.files.keys()) if (f.startsWith(prefix)) return true;
		for (const d of this.dirs) if (d.startsWith(prefix)) return true;
		return false;
	}

	readonly fs: HistoryFs = {
		readdir: (p) => {
			const k = this.key(p);
			this.opened.push(k);
			if (this.denied.has(k) || !this.isDir(k)) return null;
			const names = new Set<string>();
			for (const f of [...this.files.keys(), ...this.dirs]) {
				if (this.P.dirname(f) === k) names.add(this.P.basename(f));
				else if (f.startsWith(k + this.P.sep)) {
					names.add(f.slice(k.length + 1).split(this.P.sep)[0] as string);
				}
			}
			return [...names];
		},
		stat: (p) => {
			const k = this.key(p);
			this.opened.push(k);
			this.stats.push(k);
			this.guard(k);
			const f = this.files.get(k);
			if (f) return { mtimeMs: f.mtimeMs, isFile: true, isDirectory: false };
			if (this.isDir(k)) return { mtimeMs: this.dirTimes.get(k) ?? NOW, isFile: false, isDirectory: true };
			return null;
		},
		readHead: (p, maxBytes) => {
			const k = this.key(p);
			this.opened.push(k);
			this.heads.push({ path: k, maxBytes });
			this.guard(k, true);
			const f = this.files.get(k);
			if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			const size = f.size ?? f.text.length;
			return { text: f.text.slice(0, maxBytes), truncated: size > maxBytes };
		},
		firstLineZst: (p, maxBytes) => {
			const k = this.key(p);
			this.opened.push(k);
			this.zstReads.push({ path: k, maxBytes });
			this.guard(k, true);
			const f = this.files.get(k);
			if (!f) return null;
			const nl = f.text.indexOf("\n");
			const line = nl < 0 ? f.text : f.text.slice(0, nl);
			return line.length <= maxBytes ? line : null;
		},
	};

	readonly sqlite: HistorySqlite = {
		query: (p, sql) => {
			const k = this.key(p);
			this.opened.push(k);
			this.guard(k);
			const real = this.dbs.get(k);
			if (!real) throw Object.assign(new Error("SQLITE_CANTOPEN"), { code: "ERR_SQLITE_ERROR" });
			const db = new DatabaseSync(real, { readOnly: true });
			try {
				return db.prepare(sql).all() as Record<string, unknown>[];
			} catch (err) {
				if (/no such (table|column)/.test(String((err as Error).message)))
					throw new HistoryFormatError(String((err as Error).message));
				throw err;
			} finally {
				db.close();
			}
		},
	};

	deps(env: Record<string, string | undefined>, home: string): HistoryDeps {
		return {
			env,
			home,
			platform: this.os,
			fs: this.fs,
			sqlite: this.sqlite,
			join: (...parts) => this.P.join(...parts),
		};
	}
}

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const codexMeta = (cwd: string) =>
	line({ type: "session_meta", payload: { cwd, id: "t", originator: "codex" } }) +
	line({ type: "response_item", payload: { cwd: "/never/read" } });

const OPENCODE_DDL = [
	"CREATE TABLE `project` (`id` text PRIMARY KEY, `worktree` text NOT NULL, `vcs` text, `name` text, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `sandboxes` text NOT NULL, `time_archived` integer)",
	"CREATE TABLE `session` (`id` text PRIMARY KEY, `project_id` text NOT NULL, `parent_id` text, `slug` text NOT NULL, `directory` text NOT NULL, `title` text NOT NULL, `version` text NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `time_archived` integer)",
];
const ocProject = (id: string, worktree: string, updated: number) =>
	`INSERT INTO project VALUES ('${id}', '${worktree.replace(/'/g, "''")}', 'git', NULL, 1, ${updated}, '[]', NULL)`;
let ocSeq = 0;
const ocSession = (project: string, dir: string, updated: number, archived: number | null = null) =>
	`INSERT INTO session VALUES ('s${++ocSeq}', '${project}', NULL, 'slug', '${dir.replace(/'/g, "''")}', 't', '1', 1, ${updated}, ${archived ?? "NULL"})`;

const COPILOT_DDL = [
	"CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT, created_at TEXT, updated_at TEXT)",
];
let cpSeq = 0;
const cpSession = (cwd: string, updatedIso: string) =>
	`INSERT INTO sessions VALUES ('c${++cpSeq}', '${cwd}', NULL, NULL, NULL, 'x', '${updatedIso}', '${updatedIso}')`;

const AGY_DDL = [
	"CREATE TABLE `conversation_summaries` (`conversation_id` text PRIMARY KEY, `title` text NOT NULL DEFAULT '', `last_modified_time` datetime NOT NULL, `workspace_uris` text NOT NULL, `last_user_input_time` datetime NOT NULL)",
];
let agSeq = 0;
const agyConv = (uris: string[], modified: string) =>
	`INSERT INTO conversation_summaries VALUES ('a${++agSeq}', 't', '${modified}', '${JSON.stringify(uris)}', '${modified}')`;

/** One layout's home, its env and the rows every reader must return. */
interface Layout {
	os: Os;
	home: string;
	env: Record<string, string | undefined>;
	/** A folder the user worked in, in this OS's form. */
	w: (name: string) => string;
	/** That folder as a `file:` URI. */
	uri: (name: string) => string;
}

const LAYOUTS: Record<Os, Layout> = {
	linux: {
		os: "linux",
		home: "/home/u",
		env: {},
		w: (n) => `/w/${n}`,
		uri: (n) => `file:///w/${n}`,
	},
	darwin: {
		os: "darwin",
		home: "/Users/u",
		env: {},
		w: (n) => `/w/${n}`,
		uri: (n) => `file:///w/${n}`,
	},
	win32: {
		os: "win32",
		home: "C:\\Users\\u",
		env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming" },
		w: (n) => `C:\\Code\\${n}`,
		uri: (n) => `file:///C:/Code/${n}`,
	},
};

const T = {
	claude: NOW - 1 * DAY,
	codex: NOW - 2 * DAY,
	opencode: NOW - 3 * DAY,
	agy: Date.UTC(2026, 10, 3, 1, 42, 30, 789),
	copilot: Date.UTC(2026, 10, 25, 22, 19, 19, 553),
};

/** Seeds every reader's default root with one folder per agent. */
function seedAll(L: Layout): Home {
	const h = new Home(L.os);
	const J = (...p: string[]) => h.P.join(L.home, ...p);
	h.file(J(".claude", "projects", "bucket-a", "s1.jsonl"),
		line({ type: "summary" }) + line({ type: "user", cwd: L.w("claude") }), T.claude);
	h.file(J(".codex", "sessions", "2026", "11", "30", "rollout-a.jsonl"), codexMeta(L.w("codex")), T.codex);
	h.db(J(".local", "share", "opencode", "opencode.db"), [
		...OPENCODE_DDL,
		ocProject("p1", L.w("opencode"), T.opencode),
		ocSession("p1", L.w("opencode"), T.opencode),
	]);
	h.db(J(".gemini", "antigravity", "conversation_summaries.db"), [
		...AGY_DDL,
		agyConv([L.uri("agy")], "2026-11-03 01:42:30.7893852+00:00"),
	]);
	h.db(J(".copilot", "session-store.db"), [
		...COPILOT_DDL,
		cpSession(L.w("copilot"), "2026-11-25T22:19:19.553Z"),
	]);
	return h;
}

const reader = async (id: string) => {
	const row = historyRows().find((r) => r.id === id);
	if (!row) throw new Error(`no history row ${id}`);
	return loadHistoryReader(row.id);
};

async function readAll(h: Home, L: Layout, env = L.env) {
	const out: Record<string, HistoryResult> = {};
	for (const r of historyRows()) out[r.id] = (await loadHistoryReader(r.id))(h.deps(env, L.home));
	return out;
}

const pathsOf = (r: HistoryResult) => r.rows.map((x) => [x.path, x.lastUsed]);

describe("history rows (#1239 (a))", () => {
	it("registers exactly the five agents with a reader, and their root env vars", () => {
		expect(historyRows().map((r) => r.id).sort()).toEqual(
			["antigravity", "claude-code", "codex", "copilot", "opencode"],
		);
		expect(historyEnvKeys().sort()).toEqual(
			["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "GEMINI_HOME", "OPENCODE_DB", "XDG_DATA_HOME"],
		);
	});

	it("loads a function reader for each of the five rows", async () => {
		const kinds = await Promise.all(historyRows().map(async (r) => [r.id, typeof (await loadHistoryReader(r.id))]));
		expect(kinds.sort()).toEqual(
			["antigravity", "claude-code", "codex", "copilot", "opencode"].map((id) => [id, "function"]),
		);
	});

	it("rejects loadHistoryReader for cursor, an agent with no reader file, as module not found for history/cursor.js", async () => {
		await expect(loadHistoryReader("cursor")).rejects.toMatchObject({
			code: "ERR_MODULE_NOT_FOUND",
			message: expect.stringContaining("history/cursor.js"),
		});
	});
});

describe("every reader over a fixture home per OS layout (#1239 (a) 1)", () => {
	const expected = (L: Layout) => ({
		"claude-code": [[L.w("claude"), T.claude]],
		codex: [[L.w("codex"), T.codex]],
		opencode: [[L.w("opencode"), T.opencode]],
		antigravity: [[L.w("agy"), T.agy]],
		copilot: [[L.w("copilot"), T.copilot]],
	});

	it.each(["linux", "win32"] as const)("returns exactly the expected {agent, path, lastUsed} rows on %s", async (os) => {
		const L = LAYOUTS[os];
		const got = await readAll(seedAll(L), L);
		// A reader may hand back `C:/x` for `file:///C:/x`; the scan's walk normalises separators.
		const P = pathOf(os);
		const rows = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.rows.map((x) => [P.normalize(x.path), x.lastUsed])]));
		const states = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.status.state]));
		expect(rows).toEqual(expected(L));
		expect(Object.values(states)).toEqual(Array(5).fill("found"));
	});

	it("returns exactly the expected rows on darwin for every reader whose macOS root is confirmed", async () => {
		const L = LAYOUTS.darwin;
		const got = await readAll(seedAll(L), L);
		expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, pathsOf(v)]))).toEqual(expected(L));
	});

	it("answers not-installed for an agent whose root is absent, with no rows", async () => {
		const L = LAYOUTS.linux;
		const got = await readAll(new Home("linux"), L);
		expect(Object.values(got).map((r) => [r.status.state, r.rows.length])).toEqual(
			Array(5).fill(["not-installed", 0]),
		);
	});
});

describe("root overrides (#1239 (a) 2)", () => {
	const L = LAYOUTS.linux;
	const under = (h: Home, root: string) => h.opened.some((p) => p === root || p.startsWith(`${root}/`));

	it.each([
		["claude-code", "CLAUDE_CONFIG_DIR", "/alt/claude", "/home/u/.claude",
			(h: Home, r: string) => h.file(`${r}/projects/b/s.jsonl`, line({ cwd: "/w/moved" }), T.claude)],
		["codex", "CODEX_HOME", "/alt/codex", "/home/u/.codex",
			(h: Home, r: string) => h.file(`${r}/archived_sessions/rollout-x.jsonl`, codexMeta("/w/moved"), T.claude)],
		["copilot", "COPILOT_HOME", "/alt/copilot", "/home/u/.copilot",
			(h: Home, r: string) => h.db(`${r}/session-store.db`, [...COPILOT_DDL, cpSession("/w/moved", new Date(T.claude).toISOString())])],
		["opencode", "XDG_DATA_HOME", "/alt/xdg", "/home/u/.local/share/opencode",
			(h: Home, r: string) => h.db(`${r}/opencode/opencode.db`, [...OPENCODE_DDL, ocProject("p", "/w/moved", 1), ocSession("p", "/w/moved", T.claude)])],
	] as const)("%s reads the fixture under %s and never opens its default root", async (id, key, root, def, seed) => {
		const h = seedAll(L);
		seed(h, root);
		const got = (await reader(id))(h.deps({ ...L.env, [key]: root }, L.home));
		expect(pathsOf(got)).toEqual([["/w/moved", T.claude]]);
		expect(under(h, root)).toBe(true);
		expect(under(h, def)).toBe(false);
	});

	it("opencode reads $OPENCODE_DB relative to the data dir instead of opencode.db", async () => {
		const h = seedAll(L);
		h.db("/home/u/.local/share/opencode/custom/my.db", [...OPENCODE_DDL, ocProject("p", "/w/moved", 1), ocSession("p", "/w/moved", T.claude)]);
		const got = (await reader("opencode"))(h.deps({ OPENCODE_DB: "custom/my.db" }, L.home));
		expect(pathsOf(got)).toEqual([["/w/moved", T.claude]]);
		expect(h.opened).not.toContain("/home/u/.local/share/opencode/opencode.db");
	});

	it("opencode also reads every opencode-<channel>.db in the data dir", async () => {
		const h = seedAll(L);
		h.db("/home/u/.local/share/opencode/opencode-beta.db", [...OPENCODE_DDL, ocProject("p", "/w/beta", 1), ocSession("p", "/w/beta", T.claude)]);
		const got = (await reader("opencode"))(h.deps({}, L.home));
		expect(pathsOf(got).sort()).toEqual([["/w/beta", T.claude], ["/w/opencode", T.opencode]]);
	});

	it("antigravity also reads ~/.gemini/antigravity-cli", async () => {
		const h = new Home("linux");
		h.db("/home/u/.gemini/antigravity-cli/conversation_summaries.db", [...AGY_DDL, agyConv(["file:///w/cli"], "2026-11-03 01:42:30.7893852+00:00")]);
		const got = (await reader("antigravity"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/cli", T.agy]]);
	});
});

describe("bounded reads (#1239 (a) 3)", () => {
	it("the Claude reader reads at most 64 KiB of a 50 MB transcript and finds no cwd past it", async () => {
		const h = new Home("linux");
		const pad = line({ type: "user", text: "x".repeat(1000) }).repeat(70);
		h.file("/home/u/.claude/projects/big/s.jsonl", pad + line({ cwd: "/w/past-64k" }), NOW, { size: 50 * 1024 * KIB });
		const got = (await reader("claude-code"))(h.deps({}, "/home/u"));
		expect(got.rows).toEqual([]);
		expect(h.heads.map((x) => x.path)).toEqual(["/home/u/.claude/projects/big/s.jsonl"]);
		expect(Math.max(...h.heads.map((x) => x.maxBytes))).toBeLessThanOrEqual(64 * KIB);
	});

	it("the Codex reader takes only the first line of a plain and of a .zst rollout, within 1 MiB", async () => {
		const h = new Home("linux");
		h.file("/home/u/.codex/sessions/2026/12/01/rollout-a.jsonl", codexMeta("/w/plain"), NOW - DAY, { size: 50 * 1024 * KIB });
		h.file("/home/u/.codex/sessions/2026/12/01/rollout-b.jsonl.zst", codexMeta("/w/zst"), NOW - 2 * DAY, { zst: true });
		const got = (await reader("codex"))(h.deps({}, "/home/u"));
		expect(pathsOf(got).sort()).toEqual([["/w/plain", NOW - DAY], ["/w/zst", NOW - 2 * DAY]]);
		expect(h.heads.map((x) => x.path)).toEqual(["/home/u/.codex/sessions/2026/12/01/rollout-a.jsonl"]);
		expect(h.heads[0]?.maxBytes).toBeLessThanOrEqual(1024 * KIB);
		expect(h.zstReads).toEqual([{ path: "/home/u/.codex/sessions/2026/12/01/rollout-b.jsonl.zst", maxBytes: 1024 * KIB }]);
	});
});

describe("Claude buckets (#1239 (a) 4)", () => {
	it("skips a newest transcript with no cwd in 64 KiB and takes the next one's cwd and mtime", async () => {
		const h = new Home("linux");
		h.file("/home/u/.claude/projects/b/new.jsonl", line({ type: "summary" }).repeat(3), NOW);
		h.file("/home/u/.claude/projects/b/old.jsonl", line({ type: "user", cwd: "/w/a" }), NOW - 40 * DAY);
		const got = (await reader("claude-code"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/a", NOW - 40 * DAY]]);
	});

	it("gives a bucket whose two newest transcripts carry different cwds two rows, each with its own mtime", async () => {
		const h = new Home("linux");
		h.file("/home/u/.claude/projects/b/1.jsonl", line({ cwd: "/w/one" }), NOW - DAY);
		h.file("/home/u/.claude/projects/b/2.jsonl", line({ cwd: "/w/two" }), NOW - 2 * DAY);
		const got = (await reader("claude-code"))(h.deps({}, "/home/u"));
		expect(pathsOf(got).sort()).toEqual([["/w/one", NOW - DAY], ["/w/two", NOW - 2 * DAY]]);
	});

	it("reads at most the 5 newest transcripts of a bucket", async () => {
		const h = new Home("linux");
		for (let i = 0; i < 6; i++)
			h.file(`/home/u/.claude/projects/b/${i}.jsonl`, line({ cwd: `/w/t${i}` }), NOW - i * DAY);
		const got = (await reader("claude-code"))(h.deps({}, "/home/u"));
		expect(got.rows.map((r) => r.path).sort()).toEqual(["/w/t0", "/w/t1", "/w/t2", "/w/t3", "/w/t4"]);
	});
});

describe("counting a folder's conversations", () => {
	const bucket = "/home/u/.claude/projects/b";
	const seed = (h: Home, cwd: (i: number) => string, n: number) => {
		for (let i = 0; i < n; i++)
			h.file(`${bucket}/s${i}.jsonl`, line({ cwd: cwd(i) }), NOW - i * DAY);
		return h;
	};
	const read = async (h: Home) =>
		(await reader("claude-code"))(h.deps({}, "/home/u")).rows;
	const counted = (rows: HistoryResult["rows"]) =>
		rows.reduce((sum, r) => sum + r.sessions, 0);

	it("counts the transcripts past the newest five by name, without opening them", async () => {
		const h = seed(new Home("linux"), () => "/w/a", 8);

		expect(counted(await read(h))).toBe(8);
		expect(h.heads.map((x) => x.path).sort()).toEqual(
			[0, 1, 2, 3, 4].map((i) => `${bucket}/s${i}.jsonl`),
		);
		for (const i of [5, 6, 7])
			expect(h.opened.filter((p) => p === `${bucket}/s${i}.jsonl`)).toHaveLength(1);
	});

	it("leaves a subagent's agent- file out of the count and never opens it", async () => {
		const h = seed(new Home("linux"), () => "/w/a", 7);
		// Newer than every conversation, so it would be read first if it counted as one.
		h.file(`${bucket}/agent-1.jsonl`, line({ cwd: "/w/sub" }), NOW + DAY);
		h.file(`${bucket}/agent-2.jsonl`, line({ cwd: "/w/a" }), NOW - 30 * DAY);

		const rows = await read(h);

		expect(counted(rows)).toBe(7);
		expect(new Set(rows.map((r) => r.path))).toEqual(new Set(["/w/a"]));
		expect(h.opened.filter((p) => p.includes("agent-"))).toEqual([]);
	});

	it("counts only what it read when a bucket holds two folders", async () => {
		const h = seed(new Home("linux"), (i) => (i === 0 ? "/w/one" : "/w/two"), 8);

		expect(counted(await read(h))).toBe(5);
	});
});

describe("history order", () => {
	it("reads newest Codex rollout names before the 2000 file limit", async () => {
		const h = new Home("linux");
		h.file("/home/u/.codex/sessions/2025/01/01/rollout-0000.jsonl", codexMeta("/w/old"), NOW - DAY);
		for (let i = 1; i <= 2000; i++)
			h.file(`/home/u/.codex/sessions/2026/12/01/rollout-${String(i).padStart(4, "0")}.jsonl`, codexMeta("/w/new"), NOW - DAY);
		const got = (await reader("codex"))(h.deps({}, "/home/u"));
		expect([...new Set(got.rows.map((r) => r.path))]).toEqual(["/w/new"]);
		expect(h.heads).toHaveLength(2000);
	});


	it("interleaves archived rollouts with live names at the 2000 boundary", async () => {
		const h = new Home("linux");
		for (let i = 0; i < 2000; i++)
			h.file(`/home/u/.codex/sessions/2026/12/01/rollout-${String(i).padStart(4, "0")}.jsonl`, codexMeta(`/w/live-${i}`), NOW - DAY);
		h.file("/home/u/.codex/archived_sessions/rollout-9999.jsonl", codexMeta("/w/archive"), NOW - DAY);
		const got = await (await reader("codex"))(h.deps({}, "/home/u"));
		expect(got.rows).toHaveLength(2000);
		expect(got.rows.map((r) => r.path)).toContain("/w/archive");
		expect(got.rows.map((r) => r.path)).not.toContain("/w/live-0");
	});

	it("reads an older-named rollout resumed after the newest window", async () => {
		const h = new Home("linux");
		for (let i = 1; i <= 2000; i++)
			h.file(`/home/u/.codex/sessions/2026/12/01/rollout-${String(i).padStart(4, "0")}.jsonl`, codexMeta("/w/new"), NOW - DAY);
		h.file("/home/u/.codex/archived_sessions/rollout-0000.jsonl", codexMeta("/w/resumed"), NOW);
		const got = await (await reader("codex"))(h.deps({}, "/home/u"));
		expect(h.heads).toHaveLength(2001);
		expect(got.rows.map((r) => r.path)).toContain("/w/resumed");
	});

	it("reads the Claude bucket with the newest mtime first", async () => {
		const h = new Home("linux");
		h.dir("/home/u/.claude/projects/old", NOW - DAY);
		h.dir("/home/u/.claude/projects/new", NOW);
		h.file("/home/u/.claude/projects/old/s.jsonl", line({ cwd: "/w/old" }), NOW - DAY);
		h.file("/home/u/.claude/projects/new/s.jsonl", line({ cwd: "/w/new" }), NOW);
		(await reader("claude-code"))(h.deps({}, "/home/u"));
		expect(h.heads.map((v) => v.path)).toEqual(["/home/u/.claude/projects/new/s.jsonl", "/home/u/.claude/projects/old/s.jsonl"]);
	});
});

describe("OpenCode (#1239 (a) 6)", () => {
	it("finds a plain folder that only has global-project sessions", async () => {
		const h = new Home("linux");
		h.db("/home/u/.local/share/opencode/opencode.db", [
			...OPENCODE_DDL,
			ocProject("global", "/", 1),
			ocSession("global", "/w/plain", NOW - DAY),
		]);
		const got = (await reader("opencode"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/plain", NOW - DAY]]);
	});

	it("shows the newest session time, not a newer project time_updated", async () => {
		const h = new Home("linux");
		h.db("/home/u/.local/share/opencode/opencode.db", [
			...OPENCODE_DDL,
			ocProject("p", "/w/proj", NOW),
			ocSession("p", "/w/proj", NOW - 5 * DAY),
			ocSession("p", "/w/proj", NOW - 3 * DAY),
		]);
		const got = (await reader("opencode"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/proj", NOW - 3 * DAY]]);
	});

	it("skips archived sessions", async () => {
		const h = new Home("linux");
		h.db("/home/u/.local/share/opencode/opencode.db", [
			...OPENCODE_DDL,
			ocProject("p", "/w/live", 1),
			ocSession("p", "/w/live", NOW - DAY),
			ocSession("p", "/w/archived", NOW, NOW),
		]);
		const got = (await reader("opencode"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/live", NOW - DAY]]);
	});

	it("reads storage/session/<project>/*.json when there is no database", async () => {
		const h = new Home("linux");
		h.file("/home/u/.local/share/opencode/storage/session/p1/ses_1.json",
			JSON.stringify({ id: "ses_1", directory: "/w/legacy", time: { created: 1, updated: NOW - 2 * DAY } }));
		const got = (await reader("opencode"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/legacy", NOW - 2 * DAY]]);
	});
});

describe("a broken store is that agent's alone (#1239 (a) 8)", () => {
	const L = LAYOUTS.linux;
	const BROKEN = ["unknown-format", "unreadable"];

	async function withBroken(id: string, breakIt: (h: Home) => void) {
		const base = await readAll(seedAll(L), L);
		const h = seedAll(L);
		breakIt(h);
		const got = await readAll(h, L);
		const others = (r: Record<string, HistoryResult>) =>
			Object.fromEntries(Object.entries(r).filter(([k]) => k !== id));
		return { got, base, others };
	}

	it("an OpenCode db missing session.directory gives OpenCode unknown-format; other agents unchanged", async () => {
		const { got, base, others } = await withBroken("opencode", (h) =>
			h.db("/home/u/.local/share/opencode/opencode.db", [
				"CREATE TABLE project (id text, worktree text, time_updated integer, sandboxes text)",
				"CREATE TABLE session (id text, project_id text, time_updated integer, time_archived integer)",
				"INSERT INTO session VALUES ('s', 'p', 1, NULL)",
			]));
		expect(got.opencode?.status).toEqual({ state: "unknown-format" });
		expect(got.opencode?.rows).toEqual([]);
		expect(others(got)).toEqual(others(base));
	});

	it("a non-JSON transcript line gives Claude Code unknown-format or unreadable; other agents unchanged", async () => {
		const { got, base, others } = await withBroken("claude-code", (h) =>
			h.file("/home/u/.claude/projects/bucket-a/s1.jsonl", "this is not json\n", T.claude));
		expect(BROKEN).toContain(got["claude-code"]?.status.state);
		expect(got["claude-code"]?.rows).toEqual([]);
		expect(others(got)).toEqual(others(base));
	});
});

describe("each reader's own data folders (#1239)", () => {
	const rootsOf = async (platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>) => {
		const out: Record<string, string[]> = {};
		for (const r of historyRows()) out[r.id] = (await loadHistoryRoots(r.id))({ env, home, platform, join: posix.join });
		return out;
	};

	it("names exactly the folders each of the five readers reads on linux with no env", async () => {
		expect(await rootsOf("linux", "/home/u", {})).toEqual({
			antigravity: ["/home/u/.gemini/antigravity", "/home/u/.gemini/antigravity-cli"],
			"claude-code": ["/home/u/.claude"],
			codex: ["/home/u/.codex"],
			copilot: ["/home/u/.copilot"],
			opencode: ["/home/u/.local/share/opencode"],
		});
	});

	it("names exactly the folders each of the five readers reads on darwin with no env", async () => {
		expect(await rootsOf("darwin", "/Users/u", {})).toEqual({
			antigravity: ["/Users/u/.gemini/antigravity", "/Users/u/.gemini/antigravity-cli"],
			"claude-code": ["/Users/u/.claude"],
			codex: ["/Users/u/.codex"],
			copilot: ["/Users/u/.copilot"],
			opencode: ["/Users/u/.local/share/opencode"],
		});
	});

	it("moves each root to its env override on linux", async () => {
		const env = {
			CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x", COPILOT_HOME: "/p",
			GEMINI_HOME: "/gh", XDG_DATA_HOME: "/xd",
		};
		expect(await rootsOf("linux", "/home/u", env)).toEqual({
			antigravity: ["/gh/antigravity", "/gh/antigravity-cli"],
			"claude-code": ["/c"],
			codex: ["/x"],
			copilot: ["/p"],
			opencode: ["/xd/opencode"],
		});
	});

	it("rejects loadHistoryRoots for cursor, an agent with no reader file, as module not found for history/cursor.js", async () => {
		await expect(loadHistoryRoots("cursor")).rejects.toMatchObject({
			code: "ERR_MODULE_NOT_FOUND",
			message: expect.stringContaining("history/cursor.js"),
		});
	});
});

describe("one entry that can't be read", () => {
	const H = "/home/u";
	const PROJECTS = `${H}/.claude/projects`;
	const SESSIONS = `${H}/.codex/sessions/2026/12/01`;
	const OC = `${H}/.local/share/opencode`;
	const run = async (id: string, h: Home) => (await reader(id))(h.deps({}, H));
	const found = (...rows: [string, number][]) => ({
		status: { state: "found" },
		rows: rows.map(([path, lastUsed]) => ({ path, lastUsed, sessions: 1 })),
	});

	const claude = () =>
		new Home("linux")
			.dir(`${PROJECTS}/a`, NOW)
			.dir(`${PROJECTS}/b`, NOW - DAY)
			.file(`${PROJECTS}/a/s.jsonl`, line({ cwd: "/w/a" }), NOW - DAY)
			.file(`${PROJECTS}/b/s.jsonl`, line({ cwd: "/w/b" }), NOW - 2 * DAY);

	it("leaves a denied Claude bucket out and keeps the other folder", async () => {
		const h = claude().deny(`${PROJECTS}/a`);
		expect(await run("claude-code", h)).toEqual(found(["/w/b", NOW - 2 * DAY]));
	});

	it.each([
		["can't be dated", `${PROJECTS}/a/s.jsonl`],
		["can't be dated, by EPERM", `${PROJECTS}/a/s.jsonl`, "EPERM"],
	])("leaves a Claude transcript that %s out and keeps the other folder", async (_n, path, code) => {
		const h = claude().deny(path, code);
		expect(await run("claude-code", h)).toEqual(found(["/w/b", NOW - 2 * DAY]));
	});

	it("leaves a Claude transcript that can be dated but not opened out and keeps the other folder", async () => {
		const h = claude().denyOpen(`${PROJECTS}/a/s.jsonl`, "EPERM");
		expect(await run("claude-code", h)).toEqual(found(["/w/b", NOW - 2 * DAY]));
	});

	const codex = () =>
		new Home("linux")
			.file(`${SESSIONS}/rollout-a.jsonl`, codexMeta("/w/a"), NOW - DAY)
			.file(`${SESSIONS}/rollout-b.jsonl.zst`, codexMeta("/w/b"), NOW - 2 * DAY, { zst: true });

	it("leaves a Codex rollout that can't be dated out and keeps the other folder", async () => {
		const h = codex().deny(`${SESSIONS}/rollout-a.jsonl`);
		expect(await run("codex", h)).toEqual(found(["/w/b", NOW - 2 * DAY]));
	});

	it("leaves a denied Codex rollout out and keeps the other folder", async () => {
		const h = codex().denyOpen(`${SESSIONS}/rollout-a.jsonl`);
		expect(await run("codex", h)).toEqual(found(["/w/b", NOW - 2 * DAY]));
	});

	it("leaves a denied .zst rollout out and keeps the other folder", async () => {
		const h = codex().denyOpen(`${SESSIONS}/rollout-b.jsonl.zst`, "EPERM");
		expect(await run("codex", h)).toEqual(found(["/w/a", NOW - DAY]));
	});

	const db = (h: Home, name: string, path: string) =>
		h.db(`${OC}/${name}`, [...OPENCODE_DDL, ocProject("p", path, 1), ocSession("p", path, NOW - DAY)]);
	const oldSchema = [
		"CREATE TABLE project (id text, worktree text)",
		"CREATE TABLE session (id text)",
	];

	it("keeps the rows of one OpenCode db when the other is denied", async () => {
		const h = db(db(new Home("linux"), "opencode.db", "/w/a"), "opencode-beta.db", "/w/b");
		h.deny(`${OC}/opencode.db`);
		expect(await run("opencode", h)).toEqual(found(["/w/b", NOW - DAY]));
	});

	it("keeps the rows of one OpenCode db when the other has a schema it doesn't know", async () => {
		const h = db(new Home("linux"), "opencode-beta.db", "/w/b").db(`${OC}/opencode.db`, oldSchema);
		expect(await run("opencode", h)).toEqual(found(["/w/b", NOW - DAY]));
	});

	const session = (h: Home, id: string, directory: string) =>
		h.file(`${OC}/storage/session/p/${id}.json`, JSON.stringify({ id, directory, time: { updated: NOW - DAY } }));

	it("leaves a denied OpenCode session file out and keeps the other folder", async () => {
		const h = session(session(new Home("linux"), "ses_1", "/w/a"), "ses_2", "/w/b");
		h.deny(`${OC}/storage/session/p/ses_1.json`);
		expect(await run("opencode", h)).toEqual(found(["/w/b", NOW - DAY]));
	});

	it.each([
		["claude-code", "EACCES", () => claude().deny(`${PROJECTS}/a`).deny(`${PROJECTS}/b`)],
		["codex", "EPERM", () => codex().deny(`${SESSIONS}/rollout-a.jsonl`, "EPERM").deny(`${SESSIONS}/rollout-b.jsonl.zst`, "EPERM")],
		["opencode", "EACCES", () => db(db(new Home("linux"), "opencode.db", "/w/a"), "opencode-beta.db", "/w/b").deny(`${OC}/opencode.db`).deny(`${OC}/opencode-beta.db`)],
		["opencode", "EPERM", () => session(new Home("linux"), "ses_1", "/w/a").deny(`${OC}/storage/session/p/ses_1.json`, "EPERM")],
	])("answers unreadable with %s's code %s when no row could be read", async (id, reason, seed) => {
		expect(await run(id, seed())).toEqual({
			status: { state: "unreadable", reason },
			rows: [],
		});
	});

	it("answers unknown-format for a lone OpenCode db with a missing table", async () => {
		const h = new Home("linux").db(`${OC}/opencode.db`, [
			"CREATE TABLE project (id text, worktree text)",
		]);
		expect(await run("opencode", h)).toEqual({
			status: { state: "unknown-format" },
			rows: [],
		});
	});
});

describe("a Claude bucket with thousands of transcripts", () => {
	const PROJECTS = "/home/u/.claude/projects";
	const OLD = NOW - 30 * DAY;

	it.each([
		["the folder's own time, when that is later than the transcripts read", NOW - DAY, NOW - DAY],
		["the newest transcript read, when the folder's own time is older", NOW - 60 * DAY, OLD],
	])("counts all 5000, dates 200 and is last used at %s", async (_name, folder, lastUsed) => {
		const h = new Home("linux")
			.dir(`${PROJECTS}/big`, folder)
			.dir(`${PROJECTS}/small`, NOW)
			.file(`${PROJECTS}/small/s.jsonl`, line({ cwd: "/w/small" }), NOW - 40 * DAY);
		for (let i = 0; i < 5000; i++)
			h.file(`${PROJECTS}/big/s${i}.jsonl`, line({ cwd: "/w/big" }), OLD - i);

		const got = (await reader("claude-code"))(h.deps({}, "/home/u"));

		expect(got.status).toEqual({ state: "found" });
		expect([...got.rows].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
			{ path: "/w/big", lastUsed, sessions: 5000 },
			{ path: "/w/small", lastUsed: NOW - 40 * DAY, sessions: 1 },
		]);
		expect(h.stats.filter((p) => p.startsWith(`${PROJECTS}/big/`))).toHaveLength(200);
	});
});
