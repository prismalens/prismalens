// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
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
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runMigrations } from "@prismalens/database/migrator";
import { afterEach, beforeEach, expect, it } from "vitest";

const CLI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN_TS = join(CLI_DIR, "bin", "prismalens.ts");
const TSX_IMPORT = pathToFileURL(
	createRequire(import.meta.url).resolve("tsx"),
).href;
const DAY = 86_400_000;
const MARKER = `${JSON.stringify({
	format: 1,
	instanceId: "11111111-2222-4333-8444-555555555555",
	port: 6473,
	createdBy: "0.6.0+source",
	createdAt: "2026-01-01T00:00:00.000Z",
})}\n`;

let root: string;
let home: string;
let osTemp: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-clean-cli-"));
	home = join(root, "home");
	osTemp = join(root, "os-temp");
	mkdirSync(osTemp);
	put(join(home, "home.json"), MARKER);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

function put(path: string, content: string, ageMs = 0): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	const when = new Date(Date.now() - ageMs);
	utimesSync(path, when, when);
	return path;
}

/** Ages folders after their files are written; a write would refresh them. */
function age(ms: number, ...paths: string[]): void {
	const when = new Date(Date.now() - ms);
	for (const path of paths) utimesSync(path, when, when);
}

const contents = (paths: string[]) =>
	paths.map((path) => (existsSync(path) ? readFileSync(path, "utf8") : null));

function cliEnv(): Record<string, string> {
	const user = join(root, "user");
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined) continue;
		if (/^(VITEST|JEST_WORKER_ID|PRISMALENS_.*|FORCE_COLOR)$/.test(key))
			continue;
		env[key] = value;
	}
	Object.assign(env, {
		CONSOLA_LEVEL: "3",
		NO_COLOR: "1",
		HOME: user,
		USERPROFILE: user,
		APPDATA: join(root, "appdata"),
		LOCALAPPDATA: join(root, "localappdata"),
		XDG_CONFIG_HOME: join(root, "xdg-config"),
		XDG_DATA_HOME: join(root, "xdg-data"),
		XDG_STATE_HOME: join(root, "xdg-state"),
		XDG_CACHE_HOME: join(root, "xdg-cache"),
		CODEX_HOME: join(root, "codex"),
		TEMP: osTemp,
		TMP: osTemp,
		TMPDIR: osTemp,
		GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
		GIT_TERMINAL_PROMPT: "0",
		GIT_AUTHOR_NAME: "T",
		GIT_AUTHOR_EMAIL: "t@t.local",
		GIT_COMMITTER_NAME: "T",
		GIT_COMMITTER_EMAIL: "t@t.local",
	});
	return env;
}

function pl(command: string) {
	return spawnSync(
		process.execPath,
		["--import", TSX_IMPORT, BIN_TS, command, "--home", home],
		{
			cwd: root,
			env: cliEnv(),
			encoding: "utf8",
			timeout: 60_000,
			windowsHide: true,
		},
	);
}

const clean = () => pl("clean");

/** Exit 0 and one stdout line, the byte count: no prompt and no other report. */
function expectFreed(result: ReturnType<typeof clean>, bytes: number): void {
	expect({ status: result.status, stderr: result.stderr }).toEqual({
		status: 0,
		stderr: "",
	});
	const lines = result.stdout.split(/\r?\n/).filter((line) => line.trim());
	expect(lines).toHaveLength(1);
	expect(lines[0]?.replace(/^\W*(\[\w+\]\s*)?/, "").trimEnd()).toBe(
		`Freed ${bytes} bytes.`,
	);
}

it("pl clean on a home without a database removes all cache, old tmp and backups beyond 3, and reports their bytes", () => {
	const removed = [
		put(join(home, "cache", "images", "a.bin"), "i".repeat(11)),
		put(join(home, "cache", "images", "a.json"), "j".repeat(13)),
		put(join(home, "cache", "update", "check.json"), "é".repeat(9)), // 18 bytes
		put(join(home, "cache", "other", "deep", "f"), "o".repeat(19)),
		put(join(home, "tmp", "old-file"), "t".repeat(23), 2 * DAY),
		put(join(home, "tmp", "old-dir", "f"), "d".repeat(29), 2 * DAY),
		put(join(osTemp, "prismalens-old", "f"), "p".repeat(31), 2 * DAY),
	];
	age(2 * DAY, join(home, "tmp", "old-dir"), join(osTemp, "prismalens-old"));
	const backups = [1, 2, 3, 4, 5].map((ms) =>
		put(
			join(home, "data", "backups", `prismalens.a-b.${ms}.db`),
			"b".repeat(36 + ms),
		),
	);
	const kept = [
		join(home, "home.json"),
		...backups.slice(2),
		put(join(home, "data", "attachments", "a1"), "attachment", 30 * DAY),
		put(join(home, "config", "channel.json"), '{"channel":"stable"}', 30 * DAY),
		put(join(home, "PRISMALENS_ENCRYPTION_KEY_FILE"), "key", 30 * DAY),
		put(join(home, "config", "secrets", "s"), "secret", 30 * DAY),
		put(join(home, "repos", "r.git", "HEAD"), "ref", 30 * DAY),
		put(join(home, "agents", "codex", "auth.json"), "agent", 30 * DAY),
		put(join(home, "logs", "service.log"), "log line\n", 30 * DAY),
		put(join(home, "unrelated.txt"), "mine", 30 * DAY),
		put(join(home, "tmp", "young"), "young"),
		put(join(osTemp, "other-old"), "not ours", 30 * DAY),
	];
	const before = contents(kept);
	expect(contents([...removed, ...backups]).includes(null)).toBe(false);
	expect(existsSync(join(home, "data", "prismalens.db"))).toBe(false);

	// cache 11+13+18+19, tmp 23+29, OS temp 31, backups 37+38
	expectFreed(clean(), 219);

	expect(removed.map((path) => existsSync(path))).toEqual(
		removed.map(() => false),
	);
	expect(backups.map((path) => existsSync(path))).toEqual([
		false,
		false,
		true,
		true,
		true,
	]);
	expect(contents(kept)).toEqual(before);
	expect(existsSync(join(home, "data", "prismalens.db"))).toBe(false);
}, 60_000);

it("pl clean during an unsettled update trial with an unclassified run receipt keeps every byte of both and still empties the cache", () => {
	const trial = join(home, "state", "update", "trial");
	const run = join(home, "state", "runs", "run-1");
	const kept = [
		put(
			join(trial, "trial.json"),
			'{"from":"0.6.0","to":"0.6.1","channel":"stable","startedAt":"2026-01-01T00:00:00.000Z"}',
			30 * DAY,
		),
		put(join(trial, "prismalens.db"), "snapshot db", 30 * DAY),
		put(join(trial, "prismalens.db-wal"), "snapshot wal", 30 * DAY),
		put(join(run, "harness.pid"), '{"pid":2147483000,"startedAt":1}', 30 * DAY),
		put(join(run, "config", "settings.json"), "agent config", 30 * DAY),
		put(join(run, "gh", "hosts.yml"), "gh token", 30 * DAY),
	];
	age(30 * DAY, trial, join(run, "config"), join(run, "gh"), run);
	const removed = [
		put(join(home, "cache", "images", "a.bin"), "i".repeat(41)),
		put(join(home, "cache", "update", "check.json"), "u".repeat(43)),
	];
	const listing = () =>
		readdirSync(join(home, "state"), { recursive: true }).map(String).sort();
	const before = { listing: listing(), contents: contents(kept) };
	expect(before.contents.includes(null)).toBe(false);
	expect(existsSync(join(home, "state", "update", "outcome.json"))).toBe(false);

	expectFreed(clean(), 84);

	expect(removed.map((path) => existsSync(path))).toEqual([false, false]);
	expect({ listing: listing(), contents: contents(kept) }).toEqual(before);
}, 60_000);

it("pl clean --home with a database removes only the completed run's config and the cache, reports their bytes, creates no file and leaves the database as it was", async () => {
	const database = join(home, "data", "prismalens.db");
	mkdirSync(dirname(database), { recursive: true });
	await runMigrations({ databaseFile: database });
	const runs = [
		{ id: "run-active", status: "running", endReason: null },
		{ id: "run-completed", status: "completed", endReason: null },
		{ id: "run-interrupted", status: "failed", endReason: "interrupted" },
	];
	const rows = () => {
		const db = new DatabaseSync(database, { readOnly: true });
		try {
			return db
				.prepare("SELECT * FROM threads ORDER BY id")
				.all()
				.map((row) => ({ ...row }));
		} finally {
			db.close();
		}
	};
	const db = new DatabaseSync(database);
	const insert = db.prepare(
		"INSERT INTO threads (id, status, endReason, updatedAt) VALUES (?, ?, ?, ?)",
	);
	for (const run of runs)
		insert.run(run.id, run.status, run.endReason, "2026-01-01T00:00:00.000Z");
	db.close();

	const config = (id: string) => join(home, "state", "runs", id, "config");
	const files = (id: string, size: number) => [
		put(join(config(id), "settings.json"), "s".repeat(size), 30 * DAY),
		put(join(config(id), "nested", "f"), "n".repeat(size + 2), 30 * DAY),
	];
	const kept = [
		join(home, "home.json"),
		...files("run-active", 101),
		...files("run-interrupted", 103),
		...runs.map(({ id }) =>
			put(join(home, "data", "runs", id, "events.jsonl"), id, 30 * DAY),
		),
	];
	const removed = [
		...files("run-completed", 47),
		put(join(home, "cache", "images", "a.bin"), "i".repeat(53)),
		put(join(home, "cache", "update", "check.json"), "u".repeat(59)),
	];
	const listing = () =>
		readdirSync(home, { recursive: true, withFileTypes: true })
			.filter((entry) => !entry.isDirectory())
			.map((entry) => relative(home, join(entry.parentPath, entry.name)))
			// SQLite's own side files of a WAL database, which a read may leave.
			.filter((path) => !/prismalens\.db-(wal|shm)$/.test(path))
			.sort();
	const digest = () =>
		createHash("sha256").update(readFileSync(database)).digest("hex");
	const before = {
		listing: listing(),
		contents: contents(kept),
		digest: digest(),
		rows: rows(),
	};
	expect(before.contents.includes(null)).toBe(false);
	expect(before.rows).toHaveLength(runs.length);

	// config 47+49, cache 53+59
	expectFreed(clean(), 208);

	expect(removed.map((path) => existsSync(path))).toEqual(
		removed.map(() => false),
	);
	const gone = new Set(removed.map((path) => relative(home, path)));
	expect({
		listing: listing(),
		contents: contents(kept),
		digest: digest(),
		rows: rows(),
	}).toEqual({
		...before,
		listing: before.listing.filter((path) => !gone.has(path)),
	});
}, 60_000);

it("pl clean keeps user data and removes exactly the expired items, after pl doctor listed the dirty orphan worktree and its discard command", async () => {
	root = realpathSync.native(root);
	home = join(root, "home");
	osTemp = join(root, "os-temp");
	put(join(root, "gitconfig"), "");

	const database = join(home, "data", "prismalens.db");
	mkdirSync(dirname(database), { recursive: true });
	await runMigrations({ databaseFile: database });

	const git = (args: string[], cwd: string) =>
		execFileSync("git", args, { cwd, env: cliEnv() }).toString().trim();
	const remote = join(root, "remote.git");
	const repo = join(root, "repo");
	git(["init", "-q", "--bare", "-b", "main", remote], root);
	git(["init", "-q", "-b", "main", repo], root);
	put(join(repo, "a.txt"), "v1");
	put(join(repo, "nested", "b.txt"), "a longer second file\n");
	git(["add", "."], repo);
	git(["commit", "-q", "-m", "init"], repo);
	git(["remote", "add", "origin", remote], repo);
	git(["push", "-q", "origin", "main"], repo);
	const worktree = (id: string) => {
		const dir = join(home, "worktrees", `pl-${id}`);
		git(["worktree", "add", "-q", "--detach", dir, "HEAD"], repo);
		git(["worktree", "lock", "--reason", `prismalens run ${id}`, dir], repo);
		return dir;
	};
	const registered = (dir: string) =>
		git(["worktree", "list", "--porcelain"], repo)
			.split(/\r?\n/)
			.includes(`worktree ${dir.replaceAll("\\", "/")}`);
	const gone = worktree("clean");
	const dirty = worktree("dirty");
	put(join(dirty, "new.txt"), "uncommitted agent work");
	age(30 * DAY, gone, dirty);

	const staleDir = join(home, "tmp", "old-dir");
	const removed = [
		put(join(home, "cache", "images", "aged.bin"), "a".repeat(11), 8 * DAY),
		put(join(home, "cache", "images", "fresh.bin"), "f".repeat(13)),
		put(join(home, "tmp", "old-file"), "t".repeat(17), 2 * DAY),
		put(join(staleDir, "f"), "d".repeat(19), 2 * DAY),
		put(join(home, "data", "backups", "prismalens.a-b.1.db"), "b".repeat(23)),
		put(join(home, "data", "backups", "prismalens.a-b.2.db"), "b".repeat(29)),
		...["a.txt", ".git", join("nested", "b.txt")].map((f) => join(gone, f)),
	];
	age(2 * DAY, staleDir);
	for (const ms of [3, 4, 5])
		put(
			join(home, "data", "backups", `prismalens.a-b.${ms}.db`),
			"b".repeat(30 + ms),
		);
	put(join(home, "tmp", "young"), "young");
	put(join(home, "agents", "instances", "orphan", "home", "auth.json"), "x");
	for (const [id, days] of [
		["orphan-8d", 8],
		["orphan-1d", 1],
	] as const) {
		const run = join(home, "data", "runs", id);
		put(join(run, "transcript.jsonl"), id, days * DAY);
		age(days * DAY, run);
	}

	const files = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
			const path = join(dir, entry.name);
			return entry.isDirectory() ? files(path) : [path];
		});
	/** Every file under the home, with its bytes; SQLite's side files aside. */
	const inventory = () =>
		Object.fromEntries(
			files(home)
				.filter((path) => !/prismalens\.db-(wal|shm)$/.test(path))
				.sort()
				.map((path) => [
					relative(home, path),
					createHash("sha256").update(readFileSync(path)).digest("hex"),
				]),
		);
	const before = inventory();
	expect(removed.map((path) => relative(home, path) in before)).toEqual(
		removed.map(() => true),
	);
	const freed = removed.reduce((sum, path) => sum + lstatSync(path).size, 0);
	expect([registered(gone), registered(dirty)]).toEqual([true, true]);

	const doctor = pl("doctor");
	const report = `${doctor.stdout}${doctor.stderr}`;
	expect(report).toContain(dirty);
	const command = report
		.split(/\r?\n/)
		.map((line) => /\bgit\s+-C\s+.*\bworktree remove\b.*$/.exec(line)?.[0].trim())
		.find((line) => line?.includes(dirty));
	expect(command, report).toContain(dirty);
	expect(report).not.toContain(gone);
	// Windows names the shell: the command's quoting is PowerShell's.
	const hint =
		process.platform === "win32"
			? "To discard it, run in PowerShell: "
			: "To discard it: ";
	const kept = [
		`Kept ${dirty} with local changes or unpushed commits. ${hint}${command}`,
	];
	const keptLines = (output: string) =>
		output
			.split(/\r?\n/)
			.map((line) => line.replace(/^\W*(\[\w+\]\s*)?/, "").trimEnd())
			.filter((line) => line.startsWith("Kept "));
	expect(keptLines(report)).toEqual(kept);
	// Doctor only reports: nothing seeded changed or went.
	expect(inventory()).toMatchObject(before);
	expect([registered(gone), registered(dirty)]).toEqual([true, true]);
	const beforeClean = inventory();

	const result = clean();
	expect(result.status, result.stderr).toBe(0);
	expect(keptLines(result.stdout)).toEqual(kept);
	expect(
		result.stdout
			.split(/\r?\n/)
			.map((line) => line.replace(/^\W*(\[\w+\]\s*)?/, "").trimEnd())
			.filter((line) => line.startsWith("Freed ")),
		result.stdout,
	).toEqual([`Freed ${freed} bytes.`]);

	const dropped = new Set(removed.map((path) => relative(home, path)));
	expect(inventory()).toEqual(
		Object.fromEntries(
			Object.entries(beforeClean).filter(([path]) => !dropped.has(path)),
		),
	);
	expect([existsSync(gone), existsSync(staleDir)]).toEqual([false, false]);
	expect([registered(gone), registered(dirty)]).toEqual([false, true]);

	// The command doctor printed really discards the dirty worktree.
	const discard = spawnSync(command as string, {
		// The shell a user pastes it into; its quoting is not cmd.exe's.
		shell: process.platform === "win32" ? "powershell.exe" : true,
		cwd: root,
		env: cliEnv(),
		encoding: "utf8",
	});
	expect(discard.status, `${command}\n${discard.stderr}`).toBe(0);
	expect([existsSync(dirty), registered(dirty)]).toEqual([false, false]);
}, 150_000);

it("pl clean reports a fresh temporary secret file path without printing its value or deleting it", () => {
	const syntheticValue = "synthetic-secret-value-do-not-print";
	const secretPath = put(
		join(home, "tmp", `pl-secret-${randomUUID()}`, "value"),
		syntheticValue,
	);

	const result = clean();
	expect({ status: result.status, stderr: result.stderr }).toEqual({
		status: 0,
		stderr: "",
	});
	expect(result.stdout).toContain(`Temporary secret file: ${secretPath}`);
	expect(`${result.stdout}\n${result.stderr}`).not.toContain(syntheticValue);
	expect(existsSync(secretPath)).toBe(true);
	expect(readFileSync(secretPath, "utf8")).toBe(syntheticValue);
}, 60_000);
