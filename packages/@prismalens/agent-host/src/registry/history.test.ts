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
	readonly dbs = new Map<string, string>();
	readonly opened: string[] = [];
	readonly heads: { path: string; maxBytes: number }[] = [];
	readonly zstReads: { path: string; maxBytes: number }[] = [];

	constructor(readonly os: Os) {
		this.P = pathOf(os);
	}

	private key = (p: string) => this.P.normalize(p);

	file(p: string, text: string, mtimeMs = NOW, extra: Partial<Entry> = {}) {
		this.files.set(this.key(p), { text, mtimeMs, ...extra });
		return this;
	}

	dir(p: string) {
		this.dirs.add(this.key(p));
		return this;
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
			if (!this.isDir(k)) return null;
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
			const f = this.files.get(k);
			if (f) return { mtimeMs: f.mtimeMs, isFile: true, isDirectory: false };
			if (this.isDir(k)) return { mtimeMs: NOW, isFile: false, isDirectory: true };
			return null;
		},
		readHead: (p, maxBytes) => {
			const k = this.key(p);
			this.opened.push(k);
			this.heads.push({ path: k, maxBytes });
			const f = this.files.get(k);
			if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			const size = f.size ?? f.text.length;
			return { text: f.text.slice(0, maxBytes), truncated: size > maxBytes };
		},
		firstLineZst: (p, maxBytes) => {
			const k = this.key(p);
			this.opened.push(k);
			this.zstReads.push({ path: k, maxBytes });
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

const GOOSE_DDL = [
	"CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP, archived_at TIMESTAMP, project_id TEXT)",
];
let gsSeq = 0;
const gooseSession = (dir: string, updated: string, archived: string | null = null) =>
	`INSERT INTO sessions (id, working_dir, created_at, updated_at, archived_at) VALUES ('g${++gsSeq}', '${dir}', '${updated}', '${updated}', ${archived ? `'${archived}'` : "NULL"})`;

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
	gemini: NOW - 4 * DAY,
	agy: Date.UTC(2026, 10, 3, 1, 42, 30, 789),
	copilot: Date.UTC(2026, 10, 25, 22, 19, 19, 553),
	goose: Date.UTC(2026, 10, 25, 22, 27, 35),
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
	const geminiKey = L.os === "win32" ? L.w("gemini").toLowerCase() : L.w("gemini");
	h.file(J(".gemini", "projects.json"), JSON.stringify({ projects: { [geminiKey]: "gem" } }));
	h.file(J(".gemini", "tmp", "gem", "chats", "session-1.json"), "{}", T.gemini);
	h.db(J(".gemini", "antigravity", "conversation_summaries.db"), [
		...AGY_DDL,
		agyConv([L.uri("agy")], "2026-11-03 01:42:30.7893852+00:00"),
	]);
	h.db(J(".copilot", "session-store.db"), [
		...COPILOT_DDL,
		cpSession(L.w("copilot"), "2026-11-25T22:19:19.553Z"),
	]);
	const gooseDb =
		L.os === "win32"
			? h.P.join(L.env.APPDATA as string, "Block", "goose", "data", "sessions", "sessions.db")
			: J(".local", "share", "goose", "sessions", "sessions.db");
	h.db(gooseDb, [...GOOSE_DDL, gooseSession(L.w("goose"), "2026-11-25 22:27:35")]);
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
	it("registers exactly the seven agents with a reader, and their root env vars", () => {
		expect(historyRows().map((r) => r.id).sort()).toEqual(
			["antigravity", "claude-code", "codex", "copilot", "gemini", "goose", "opencode"],
		);
		expect(historyEnvKeys().sort()).toEqual(
			["APPDATA", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "GEMINI_CLI_HOME", "GEMINI_HOME", "GOOSE_PATH_ROOT", "OPENCODE_DB", "XDG_DATA_HOME"],
		);
	});

	it("loads a function reader for each of the seven rows", async () => {
		const kinds = await Promise.all(historyRows().map(async (r) => [r.id, typeof (await loadHistoryReader(r.id))]));
		expect(kinds.sort()).toEqual(
			["antigravity", "claude-code", "codex", "copilot", "gemini", "goose", "opencode"].map((id) => [id, "function"]),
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
		gemini: [[L.os === "win32" ? L.w("gemini").toLowerCase() : L.w("gemini"), T.gemini]],
		antigravity: [[L.w("agy"), T.agy]],
		copilot: [[L.w("copilot"), T.copilot]],
		goose: [[L.w("goose"), T.goose]],
	});

	it.each(["linux", "win32"] as const)("returns exactly the expected {agent, path, lastUsed} rows on %s", async (os) => {
		const L = LAYOUTS[os];
		const got = await readAll(seedAll(L), L);
		// A reader may hand back `C:/x` for `file:///C:/x`; the scan's walk normalises separators.
		const P = pathOf(os);
		const rows = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.rows.map((x) => [P.normalize(x.path), x.lastUsed])]));
		const states = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.status.state]));
		expect(rows).toEqual(expected(L));
		expect(Object.values(states)).toEqual(Array(7).fill("found"));
	});

	it("returns exactly the expected rows on darwin for every reader whose macOS root is confirmed", async () => {
		const L = LAYOUTS.darwin;
		const got = await readAll(seedAll(L), L);
		const { goose: _unconfirmed, ...want } = expected(L);
		const { goose: _g, ...have } = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, pathsOf(v)]));
		expect(have).toEqual(want);
	});
	it.skip("goose on darwin: the spec marks its macOS data dir unconfirmed, so no expected root to seed", () => {});

	it("answers not-installed for an agent whose root is absent, with no rows", async () => {
		const L = LAYOUTS.linux;
		const got = await readAll(new Home("linux"), L);
		expect(Object.values(got).map((r) => [r.status.state, r.rows.length])).toEqual(
			Array(7).fill(["not-installed", 0]),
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
		["gemini", "GEMINI_CLI_HOME", "/alt/gemhome", "/home/u/.gemini",
			(h: Home, r: string) => h.file(`${r}/.gemini/projects.json`, JSON.stringify({ projects: { "/w/moved": "m" } }))
				.file(`${r}/.gemini/tmp/m/chats/c.json`, "{}", T.claude)],
		["opencode", "XDG_DATA_HOME", "/alt/xdg", "/home/u/.local/share/opencode",
			(h: Home, r: string) => h.db(`${r}/opencode/opencode.db`, [...OPENCODE_DDL, ocProject("p", "/w/moved", 1), ocSession("p", "/w/moved", T.claude)])],
		["goose", "GOOSE_PATH_ROOT", "/alt/goose", "/home/u/.local/share/goose",
			(h: Home, r: string) => h.db(`${r}/data/sessions/sessions.db`, [...GOOSE_DDL, gooseSession("/w/moved", new Date(T.claude).toISOString().slice(0, 19).replace("T", " "))])],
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

	it("gemini finds the macOS sandbox root ~/.cache/.gemini", async () => {
		const h = new Home("darwin");
		h.file("/Users/u/.cache/.gemini/projects.json", JSON.stringify({ projects: { "/w/sandboxed": "sb" } }));
		h.file("/Users/u/.cache/.gemini/tmp/sb/chats/c.json", "{}", T.gemini);
		const got = (await reader("gemini"))(h.deps({}, "/Users/u"));
		expect(pathsOf(got)).toEqual([["/w/sandboxed", T.gemini]]);
		expect(got.status).toEqual({ state: "found" });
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

describe("Codex mtime order (#1239 (a) 5)", () => {
	it("finds a session created 90 days ago and modified today behind 2,000 newer-created files, and drops the 2,001st newest", async () => {
		const h = new Home("linux");
		h.file("/home/u/.codex/sessions/2026/09/03/rollout-old.jsonl", codexMeta("/w/resumed"), NOW);
		for (let i = 0; i < 2000; i++)
			h.file(`/home/u/.codex/sessions/2026/11/${String(1 + (i % 28)).padStart(2, "0")}/rollout-${i}.jsonl`, codexMeta("/w/other"), NOW - DAY - i);
		h.file("/home/u/.codex/sessions/2026/12/02/rollout-stale.jsonl", codexMeta("/w/dropped"), NOW - 50 * DAY);
		const got = (await reader("codex"))(h.deps({}, "/home/u"));
		const byPath = Object.fromEntries(got.rows.map((r) => [r.path, r.lastUsed]));
		expect(byPath["/w/resumed"]).toBe(NOW);
		expect(byPath["/w/dropped"]).toBe(undefined);
		expect(Object.keys(byPath).sort()).toEqual(["/w/other", "/w/resumed"]);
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

describe("Gemini slots (#1239 (a) 7)", () => {
	it("gives a .project_root slot with no chats lastUsed null", async () => {
		const h = new Home("linux");
		h.file("/home/u/.gemini/tmp/abc123/.project_root", "/w/nochats");
		const got = (await reader("gemini"))(h.deps({}, "/home/u"));
		expect(pathsOf(got)).toEqual([["/w/nochats", null]]);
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

	it("a corrupt projects.json gives Gemini unknown-format or unreadable; other agents unchanged", async () => {
		const { got, base, others } = await withBroken("gemini", (h) =>
			h.file("/home/u/.gemini/projects.json", "{ not json"));
		expect(BROKEN).toContain(got.gemini?.status.state);
		expect(got.gemini?.rows).toEqual([]);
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

	it("names exactly the folders each of the seven readers reads on linux with no env", async () => {
		expect(await rootsOf("linux", "/home/u", {})).toEqual({
			antigravity: ["/home/u/.gemini/antigravity", "/home/u/.gemini/antigravity-cli"],
			"claude-code": ["/home/u/.claude"],
			codex: ["/home/u/.codex"],
			copilot: ["/home/u/.copilot"],
			gemini: ["/home/u/.gemini", "/home/u/.cache/.gemini"],
			goose: ["/home/u/.local/share/goose"],
			opencode: ["/home/u/.local/share/opencode"],
		});
	});

	it("adds goose's Application Support data folder on darwin", async () => {
		expect(await rootsOf("darwin", "/Users/u", {})).toEqual({
			antigravity: ["/Users/u/.gemini/antigravity", "/Users/u/.gemini/antigravity-cli"],
			"claude-code": ["/Users/u/.claude"],
			codex: ["/Users/u/.codex"],
			copilot: ["/Users/u/.copilot"],
			gemini: ["/Users/u/.gemini", "/Users/u/.cache/.gemini"],
			goose: ["/Users/u/.local/share/goose", "/Users/u/Library/Application Support/Block/goose/data"],
			opencode: ["/Users/u/.local/share/opencode"],
		});
	});

	it("moves each root to its env override on linux", async () => {
		const env = {
			CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x", COPILOT_HOME: "/p", GEMINI_CLI_HOME: "/gc",
			GEMINI_HOME: "/gh", GOOSE_PATH_ROOT: "/g", XDG_DATA_HOME: "/xd",
		};
		expect(await rootsOf("linux", "/home/u", env)).toEqual({
			antigravity: ["/gh/antigravity", "/gh/antigravity-cli"],
			"claude-code": ["/c"],
			codex: ["/x"],
			copilot: ["/p"],
			gemini: ["/gc/.gemini", "/home/u/.cache/.gemini"],
			goose: ["/g/data"],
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
