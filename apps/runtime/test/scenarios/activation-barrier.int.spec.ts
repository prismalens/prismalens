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
	completePendingRestore,
	readOutcome,
	readTrial,
	SNAPSHOT_DIR,
	settleTrial,
	type Trial,
	takeSnapshot,
} from "../../src/cli/upgrade-trial.js";
import { settleUpgradeTrial } from "../../src/cli/upgrade.js";
import { openHome, readWorkspaceLock, withoutLogFields, WORKSPACE_LOCK_FILE } from "../../src/host/config/index.js";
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
// Exercise a real upgrade even when the only shipped migration is the baseline.
const oldMigrations = resolveMigrationsDir();
const old = readShippedMigrations(oldMigrations).map((m) => m.name);
const next = "29980101000000_activation";
const all = [...old, next];
const KEPT = `PrismaLens ${TO} is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.`;
const DUE = new Date(Date.now() - 3 * 60 * 60_000);

let root: string;
let newMigrations: string;
let brokenMigrations: string;
const children: ChildProcess[] = [];

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pl-activation-"));
	newMigrations = join(root, "migrations-new");
	for (const name of old) cpSync(join(oldMigrations, name), join(newMigrations, name), { recursive: true });
	mkdirSync(join(newMigrations, next));
	writeFileSync(join(newMigrations, next, "migration.sql"), 'CREATE TABLE "activation_probe" ("id" INTEGER PRIMARY KEY);\n');
	brokenMigrations = join(root, "migrations-broken");
	cpSync(newMigrations, brokenMigrations, { recursive: true });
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
			PRISMALENS_MIGRATIONS_DIR: newMigrations,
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
		port,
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

it.each([
	["at its commit, once that is on disk", { COMMIT_AT: "after", COMMIT_THEN: "fail" }, "made to fail at the commit"],
	["to mark the home as started", { STARTED_FAILS: "1" }, "made to fail at the lock"],
])("a new version that fails %s exits with its database in place, and the next start serves", async (what, at, error) => {
	const name = `failed-${what.split(" ")[1]}`;
	const pl = await homeAt(name, oldMigrations);
	const trial = trialOf(pl.home);
	const app = await start(pl.home, name, at);

	expect(await app.exited()).toBe(1);

	expect(app.errors()).toEqual([KEPT, `Startup failed: ${error}`]);
	expect(readOutcome(pl.home)).toMatchObject({ from: FROM, to: TO, result: "committed", startedAt: trial.startedAt });
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before"]);
	expect(readWorkspaceLock(pl.home)).toBeNull();

	const again = await start(pl.home, `${name}-again`);
	await again.serves();
	expect(existsSync(join(pl.home, SNAPSHOT_DIR))).toBe(false);
});

it("a version that served and then stopped answering keeps what was written to it", async () => {
	const pl = await homeAt("served", oldMigrations);
	const trial = trialOf(pl.home);
	const app = await start(pl.home, "served");
	await app.serves();
	pl.keep("proof.since");
	await kill(app.child);

	const { outcome } = await judge(pl.home, trial);

	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
	expect(outcome).toMatchObject({ from: FROM, to: TO, result: "committed", restored: false, reason: "crashed" });
});

it("a rollback cut short is not finished under the server that has the home", async () => {
	const pl = await homeAt("owned", newMigrations);
	const before = join(root, "owned.db");
	cpSync(pl.databaseFile, before);
	const app = await start(pl.home, "owned");
	await app.serves();
	pl.keep("proof.since");
	// What a second start sees that read the marker before the first one took the home.
	const snapshot = join(pl.home, SNAPSHOT_DIR);
	mkdirSync(snapshot, { recursive: true });
	cpSync(before, join(snapshot, "prismalens.db"));
	writeFileSync(join(snapshot, "RESTORE"), "");

	const owner = readWorkspaceLock(pl.home);
	expect(owner).toMatchObject({ pid: app.child.pid, port: app.port });
	expect(() => completePendingRestore(pl.home)).toThrow(
		expect.objectContaining({ name: "WorkspaceLockedError", lockPath: join(pl.home, WORKSPACE_LOCK_FILE), owner }),
	);

	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
	expect(await app.answers()).toBe(200);
});

it("a due schedule and an interrupted run wait for the commit, then each is taken up once", async () => {
	const pl = await homeAt("effects", newMigrations);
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
	const events = () =>
		pl
			.read<{ event: string }>("SELECT event FROM thread_events WHERE threadId = 'cut' ORDER BY ordinal")
			.map((row) => JSON.parse(row.event));
	trialOf(pl.home);
	const app = await start(pl.home, "effects", { COMMIT_AT: "before", COMMIT_THEN: "hold" });
	await app.stoppedAtCommit();
	expect(await app.answers()).toBeNull();
	expect(state()).toEqual({ ticks: 0, job: "running", thread: "running" });

	app.release();
	await app.serves();
	await until("the schedule's missed time is decided", () => state().ticks !== 0);

	expect(state()).toEqual({ ticks: 1, job: "failed", thread: "failed" });
	expect(events()).toEqual([
		expect.objectContaining({ kind: "run_interrupted", runId: "cut", turnId: "cut-turn", reason: "restart" }),
	]);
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

it.each([
	["a missing HTTPS file", { PRISMALENS_PROTOCOL: "https", PRISMALENS_SSL_KEY: "no.key", PRISMALENS_SSL_CERT: "no.crt" }, "SSL Key or Cert file not found. Key: no.key, Cert: no.crt"],
	["any CORS origin", { PRISMALENS_CORS_ORIGIN: "*" }, 'PRISMALENS_CORS_ORIGIN="*" is not allowed with credentials. Use specific origins like "https://example.com,https://app.example.com"'],
	["plain HTTP on the network", { PRISMALENS_HOST: "0.0.0.0" }, "Refusing to serve plain HTTP on 0.0.0.0: the device cookie would cross the network unencrypted. Use `pl up --tailscale-serve` to reach PrismaLens from other devices over HTTPS, or pass --lan (PRISMALENS_LAN=1) to accept plain HTTP on your network."],
])("a new version refuses %s before it migrates, with no trial, so the old one can still run", async (what, at, error) => {
	const name = `refused-${what.split(" ")[1]}`;
	const pl = await homeAt(name, oldMigrations);
	const app = await start(pl.home, name, at);

	expect(await app.exited()).toBe(1);

	expect(app.errors()).toEqual([error]);
	const { status } = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: oldMigrations });
	expect(status).toBe("up-to-date");
	expect(pl.migrations()).toEqual(old);
	expect(pl.kept()).toEqual(["proof.before"]);
	expect(existsSync(join(pl.home, "data", "backups"))).toBe(false);
});

it("a new version that can't read the database it migrated puts the old one back and exits, with no trial", async () => {
	const pl = await homeAt("unreadable", newMigrations);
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
	const pl = await homeAt("unreadable-again", newMigrations);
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
	const cut = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: newMigrations });
	expect(cut.unprovenBackup).toBe(cut.backupFile);

	const app = await start(pl.home, "readable-again");
	await app.serves();
	await kill(app.child);

	const { status, unprovenBackup } = await runMigrations({ databaseFile: pl.databaseFile, migrationsDir: newMigrations });
	expect({ status, unprovenBackup }).toEqual({ status: "up-to-date", unprovenBackup: null });
	expect(pl.migrations()).toEqual(all);
	expect(pl.kept()).toEqual(["proof.before"]);
});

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

	expect(outcome).toMatchObject({ result: "rolled-back", restored: false, reason: "crashed" });
	expect(readOutcome(pl.home)).toMatchObject({ result: "rolled-back", restored: false });
	expect(started).toEqual([FROM]);
	expect(pl.kept()).toEqual(["proof.before", "proof.since"]);
});
