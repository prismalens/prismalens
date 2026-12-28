#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// An update between two installed packs, cut at every crash point. Each case installs the old pack
// and a home with made-up rows, starts the update, stops the processes at one exact point, starts
// PrismaLens again and checks which version runs and that its database is wholly old or wholly new.
//   node scripts/lib/crash-rollback-proof.mjs <dir-with-app-tarball> <standalone|service|upgrade> [case id... | <part>/<parts>]
// standalone: Install and restart from `pl up`. service: the same under systemd. upgrade: `pl upgrade`.
// Killing processes keeps what they wrote; a disk that loses unsynced writes is not shown here.
import { execFile, spawn, spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { fillHome } from "../../apps/runtime/test/scenarios/support/used-home.ts";
import { archiveRoot } from "../install/package-manifests.mjs";
import {
	buildArchive,
	ownTarget,
	publishToMirror,
	retagArchive,
	tarballVersion,
} from "./launcher-mirror.mjs";
import { disposableUserRefusal, until } from "./service-proof-log.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLER = resolve(HERE, "../install/install.sh");
const UNIT = "prismalens.service";
// One per account, so several can run beside each other on one machine.
const PORT = 3192 + (process.getuid?.() ?? 0) % 100;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const MIGRATION = "29990101000000_crash_proof";
const UNREADABLE = "29990101000000_crash_proof_unreadable";
const NEW_ROWS = 500;

const [, , tarballs = "", mode = "", ...only] = process.argv;
const SERVICE = mode !== "standalone";

// --- the packs --------------------------------------------------------------

const dir = resolve(tarballs);
const tarball = join(
	dir,
	readdirSync(dir).find((f) => /^prismalens-\d.*\.tgz$/.test(f)) ?? "",
);
const OLD = tarballVersion(tarball);
const [major, minor, patch] = OLD.split(/[.-]/).map(Number);
const NEW = `${major}.${minor}.${patch + 1}`;
/** Migrates, and then can't read the database it made. */
const BAD = `${major}.${minor + 1}.0`;

const work = realpathSync(mkdtempSync(join(tmpdir(), "pl-crash-proof-")));
const home = join(work, "home");
const databaseFile = join(home, "data", "prismalens.db");
const mirror = join(work, "mirror");
const traps = join(work, "traps");
const temp = join(work, "tmp");
const shims = join(work, "shims");
const saved = join(work, "saved");
const outputLog = join(work, "output.log");
const dataRoot = join(homedir(), ".local", "share", "prismalens");
const binDir = join(homedir(), ".local", "bin");
const bin = join(binDir, "pl");
const library = join(work, "crash-trap.so");
const trapEnv = { LD_PRELOAD: library, CRASH_TRAPS: traps, TMPDIR: temp };
const env = {
	HOME: homedir(),
	PATH: `${shims}:/usr/bin:/bin:/usr/sbin:/sbin`,
	SHELL: "/bin/bash",
	XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
	PRISMALENS_HOME: home,
	PRISMALENS_PORT: String(PORT),
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_RELEASE_BASE_URL: pathToFileURL(mirror).href,
	...trapEnv,
};
/** For this script's own commands, which no trap and no crash may reach. */
const { LD_PRELOAD: _l, CRASH_TRAPS: _c, ...plainEnv } = env;

const say = (m) => console.log(`[crash] ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}
const same = (what, got, want) =>
	check(
		isDeepStrictEqual(got, want),
		`${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`,
	);
const run = (file, args, extra = {}) => {
	const r = spawnSync(file, args, {
		env: { ...plainEnv, ...extra },
		encoding: "utf8",
		timeout: 300_000,
	});
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const must = (file, args, extra) => {
	const r = run(file, args, extra);
	check(
		r.code === 0,
		`${basename(file)} ${args.join(" ")}: ${r.out.slice(-1_500)}`,
	);
	return r.out;
};
const systemctl = (...args) => run("systemctl", ["--user", ...args]);

/** This build as release `v`, with one more migration. */
function release(archive, v, name, sql) {
	const retagged = retagArchive(archive, v, work);
	const root = archiveRoot(v, ownTarget());
	must("tar", ["-xzf", retagged, "-C", work]);
	const schema = join(work, root, "app/dist/prisma/sqlite/schema");
	check(existsSync(schema), "the archive has no migrations folder");
	mkdirSync(join(schema, name));
	writeFileSync(join(schema, name, "migration.sql"), sql);
	must("tar", ["-czf", retagged, "-C", work, root]);
	rmSync(join(work, root), { recursive: true });
	publishToMirror(mirror, retagged, v);
	rmSync(retagged);
}

// --- crash points -----------------------------------------------------------

const programOf = (v) => `*/runtime/${v}/node/bin/node`;
const rule = (id, op, exe, path, side, more = {}) => ({
	id,
	op,
	exe,
	path,
	side,
	nth: 1,
	action: "stop",
	once: true,
	...more,
});
const COMMIT = "*/state/update/outcome.json";
/** In the order an update passes them; `v` is the version it installs. */
const at = {
	download: () => "download",
	install: (v) => rule("install", "rename", "*", `*/runtime/${v}`, "before"),
	beforeSwitch: () =>
		rule("before-switch", "rename", "*", "*/.local/bin/pl", "before"),
	betweenWrappers: () =>
		rule(
			"between-wrappers",
			"rename",
			"*",
			"*/.local/bin/prismalens",
			"before",
		),
	beforeMigration: (v, more) =>
		rule(
			"before-migration",
			"link",
			programOf(v),
			"*/run/prismalens.lock",
			"after",
			more,
		),
	backup: (v) =>
		rule("backup", "rename", programOf(v), "*/data/backups/*.db", "before"),
	// Six writes into the migration's own commit: the log's header, two pages and half of a third.
	duringMigration: (v, more) =>
		rule(
			"during-migration",
			"write",
			programOf(v),
			"*/data/prismalens.db-wal",
			"after",
			{ nth: 6, ...more },
		),
	// The migration is whole in the write-ahead log, and three of its writes reached the database.
	checkpoint: (v, more) =>
		rule(
			"checkpoint",
			"write",
			programOf(v),
			"*/data/prismalens.db",
			"after",
			{ nth: 3, ...more },
		),
	beforeCommit: (v, more) =>
		rule("before-commit", "rename", programOf(v), COMMIT, "before", more),
	afterCommit: (v, more) =>
		rule("after-commit", "rename", programOf(v), COMMIT, "after", more),
	answers: () => "answers",
	restoreStaged: (v) =>
		rule(
			"restore-before-staged",
			"rename",
			programOf(v),
			"*/data/prismalens.db.restore",
			"before",
		),
	restoreSwap: (v) =>
		rule(
			"restore-before-swap",
			"rename",
			programOf(v),
			"*/data/prismalens.db",
			"before",
		),
	// The old file is back, and the failed version's write-ahead log is still beside it.
	restoreHalf: (v) =>
		rule(
			"restore-half",
			"rename",
			programOf(v),
			"*/data/prismalens.db",
			"after",
		),
	switchBackWrite: () =>
		rule(
			"switch-back-write",
			"write",
			programOf(OLD),
			"*/.local/bin/pl*",
			"before",
		),
	switchBackHalf: () =>
		rule(
			"switch-back-half",
			"rename",
			programOf(OLD),
			"*/.local/bin/prismalens",
			"before",
		),
};
const KILL = { action: "kill" };
const EVERY_START = { action: "kill", once: false };
const old = { runs: OLD, data: "old" };
const next = { runs: NEW, data: "new" };

/**
 * `traps` are passed in order; the last one is the crash. `power` ends every process there, as when
 * the machine goes down, and then starts PrismaLens the way it starts on that path. Without it only
 * the new version dies and whoever judges the update goes on.
 */
const powerCases = [
	["download", [at.download()], old],
	["install", [at.install(NEW)], old],
	["before-switch", [at.beforeSwitch()], old],
	["between-wrappers", [at.betweenWrappers()], next],
	["before-migration", [at.beforeMigration(NEW)], next],
	["backup", [at.backup(NEW)], next],
	["during-migration", [at.duringMigration(NEW)], next],
	["checkpoint", [at.checkpoint(NEW)], next],
	["before-commit", [at.beforeCommit(NEW)], next],
	["after-commit", [at.afterCommit(NEW)], next],
	["answers", [at.answers()], next],
].map(([id, trapped, expect]) => ({
	id,
	traps: trapped,
	expect,
	power: true,
}));
const died = (id, trap, expect, more) => ({
	id: `app-${id}`,
	traps: [trap],
	expect,
	...more,
});
const badCrash = (id, trap, recover) => ({
	id: `bad-${id}`,
	to: BAD,
	traps: [trap],
	power: true,
	expect: { refuses: BAD, data: "old", recover },
});
const cases = {
	standalone: [
		...powerCases,
		died("before-migration", at.beforeMigration(NEW, KILL), old),
		died("during-migration", at.duringMigration(NEW, KILL), old),
		died("before-commit", at.beforeCommit(NEW, KILL), old),
		died("after-commit", at.afterCommit(NEW, KILL), next),
		{
			id: "restore-before-staged",
			traps: [at.beforeCommit(NEW, KILL), at.restoreStaged(OLD)],
			power: true,
			expect: next,
		},
		{
			id: "restore-switch-back",
			traps: [at.beforeCommit(NEW, KILL), at.switchBackWrite()],
			power: true,
			expect: next,
		},
		{
			id: "restore-before-swap",
			traps: [at.beforeCommit(NEW, KILL), at.restoreSwap(OLD)],
			power: true,
			expect: old,
		},
		{
			id: "restore-swapped",
			traps: [at.beforeCommit(NEW, KILL), at.restoreHalf(OLD)],
			power: true,
			expect: old,
		},
		{ id: "bad", to: BAD, traps: [], expect: old },
		badCrash("restore-before-staged", at.restoreStaged(BAD), "installer"),
		badCrash("restore-before-swap", at.restoreSwap(BAD), "installer"),
	],
	service: [
		...powerCases,
		// systemd starts it again and that start commits, so the handoff has nothing to put back.
		died("during-migration", at.duringMigration(NEW, KILL), next),
		died("after-commit", at.afterCommit(NEW, KILL), next),
		died("every-start", at.beforeCommit(NEW, EVERY_START), old),
		{
			id: "restore-before-swap",
			traps: [at.beforeCommit(NEW, EVERY_START), at.restoreSwap(OLD)],
			power: true,
			expect: old,
		},
		badCrash("restore-before-staged", at.restoreStaged(BAD), "installer"),
	],
	upgrade: [
		...powerCases,
		died("before-migration", at.beforeMigration(NEW, KILL), old, { exit: 1 }),
		died("during-migration", at.duringMigration(NEW, KILL), old, { exit: 1 }),
		died("before-commit", at.beforeCommit(NEW, KILL), old, { exit: 1 }),
		died("after-commit", at.afterCommit(NEW, KILL), next, { exit: 1 }),
		{
			id: "restore-half",
			traps: [at.checkpoint(NEW, KILL), at.restoreHalf(OLD)],
			power: true,
			expect: next,
		},
		{
			id: "restore-switch-back",
			traps: [at.beforeCommit(NEW, KILL), at.switchBackHalf()],
			power: true,
			expect: old,
		},
		{ id: "bad", to: BAD, traps: [], expect: old, exit: 1 },
		badCrash("restore-before-staged", at.restoreStaged(BAD), "upgrade"),
	],
}[mode];
if (!cases) throw new Error("name a path: standalone, service or upgrade");

/** Everything this proof started, by the trap folder in its environment. */
function processes() {
	const mine = [];
	for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
		try {
			if (
				readFileSync(`/proc/${pid}/environ`, "utf8").includes(
					`CRASH_TRAPS=${traps}\0`,
				)
			)
				mine.push({
					pid: Number(pid),
					command: readFileSync(`/proc/${pid}/cmdline`, "utf8"),
				});
		} catch {
			// Gone, or another user's.
		}
	}
	return mine;
}

/** Gone, or a zombie with no thread left: one still exiting can hold its files open. */
function closed(pid) {
	try {
		return (
			readdirSync(`/proc/${pid}/task`).length <= 1 &&
			/\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))
		);
	} catch {
		return true;
	}
}

/** The machine goes down: all stop first, so none acts on another's death. */
async function powerOff() {
	const signal = (name) => {
		for (const { pid } of processes())
			try {
				process.kill(pid, name);
			} catch {
				// It ended meanwhile.
			}
	};
	const all = new Set(processes().map(({ pid }) => pid));
	signal("SIGSTOP");
	await until("every process has ended", () => {
		for (const { pid } of processes()) all.add(pid);
		signal("SIGKILL");
		return processes().length === 0 && [...all].every(closed);
	});
	if (SERVICE) {
		systemctl("stop", UNIT);
		systemctl("reset-failed");
		check(
			processes().length === 0,
			"the service started again during the crash",
		);
	}
	rmSync(join(traps, "arm"), { force: true });
}

// --- driving PrismaLens -----------------------------------------------------

function background(args) {
	const out = openSync(outputLog, "a");
	const child = spawn(bin, args, {
		env,
		detached: true,
		stdio: ["ignore", out, out],
	});
	closeSync(out);
	return {
		child,
		exit: new Promise((done) => {
			child.on("exit", (code, signal) => done(code ?? signal));
			child.on("error", (error) => done(error.message));
		}),
	};
}

function start() {
	if (!SERVICE) return background(["up", "--no-open"]);
	const started = systemctl("start", UNIT);
	check(started.code === 0, `systemctl start: ${started.out}`);
}

async function instance() {
	try {
		const res = await fetch(`${URL_BASE}/api/instance`, {
			signal: AbortSignal.timeout(2_000),
		});
		return res.ok ? (await res.json()).version : null;
	} catch {
		return null;
	}
}
const answers = (v, ms = 120_000) =>
	until(`${v} answers`, async () => (await instance()) === v, { ms });

/** The owner presses Install and restart: an operator link from `pl pair`, redeemed as a browser does. */
async function installAndRestart(v) {
	mkdirSync(join(home, "cache/update"), { recursive: true });
	writeFileSync(
		join(home, "cache/update/check.json"),
		JSON.stringify({ checkedAt: Date.now(), latest: v }),
	);
	const paired = await promisify(execFile)(
		bin,
		["pair", "--operator", "--home", home],
		{ env: plainEnv },
	);
	const token = /https?:\/\/\S+?#(\S+)/.exec(
		paired.stdout + paired.stderr,
	)?.[1];
	check(token, "pl pair gave no operator link");
	const post = (path, body, headers = {}) =>
		fetch(`${URL_BASE}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: URL_BASE,
				...headers,
			},
			body: JSON.stringify(body),
		});
	const redeemed = await post("/api/pairing/redeem", {
		token,
		name: "crash proof",
	});
	const cookie = redeemed.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."));
	check(cookie, `pairing answered ${redeemed.status}`);
	const res = await post(
		"/api/settings/update/install",
		{ version: v },
		{ cookie: cookie.split(";")[0] },
	);
	check(
		res.status === 202,
		`installing ${v} answered ${res.status}: ${await res.text()}`,
	);
}

/** Starts the update to `v`; `exit` settles with `pl upgrade`'s exit code. */
async function update(v) {
	if (mode === "upgrade") return background(["upgrade", "--version", v]);
	await installAndRestart(v);
	return null;
}

// --- what a case checks -----------------------------------------------------

function database(read) {
	const db = new DatabaseSync(databaseFile, { timeout: 10_000 });
	try {
		return read(db);
	} finally {
		db.close();
	}
}

/** The person's own words and choices; a start may stamp other columns. */
const THEIRS = [
	"SELECT key, value FROM settings WHERE key LIKE 'made-up.%' ORDER BY key",
	"SELECT id, fullName, url, removedAt FROM repositories ORDER BY id",
	"SELECT id, title, status, parentId, repositoryId, groupId, pinnedAt, settledAt FROM threads ORDER BY id",
	"SELECT id, threadId, seq, event FROM thread_events ORDER BY id",
	"SELECT id, fromId, toId, text, state FROM thread_messages ORDER BY id",
	"SELECT id, threadId, text, state FROM queue_items ORDER BY id",
	"SELECT id, name, repositoryId, brief, recurrence, enabled FROM schedules ORDER BY id",
];
const readRows = (db) =>
	THEIRS.map((sql) =>
		db
			.prepare(sql)
			.all()
			.map((row) => ({ ...row })),
	);
const readMigrations = (db) =>
	db
		.prepare(
			"SELECT migration_name AS name FROM _prisma_migrations ORDER BY migration_name",
		)
		.all()
		.map((row) => row.name);
let rows;
let migrations;

/** The database is wholly `which`: its rows, its migrations and what the new migration made. */
function checkData(which) {
	const got = database((db) => {
		const has = (name) =>
			db
				.prepare(
					"SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
				)
				.get(name).n;
		return {
			integrity: db.prepare("PRAGMA integrity_check").get().integrity_check,
			migrations: readMigrations(db),
			made: has("crash_proof")
				? db.prepare("SELECT count(*) AS n FROM crash_proof").get().n
				: null,
			pushOutbox: has("push_outbox"),
			rows: readRows(db),
		};
	});
	same("the database's integrity", got.integrity, "ok");
	same(
		"the migrations",
		got.migrations,
		which === "new" ? [...migrations, MIGRATION] : migrations,
	);
	same(
		"the rows the migration made",
		got.made,
		which === "new" ? NEW_ROWS : null,
	);
	same("push_outbox tables", got.pushOutbox, 1);
	same("the person's rows", got.rows, rows);
}

const list = (path) => (existsSync(path) ? readdirSync(path) : []);

/**
 * What a cut update left half done in the home. Two whole small files don't count, since nothing
 * reads them: the lock's own temporary file, and the outcome's, which the next update writes over.
 */
function homeLeftovers() {
	const found = (folder, pattern) =>
		list(join(home, folder))
			.filter((name) => pattern.test(name))
			.map((name) => `${folder}/${name}`);
	return [
		...found("data", /\.restore|\.unproven|\.tmp$/),
		...found("data/backups", /\.partial/),
		...found("state/update", /^(?!outcome\.json\.tmp$).*\.tmp$|^trial/),
		...found("run", /\.steal$/),
	];
}

/** The version each part of the install names. */
function installed() {
	const wrapper = (name) =>
		/\/runtime\/([^/]+)\/bin\//.exec(
			readFileSync(join(binDir, name), "utf8"),
		)?.[1] ?? "nothing";
	return {
		pl: wrapper("pl"),
		prismalens: wrapper("prismalens"),
		receipt:
			/^version=(.*)$/m.exec(
				readFileSync(join(dataRoot, "receipt"), "utf8"),
			)?.[1] ?? "nothing",
	};
}

const installerLeftovers = () => [
	...list(join(dataRoot, "runtime")).filter((name) => name.endsWith(".new")),
	...list(dataRoot).filter((name) => /\.new$|\.tmp$/.test(name)),
	...list(binDir).filter((name) => /\.new$|\.tmp$/.test(name)),
	...list(dirname(dataRoot)).filter((name) => name.endsWith(".lock")),
];

/** `v` serves this home alone, on a database that is wholly `data`, with nothing half done around it. */
async function checkRunning(v, data, ms = 90_000) {
	await answers(v, ms);
	await until(
		"only the server is left",
		() => processes().every(({ command }) => /\0up(\0|$)/.test(command)),
		{
			ms: 60_000,
			detail: () => JSON.stringify(processes()).replaceAll("\\u0000", " "),
		},
	);
	same("the version that answers", await instance(), v);
	const lock = JSON.parse(
		readFileSync(join(home, "run/prismalens.lock"), "utf8"),
	);
	same(
		"the program that holds the lock",
		readlinkSync(`/proc/${lock.pid}/exe`),
		join(dataRoot, "runtime", v, "node/bin/node"),
	);
	same("the lock still says starting", lock.starting, undefined);
	checkData(data);
	same("left in the home", homeLeftovers(), []);
	same("the install", installed(), { pl: v, prismalens: v, receipt: v });
}

/** The failed version starts as on that path, refuses, and leaves the old database whole. */
async function checkRefuses({ refuses, data, recover }) {
	const started = start();
	if (started) same(`${refuses}'s exit code`, await started.exit, 1);
	else
		await until(
			`systemd gives up on ${refuses}`,
			() =>
				systemctl(
					"show",
					"-p",
					"ActiveState",
					"--value",
					UNIT,
				).out.trim() === "failed",
			{ ms: 180_000 },
		);
	checkData(data);
	if (recover === "upgrade") {
		const again = background(["upgrade", "--version", refuses]);
		same("pl upgrade's exit code after a rollback", await again.exit, 1);
		return;
	}
	must("sh", [INSTALLER, "--version", OLD, "--no-modify-path"], {
		PRISMALENS_ALLOW_DOWNGRADE: "1",
	});
	if (SERVICE) systemctl("reset-failed", UNIT);
	start();
}

// --- cases ------------------------------------------------------------------

/** The old version installed, on the home with the made-up rows, and no trace of the case before. */
async function reset() {
	await powerOff();
	for (const path of [home, dataRoot, `${dataRoot}.lock`, traps, temp])
		rmSync(path, { recursive: true, force: true });
	for (const name of list(binDir).filter((n) => /^(pl|prismalens)/.test(n)))
		rmSync(join(binDir, name));
	mkdirSync(traps);
	mkdirSync(temp);
	must("cp", ["-a", join(saved, "home"), home]);
	// The runtime is only ever moved or deleted, so its files can be shared.
	must("cp", ["-al", join(saved, "install"), dataRoot]);
	rmSync(join(dataRoot, "receipt"));
	must("cp", ["-a", join(saved, "install/receipt"), dataRoot]);
	for (const name of ["pl", "prismalens"])
		must("cp", ["-a", join(saved, "bin", name), binDir]);
	mkdirSync(join(home, "logs"), { recursive: true });
	writeFileSync(outputLog, "");
}

/** The version Install and restart has recorded an end for. */
function judged() {
	try {
		return JSON.parse(
			readFileSync(join(home, "state/update/result.json"), "utf8"),
		).to;
	} catch {
		return undefined;
	}
}

const reached = (id) => existsSync(join(traps, `reached.${id}`));

async function runCase(c) {
	const to = c.to ?? NEW;
	await reset();
	const rules = c.traps.filter((trap) => typeof trap !== "string");
	if (rules.length)
		writeFileSync(
			join(traps, "arm"),
			rules
				.map(
					(r) =>
						`${r.id} ${r.op} ${r.exe} ${r.path} ${r.side} ${r.nth} ${r.action} ${r.once ? 1 : 0}\n`,
				)
				.join(""),
		);
	if (c.traps[0] === "download") writeFileSync(join(traps, "download"), to);
	start();
	await answers(OLD);
	const command = await update(to);

	for (const trap of c.traps)
		if (trap === "answers") await answers(NEW);
		else {
			const id = typeof trap === "string" ? trap : trap.id;
			await until(`the update reaches ${id}`, () => reached(id), {
				ms: 300_000,
				detail: () => `${list(traps)} ${JSON.stringify(installed())}`,
			});
		}
	// The old version answers until it hands over, so an uncut update is over only once it is judged.
	if (!c.traps.length && !command)
		await until(`the handoff has judged ${to}`, () => judged() === to);
	if (c.power) {
		await powerOff();
		rmSync(join(traps, "download"), { force: true });
		say(`${c.id}: stopped with ${JSON.stringify(installed())}`);
		if (c.expect.refuses) await checkRefuses(c.expect);
		else start();
		await checkRunning(c.expect.runs ?? OLD, c.expect.data);
	} else if (command)
		same("pl upgrade's exit code", await command.exit, c.exit ?? 0);

	// A handoff judges a version that keeps dying only at its own two-minute deadline.
	await checkRunning(c.expect.runs ?? OLD, c.expect.data, 240_000);
	if (c.expect.runs === NEW) return;
	// Nothing left over stops the next try.
	rmSync(join(traps, "arm"), { force: true });
	const again = await update(NEW);
	if (again) same("the second pl upgrade's exit code", await again.exit, 0);
	await checkRunning(NEW, "new");
	same("the installer left", installerLeftovers(), []);
}

function writeShims() {
	mkdirSync(shims);
	// The release's own command fetches the installer from the website; this gives it this commit's.
	writeFileSync(
		join(shims, "curl"),
		`#!/bin/sh\nfor url; do :; done\n[ "$url" = https://prismalens.io/install.sh ] && exec /bin/cat '${INSTALLER}'\nexec /usr/bin/curl "$@"\n`,
		{ mode: 0o755 },
	);
	// The installer copies from a file:// base: this one stops partway through the archive.
	writeFileSync(
		join(shims, "cp"),
		`#!/bin/sh\nif [ -f '${traps}/download' ]; then\n\tcase "$1" in *.tar.gz)\n\t\thead -c 20000000 "$1" >"$2"\n\t\techo $$ >'${traps}/reached.download'\n\t\texec sleep 900\n\t\t;;\n\tesac\nfi\nexec /bin/cp "$@"\n`,
		{ mode: 0o755 },
	);
}

async function prepare() {
	must("cc", ["-shared", "-fPIC", "-O2", "-Wall", "-o", library, join(HERE, "crash-trap.c"), "-ldl"]);
	for (const path of [mirror, traps, temp, saved]) mkdirSync(path);
	mkdirSync(binDir, { recursive: true });
	writeShims();
	const archive = buildArchive(tarball);
	publishToMirror(mirror, archive, OLD);
	release(
		archive,
		NEW,
		MIGRATION,
		`CREATE TABLE "crash_proof" ("id" INTEGER NOT NULL PRIMARY KEY, "body" TEXT NOT NULL);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${NEW_ROWS})
INSERT INTO "crash_proof" SELECT i, hex(randomblob(250)) FROM n;
`,
	);
	release(archive, BAD, UNREADABLE, 'DROP TABLE "push_outbox";\n');
	say(
		`packs: ${OLD}, ${NEW} with one more migration, ${BAD} that can't read its database`,
	);

	must("sh", [INSTALLER, "--version", OLD, "--no-modify-path"]);
	const first = background(["up", "--no-open"]);
	await answers(OLD);
	first.child.kill("SIGTERM");
	await first.exit;
	const project = join(work, "project");
	mkdirSync(project);
	database((db) => fillHome(db, project));
	rows = database(readRows);
	migrations = database(readMigrations);
	check(
		rows.every((of) => of.length > 0),
		"the made-up home lacks rows to compare",
	);
	must("cp", ["-a", home, join(saved, "home")]);
	must("cp", ["-a", dataRoot, join(saved, "install")]);
	mkdirSync(join(saved, "bin"));
	for (const name of ["pl", "prismalens"])
		must("cp", ["-a", join(binDir, name), join(saved, "bin")]);
	if (!SERVICE) return;
	must("systemctl", [
		"--user",
		"set-environment",
		...Object.entries(trapEnv).map(([key, value]) => `${key}=${value}`),
	]);
	must(bin, ["service", "install", "--port", String(PORT), "--home", home]);
	await answers(OLD);
}

const refused =
	disposableUserRefusal({
		env: process.env,
		uid: process.getuid?.(),
		exists: (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })),
		systemctl: (...args) => systemctl(...args),
	}) ??
	[dataRoot, bin, join(binDir, "prismalens")]
		.filter((path) => existsSync(path))
		.map((path) => `${path} already exists`)[0];
if (refused) {
	rmSync(work, { recursive: true, force: true });
	throw new Error(`[crash] refusing to run: ${refused}`);
}
const [part, parts] = /^\d+\/\d+$/.test(only[0] ?? "")
	? only.shift().split("/").map(Number)
	: [1, 1];
const unknown = only.filter((id) => !cases.some((c) => c.id === id));
if (unknown.length) throw new Error(`no such case: ${unknown.join(", ")}`);
const chosen = cases
	.filter((c) => !only.length || only.includes(c.id))
	.filter((_, i) => i % parts === part - 1);
if (!chosen.length) throw new Error("no case was chosen");

const results = [];
let broken = null;
try {
	await prepare();
	for (const c of chosen) {
		const began = Date.now();
		const took = () => `${Math.round((Date.now() - began) / 1_000)}s`;
		try {
			await runCase(c);
			results.push([c.id, "OK", took()]);
			say(`OK   ${c.id} (${took()})`);
		} catch (error) {
			results.push([c.id, "FAIL", error.message.split("\n")[0]]);
			console.error(`[crash] FAIL ${c.id} (${took()}): ${error.message}`);
			console.error(
				`  install ${JSON.stringify(installed())}; left in the home: ${homeLeftovers()}; ${list(join(home, "data")).join(" ")}`,
			);
			for (const log of [
				outputLog,
				join(home, "logs/service.log"),
				join(home, "logs/update-restart.log"),
				join(home, "state/update/result.json"),
				join(home, "state/update/outcome.json"),
			])
				if (existsSync(log))
					console.error(
						`  --- ${basename(log)}\n${readFileSync(log, "utf8").slice(-1_500)}`,
					);
		}
	}
} catch (error) {
	broken = error;
	console.error(`[crash] FAIL ${error?.stack ?? error}`);
	console.error(existsSync(outputLog) ? readFileSync(outputLog, "utf8") : "");
} finally {
	await powerOff();
	if (SERVICE) {
		if (existsSync(bin)) run(bin, ["service", "uninstall"]);
		systemctl("unset-environment", ...Object.keys(trapEnv));
	}
	for (const path of [dataRoot, `${dataRoot}.lock`, bin, join(binDir, "prismalens"), work])
		rmSync(path, { recursive: true, force: true });
}
const failures = results.filter(([, state]) => state === "FAIL");
console.log(`\n[crash] ${mode}: ${results.length - failures.length} of ${results.length} crash points hold`);
for (const line of results) console.log(`  ${line.join("  ")}`);
process.exit(broken || failures.length ? 1 : 0);
