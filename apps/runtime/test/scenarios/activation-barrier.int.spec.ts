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
	commitUpdate,
	readOutcome,
	readTrial,
	SNAPSHOT_DIR,
	settleTrial,
	type Trial,
	takeSnapshot,
} from "../../src/cli/upgrade-trial.js";
import { openHome, readWorkspaceLock } from "../../src/host/config/index.js";
import { resolveServiceVersion } from "../../src/shared/utils/service-version.js";
import {
	readShippedMigrations,
	resolveMigrationsDir,
	runMigrations,
} from "../../src/store/migrator/index.js";
import { PrismaClient } from "../../src/store/generated/client.js";
import { SqliteWorkerAdapter } from "../../src/store/sqlite-worker-adapter.js";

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

async function freePort(): Promise<number> {
	const server = createServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	server.close();
	await once(server, "close");
	return port;
}

/** Starts the new version on `home`, stopped at its commit as `at` says. No agent is on its PATH. */
async function start(home: string, name: string, at: Record<string, string> = {}) {
	const port = await freePort();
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
