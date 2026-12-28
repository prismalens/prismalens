// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** An update on the built API as real processes: what a new version does before and after it commits to a home. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
	awaitTrial,
	commitUpdate,
	lastRan,
	readOutcome,
	readTrial,
	recordRan,
	SNAPSHOT_DIR,
	settleTrial,
	type Trial,
	takeSnapshot,
} from "../../src/cli/upgrade-trial.js";
import { settleUpgradeTrial } from "../../src/cli/upgrade.js";
import { openHome, readWorkspaceLock, withoutLogFields } from "../../src/host/config/index.js";
import { resolveServiceVersion } from "../../src/shared/utils/service-version.js";
import {
	readShippedMigrations,
	resolveMigrationsDir,
	runMigrations,
	stageRestore,
} from "../../src/store/migrator/index.js";
import { PrismaClient } from "../../src/store/generated/client.js";
import { SqliteWorkerAdapter } from "../../src/store/sqlite-worker-adapter.js";
import combinedBuild from "./fixtures/combined-build-migrations.json" with { type: "json" };
import { contents, fillHome } from "./support/used-home.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const FROM = "0.0.1";
const TO = resolveServiceVersion();
// The api package's `test` script builds dist first, so this spawns the current build.
const MAIN = resolve("dist/src/bootstrap/main.js");
const AT_COMMIT = pathToFileURL(resolve("test/scenarios/support/at-commit.mjs")).href;
const shipped = resolveMigrationsDir();
const all = readShippedMigrations(shipped).map((m) => m.name);
const old = all.slice(0, -1);
const DUE = new Date(Date.now() - 3 * 60 * 60_000);

let root: string;
let oldMigrations: string;
let brokenMigrations: string;
const children: ChildProcess[] = [];

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pl-activation-"));
	oldMigrations = join(root, "migrations-old");
	for (const name of old) cpSync(join(shipped, name), join(oldMigrations, name), { recursive: true });
	brokenMigrations = join(root, "migrations-broken");
	for (const name of all) cpSync(join(shipped, name), join(brokenMigrations, name), { recursive: true });
	mkdirSync(join(brokenMigrations, "29990101000000_broken"));
	writeFileSync(join(brokenMigrations, "29990101000000_broken", "migration.sql"), 'DROP TABLE "push_outbox";\n');
});
afterEach(async () => {
	for (const child of children.splice(0)) await kill(child);
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

async function kill(child: ChildProcess) {
	if (gone(child)) return;
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	await exited;
}

/** A home the previous version left at `migrationsDir`, with one setting of the person's. */
async function homeAt(name: string, migrationsDir: string) {
	const home = join(root, name);
	openHome(home);
	const databaseFile = join(home, "data", "prismalens.db");
	await runMigrations({ databaseFile, migrationsDir });
	const read = <T>(sql: string): T[] => {
		const db = new DatabaseSync(databaseFile, { timeout: 10_000 });
		try {
			return db.prepare(sql).all() as T[];
		} finally {
			db.close();
		}
	};
	const keep = (key: string) => {
		const db = new DatabaseSync(databaseFile, { timeout: 10_000 });
		try {
			db.prepare("INSERT INTO settings (id, key, value, updatedAt) VALUES (?, ?, 'kept', ?)").run(
				key,
				key,
				new Date().toISOString(),
			);
		} finally {
			db.close();
		}
	};
	keep("proof.before");
	return {
		home,
		databaseFile,
		keep,
		read,
		migrations: () =>
			read<{ name: string }>("SELECT migration_name AS name FROM _prisma_migrations ORDER BY migration_name").map(
				(row) => row.name,
			),
		kept: () =>
			read<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'proof.%' ORDER BY key").map((row) => row.key),
	};
}

/** What `pl upgrade` leaves for the new version: the snapshot, and the trial on record. */
function trialOf(home: string): Trial {
	return takeSnapshot(home, { from: FROM, to: TO, channel: "installer", startedAt: new Date().toISOString() });
}

/** A port another program listens on, until `free`. */
async function takenPort() {
	const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
	await once(server, "listening");
	return {
		port: (server.address() as AddressInfo).port,
		free: async () => {
			server.close();
			await once(server, "close");
		},
	};
}

async function freePort(): Promise<number> {
	const { port, free } = await takenPort();
	await free();
	return port;
}

/** Starts the new version on `home`, stopped at its commit as `at` says. No agent is on its PATH. */
async function start(home: string, name: string, at: Record<string, string> = {}, onPort?: number) {
	const port = onPort ?? (await freePort());
	const file = (what: string) => join(root, `${name}.${what}`);
	const child = spawn(process.execPath, ["--import", AT_COMMIT, MAIN], {
		env: {
			...process.env,
			PATH: process.platform === "win32" ? join(process.env.SystemRoot ?? "", "System32") : "/usr/bin:/bin",
			PRISMALENS_LOG_CONSOLE: "quiet",
			PRISMALENS_LOG_LEVEL: "info",
			PRISMALENS_LOG_FILE_LOCATION: join(home, "logs"),
			PRISMALENS_HOME: home,
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			REACHED: file("reached"),
			RELEASE: file("release"),
			LOCK_TRIES: file("tries"),
			...at,
		},
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	children.push(child);
	let output = "";
	child.stdout.on("data", (chunk) => (output += String(chunk)));
	child.stderr.on("data", (chunk) => (output += String(chunk)));
	const exited = once(child, "exit");
	const answers = () =>
		fetch(`http://127.0.0.1:${port}/health`).then(
			(res) => res.status,
			() => null,
		);
	return {
		child,
		answers,
		output: () => output,
		/** Its console's error lines, without the level and the record's fields. */
		errors: () =>
			output
				.split(/\r?\n/)
				.filter((line) => line.startsWith("ERROR: "))
				.map(withoutLogFields),
		exited: async () => {
			await exited;
			return child.exitCode;
		},
		release: () => writeFileSync(file("release"), ""),
		tries: () => (existsSync(file("tries")) ? readFileSync(file("tries"), "utf8").length : 0),
		stoppedAtCommit: () =>
			until(`${name} reaches its commit`, () => {
				if (gone(child) && !existsSync(file("reached"))) throw new Error(`it exited first: ${output}`);
				return existsSync(file("reached"));
			}),
		serves: () =>
			until(`${name} serves`, async () => {
				if (gone(child)) throw new Error(`it exited: ${output}`);
				return (await answers()) === 200;
			}),
	};
}

async function until(what: string, ready: () => boolean | Promise<boolean>) {
	const deadline = Date.now() + 90_000;
	while (!(await ready())) {
		if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
		await new Promise((done) => setTimeout(done, 100));
	}
}

/** `pl upgrade` judging a new version that never answered; the versions it then started. */
async function judge(home: string, trial: Trial) {
	const started: string[] = [];
	const outcome = await settleTrial({
		workspace: home,
		trial,
		check: async () => ({ ok: false, reason: "crashed" }),
		stop: () => true,
		switchBack: () => null,
		start: (version) => {
			started.push(version);
			return true;
		},
	});
	return { outcome, started };
}

it("a new version killed before its commit gives way to the old version on the old database", async () => {
	const pl = await homeAt("before", oldMigrations);
	const trial = trialOf(pl.home);
	const app = await start(pl.home, "before", { COMMIT_AT: "before", COMMIT_THEN: "kill" });
	await app.stoppedAtCommit();
	await app.exited();
	expect(pl.migrations()).toEqual(all);
	expect(readTrial(pl.home)).toEqual(trial);

	const { outcome, started } = await judge(pl.home, trial);

	expect(outcome).toMatchObject({ from: FROM, to: TO, result: "rolled-back", restored: true, reason: "crashed" });
	expect(started).toEqual([FROM]);
	// What the old version's own start finds.
	const { status } = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: oldMigrations });
	expect(status).toBe("up-to-date");
	expect(pl.migrations()).toEqual(old);
	expect(pl.kept()).toEqual(["proof.before"]);
});

it("a home the combined build made opens with every row it held", async () => {
	// Its migrations by checksum: one changed, removed or put before its last would refuse the home.
	const names = Object.keys(combinedBuild);
	expect(
		Object.fromEntries(
			readShippedMigrations(shipped)
				.slice(0, names.length)
				.map((m) => [m.name, m.checksum]),
		),
	).toEqual(combinedBuild);
	expect(all.slice(0, names.length)).toEqual(names);

	const migrationsDir = join(root, "migrations-combined");
	for (const name of names) cpSync(join(shipped, name), join(migrationsDir, name), { recursive: true });
	const pl = await homeAt("combined", migrationsDir);
	const folder = join(root, "combined-project");
	mkdirSync(folder);
	const open = <T>(use: (db: DatabaseSync) => T): T => {
		const db = new DatabaseSync(pl.databaseFile, { timeout: 10_000 });
		try {
			return use(db);
		} finally {
			db.close();
		}
	};
	const before = open((db) => {
		fillHome(db, folder);
		return contents(db);
	});
	expect(Object.fromEntries(Object.entries(before).map(([table, { rows }]) => [table, rows.length]))).toEqual({
		project_members: 1,
		queue_items: 1,
		repositories: 2,
		schedule_ticks: 1,
		schedules: 1,
		settings: 3,
		thread_events: 3,
		thread_groups: 1,
		thread_messages: 1,
		threads: 2,
		turn_inputs: 1,
	});
	expect(pl.migrations()).toEqual(names);

	trialOf(pl.home);
	const app = await start(pl.home, "combined", { COMMIT_AT: "before", COMMIT_THEN: "hold" });
	await app.stoppedAtCommit();
	expect(pl.migrations()).toEqual(all);
	expect(open((db) => contents(db, before))).toEqual(before);

	// Once it serves it may stamp a row, so only the person's own words and choices are compared.
	const theirs = () => ({
		settings: pl.read("SELECT key, value FROM settings WHERE key LIKE 'made-up.%' ORDER BY key"),
		projects: pl.read("SELECT id, fullName, url, removedAt FROM repositories ORDER BY id"),
		threads: pl.read("SELECT id, title, status, parentId, repositoryId, groupId, pinnedAt, settledAt FROM threads ORDER BY id"),
		events: pl.read("SELECT id, threadId, seq, event FROM thread_events ORDER BY id"),
		messages: pl.read("SELECT id, fromId, toId, text, state FROM thread_messages ORDER BY id"),
		sent: pl.read("SELECT id, threadId, text, state FROM queue_items ORDER BY id"),
		schedules: pl.read("SELECT id, name, repositoryId, brief, recurrence, enabled FROM schedules ORDER BY id"),
	});
	const kept = theirs();
	app.release();
	await app.serves();
	expect(theirs()).toEqual(kept);
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed" });
});

it("a new version killed right after its commit stays, with what was written since", async () => {
	const pl = await homeAt("after", oldMigrations);
	const trial = trialOf(pl.home);
	const app = await start(pl.home, "after", { COMMIT_AT: "after", COMMIT_THEN: "kill" });
	await app.stoppedAtCommit();
	await app.exited();
	pl.keep("proof.since");
	// The kill came before the snapshot was moved away, so the outcome alone holds the commit.
	expect(existsSync(join(pl.home, SNAPSHOT_DIR, "trial.json"))).toBe(true);

	const { outcome, started } = await judge(pl.home, trial);

	expect(outcome).toMatchObject({ from: FROM, to: TO, result: "committed", restored: false, reason: "crashed" });
	expect(started).toEqual([]);
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
	expect(readTrial(pl.home)).toBeNull();

	const again = await start(pl.home, "after-again");
	await again.serves();
	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
	expect(existsSync(join(pl.home, SNAPSHOT_DIR))).toBe(false);
});

it("a due schedule and an interrupted run wait for the commit, then each is taken up once", async () => {
	const pl = await homeAt("effects", shipped);
	const prisma = new PrismaClient({
		adapter: new SqliteWorkerAdapter({
			url: `file:${pl.databaseFile}`,
			readonly: false,
			fileMustExist: true,
			timeout: 10_000,
		}),
	});
	try {
		await prisma.schedule.create({
			data: {
				id: "due",
				name: "due",
				brief: "x",
				recurrence: JSON.stringify({ type: "cron", expr: "0 9 1 1 *", timezone: "UTC" }),
				harness: "claude-code",
				missedPolicy: "skip",
				catchUpMinutes: 1,
				bindingsHash: "",
				nextRunAt: DUE,
			},
		});
		await prisma.thread.create({
			data: { id: "cut", status: "running", harness: "claude-code", liveTurn: "answer", startedAt: DUE },
		});
		await prisma.job.create({
			data: {
				id: "cut-job",
				threadId: "cut",
				payload: JSON.stringify({ threadId: "cut", turn: { id: "cut-turn" } }),
				status: "running",
				attempts: 1,
				claimedBy: "gone",
				claimedAt: DUE,
				heartbeatAt: DUE,
			},
		});
	} finally {
		await prisma.$disconnect();
	}
	const state = () => ({
		ticks: pl.read<{ n: number }>("SELECT count(*) AS n FROM schedule_ticks WHERE scheduleId = 'due'")[0]?.n,
		job: pl.read<{ status: string }>("SELECT status FROM jobs WHERE id = 'cut-job'")[0]?.status,
		thread: pl.read<{ status: string }>("SELECT status FROM threads WHERE id = 'cut'")[0]?.status,
	});
	trialOf(pl.home);
	const app = await start(pl.home, "effects", { COMMIT_AT: "before", COMMIT_THEN: "hold" });
	await app.stoppedAtCommit();
	expect(await app.answers()).toBeNull();
	expect(state()).toEqual({ ticks: 0, job: "running", thread: "running" });

	app.release();
	await app.serves();
	await until("the schedule's missed time is decided", () => state().ticks !== 0);

	expect(state()).toEqual({ ticks: 1, job: "failed", thread: "failed" });
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed" });
});

it("of two launchers at once the second waits, takes over when the first dies, and a third is refused", async () => {
	const pl = await homeAt("two", oldMigrations);
	trialOf(pl.home);
	const first = await start(pl.home, "two-first", { COMMIT_AT: "before", COMMIT_THEN: "hold" });
	await first.stoppedAtCommit();
	const second = await start(pl.home, "two-second");
	await until("the second tries for the home again", () => {
		if (gone(second.child)) throw new Error(`the second gave up: ${second.output()}`);
		return second.tries() >= 2;
	});
	expect(readWorkspaceLock(pl.home)?.pid).toBe(first.child.pid);

	await kill(first.child);
	await second.serves();

	expect(readWorkspaceLock(pl.home)?.pid).toBe(second.child.pid);
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed" });
	expect(pl.kept()).toEqual(["proof.before"]);
	const third = await start(pl.home, "two-third");
	expect(await third.exited()).toBe(1);
	expect(third.output()).toContain(`(pid ${second.child.pid}, port `);
});

it("a new version that can't read the database it migrated puts the old one back and exits, with no trial", async () => {
	const pl = await homeAt("unreadable", shipped);
	const app = await start(pl.home, "unreadable", { PRISMALENS_MIGRATIONS_DIR: brokenMigrations });
	expect(await app.exited()).toBe(1);
	expect(app.output()).toContain("Startup failed: ");
	expect(app.output()).toContain("push_outbox");
	expect(pl.migrations()).toEqual(all);
	expect(pl.read("SELECT name FROM sqlite_master WHERE name = 'push_outbox'")).toEqual([{ name: "push_outbox" }]);
	expect(pl.kept()).toEqual(["proof.before"]);
	expect(readdirSync(join(pl.home, "data", "backups"))).toEqual([]);
	expect(readOutcome(pl.home)).toBeNull();
});

it("a new version that died after its migration still puts the old database back when it can't read it", async () => {
	const pl = await homeAt("unreadable-again", shipped);
	// The start that migrated and was killed before it read anything.
	const cut = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: brokenMigrations });
	expect(cut.applied).toEqual(["29990101000000_broken"]);

	const app = await start(pl.home, "unreadable-again", { PRISMALENS_MIGRATIONS_DIR: brokenMigrations });
	expect(await app.exited()).toBe(1);

	expect(app.output()).toContain("push_outbox");
	expect(pl.migrations()).toEqual(all);
	expect(pl.read("SELECT name FROM sqlite_master WHERE name = 'push_outbox'")).toEqual([{ name: "push_outbox" }]);
	expect(pl.kept()).toEqual(["proof.before"]);
});

it("a new version that died after its migration goes on from it, and nothing goes back to the backup later", async () => {
	const pl = await homeAt("readable-again", oldMigrations);
	const cut = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: shipped });
	expect(cut.unprovenBackup).toBe(cut.backupFile);

	const app = await start(pl.home, "readable-again");
	await app.serves();
	await kill(app.child);

	const { status, unprovenBackup } = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: shipped });
	expect({ status, unprovenBackup }).toEqual({ status: "up-to-date", unprovenBackup: null });
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before"]);
});

const GO_BACK =
	process.platform === "win32"
		? `$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; & ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Version ${FROM}`
		: `curl -fsSL https://prismalens.io/install.sh | PRISMALENS_ALLOW_DOWNGRADE=1 sh -s -- --version ${FROM}`;

it("a new version that dies while it puts the old database back says at its next start what happened and how to go back", async () => {
	const pl = await homeAt("undone-cut", shipped);
	recordRan(pl.home, FROM);
	// The restore was due when the machine went down.
	const cut = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: brokenMigrations });
	await stageRestore(pl.databaseFile, cut.backupFile ?? "");
	const env = { PRISMALENS_MIGRATIONS_DIR: brokenMigrations, PRISMALENS_INSTALL: "standalone" };

	const app = await start(pl.home, "undone-cut", env);
	expect(await app.exited()).toBe(1);

	const [what, ...cause] = app.errors();
	const goBack = `To go back to ${FROM}, run: ${GO_BACK}`;
	expect(what).toBe(`PrismaLens ${TO} didn't start. Your data is unchanged. ${goBack}`);
	expect(cause.join("\n")).toContain("Startup failed: ");
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before"]);
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "restored-only", restored: true, goBack });

	// The version before it starts, so nothing tells the person to go back any more.
	recordRan(pl.home, FROM);
	expect(readOutcome(pl.home)?.goBack).toBeUndefined();
});

it.each([
	["npm", { PRISMALENS_INSTALL: "npm" }, `run: ${process.platform === "win32" ? "$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; " : "PRISMALENS_ALLOW_DOWNGRADE=1 "}pl upgrade --version ${FROM}`],
	["the desktop app", { PRISMALENS_RUN_MODE: "electron" }, `download it from: https://github.com/prismalens/prismalens/releases/tag/v${FROM}`],
])("a new version of %s that can't read the data names the way back to the one that ran before", async (name, env, way) => {
	const pl = await homeAt(`undone-${name.replaceAll(" ", "-")}`, shipped);
	recordRan(pl.home, FROM);
	const app = await start(pl.home, `undone-${name.replaceAll(" ", "-")}`, { PRISMALENS_MIGRATIONS_DIR: brokenMigrations, ...env });
	expect(await app.exited()).toBe(1);
	expect(app.errors()[0]).toBe(`PrismaLens ${TO} didn't start. Your data is unchanged. To go back to ${FROM}, ${way}`);
	expect(pl.kept()).toEqual(["proof.before"]);
});

it("a new version under pl upgrade's trial sends the person to pl upgrade", async () => {
	const pl = await homeAt("undone-trial", shipped);
	const trial = trialOf(pl.home);
	const app = await start(pl.home, "undone-trial", { PRISMALENS_MIGRATIONS_DIR: brokenMigrations });
	expect(await app.exited()).toBe(1);
	expect(app.errors()[0]).toBe(`PrismaLens ${TO} didn't start. Your data is unchanged. To go back to ${FROM}, run: pl upgrade`);
	expect(readTrial(pl.home)).toEqual(trial);
});

it("a migration that fails says the data is unchanged and how to go back, and an ordinary start's failure doesn't", async () => {
	const failing = join(root, "migrations-failing");
	for (const name of all) cpSync(join(shipped, name), join(failing, name), { recursive: true });
	mkdirSync(join(failing, "29990101000000_fails"));
	writeFileSync(join(failing, "29990101000000_fails", "migration.sql"), "INSERT INTO nowhere VALUES (1);\n");
	const pl = await homeAt("undone-migration", shipped);
	const env = { PRISMALENS_MIGRATIONS_DIR: failing, PRISMALENS_INSTALL: "standalone" };
	const cause = "Database migration failed: no such table: nowhere";

	const ordinary = await start(pl.home, "undone-ordinary", env);
	expect(await ordinary.exited()).toBe(1);
	expect(ordinary.errors()).toEqual([cause]);

	recordRan(pl.home, FROM);
	const app = await start(pl.home, "undone-migration", env);
	expect(await app.exited()).toBe(1);
	expect(app.errors()).toEqual([
		`PrismaLens ${TO} didn't start. Your data is unchanged. To go back to ${FROM}, run: ${GO_BACK}`,
		cause,
	]);
	expect(pl.kept()).toEqual(["proof.before"]);
});

it("a version that starts is on record as the one to go back to", async () => {
	const pl = await homeAt("ran", shipped);
	const app = await start(pl.home, "ran");
	await app.serves();
	expect(lastRan(pl.home)).toBe(TO);
});

const KEPT = `PrismaLens ${TO} is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.`;
const MOVE_SERVICE = "Stop what uses it, or move the service with: pl service install --port <number>";

it.each([
	["terminal", {}, "Specify a different port with --port or PRISMALENS_PORT."],
	["service", { PRISMALENS_SERVICE: "1" }, MOVE_SERVICE],
	["desktop", { PRISMALENS_RUN_MODE: "electron" }, "Press Restart to try again or to pick a free port."],
])("a committed version whose port is taken says under the %s that it is installed, why it stopped and what to do", async (where, env, step) => {
	const pl = await homeAt(`port-${where}`, oldMigrations);
	trialOf(pl.home);
	const { port, free } = await takenPort();
	const taken = `Port ${port} on 127.0.0.1 is already in use. ${step}`;
	try {
		const app = await start(pl.home, `port-${where}`, env, port);
		expect(await app.exited()).toBe(1);
		expect(app.errors()).toEqual([KEPT, taken]);
		expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed" });
		expect(pl.migrations()).toEqual(all);
		expect(pl.kept()).toEqual(["proof.before"]);

		// The update is over, so the next start on the same port is an ordinary one.
		const again = await start(pl.home, `port-${where}-again`, env, port);
		expect(await again.exited()).toBe(1);
		expect(again.errors()).toEqual([taken]);
	} finally {
		await free();
	}
});

it("pl upgrade says a committed version whose port is taken is kept, and its next good start clears that", async () => {
	const pl = await homeAt("port-judged", oldMigrations);
	const trial = trialOf(pl.home);
	const { port, free } = await takenPort();
	const log = join(root, "port-judged.log");
	const said: string[] = [];
	try {
		const app = await start(pl.home, "port-judged", { PRISMALENS_SERVICE: "1" }, port);
		expect(await app.exited()).toBe(1);
		// The Windows service writes its own line after the app's.
		writeFileSync(log, `${app.output()}2026-12-28T10:00:00.000Z [service] PrismaLens exited (1); starting it again in 5s\n`);
		const settled = await settleUpgradeTrial({
			deps: {
				workspace: pl.home,
				trial,
				check: () =>
					awaitTrial({
						base: `http://127.0.0.1:${port}`,
						instanceId: "",
						version: TO,
						deadlineMs: 0,
						logPath: log,
						serviceProbe: () => true,
					}),
				stop: () => {
					throw new Error("a committed version was stopped");
				},
				start: () => {
					throw new Error("a committed version was started again");
				},
				switchBack: () => {
					throw new Error("a committed version was switched back");
				},
			},
			receiptPath: join(root, "no-receipt"),
			rerunCommand: "",
			log: { error: (line) => said.push(line), warn: (line) => said.push(line) },
		});
		expect(settled).toBe(false);
	} finally {
		await free();
	}
	const why = `${TO} exited during the trial: Port ${port} on 127.0.0.1 is already in use. ${MOVE_SERVICE} (full log: ${log})`;
	expect(said).toEqual([
		`${TO} is installed and your data is kept, but it isn't answering: ${why}. Once that is fixed, run: pl service restart`,
	]);
	expect(readOutcome(pl.home)).toMatchObject({ result: "committed", reason: why });
	expect(pl.kept()).toEqual(["proof.before"]);

	const next = await start(pl.home, "port-judged-next", {}, port);
	await next.serves();
	await until("the outcome forgets the reason", () => readOutcome(pl.home)?.reason === undefined);
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed" });
});

it("an older pl upgrade that gives up on a committed version can't put its snapshot back", async () => {
	const pl = await homeAt("old-launcher", oldMigrations);
	trialOf(pl.home);
	const app = await start(pl.home, "old-launcher");
	await app.serves();
	pl.keep("proof.since");
	await kill(app.child);

	// Its restore writes this marker first, and touches the database only after that.
	const marker = join(pl.home, SNAPSHOT_DIR, "RESTORE.tmp");
	expect(() => writeFileSync(marker, "")).toThrow(/ENOENT/);

	const next = await start(pl.home, "old-launcher-next");
	await next.serves();
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
});

it("the version an update came from closes its trial, so a later judgement keeps what it wrote", async () => {
	const pl = await homeAt("came-from", oldMigrations);
	const trial = trialOf(pl.home);
	commitUpdate(pl.home, FROM);
	pl.keep("proof.since");
	expect(readTrial(pl.home)).toBeNull();
	expect(readOutcome(pl.home)).toBeNull();

	const { outcome, started } = await judge(pl.home, trial);

	expect(outcome).toMatchObject({ result: "rolled-back", reason: "crashed" });
	expect(started).toEqual([FROM]);
	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
});
