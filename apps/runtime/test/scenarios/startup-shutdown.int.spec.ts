// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How the built API takes its home and gives it back, as real processes on one home, one after another. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { Schedule } from "@prismalens/wire";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LAUNCHER_STOP_MESSAGE, withoutLogFields } from "../../src/host/config/index.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const pl = new ScenarioApp();
const HOME = process.env.PRISMALENS_HOME as string;
const LOCK = join(HOME, "run", "prismalens.lock");
const DATABASE = join(HOME, "data", "prismalens.db");
const NOTES = join(pl.workspace, "notes.jsonl");
// The api package's `test` script builds dist first, so this spawns the current build.
const MAIN = resolve("dist/src/bootstrap/main.js");
const PROBE = pathToFileURL(resolve("test/scenarios/support/stop-probe.mjs")).href;
/** The stop's signal, raised again once everything is released. Windows ends the process with code 1. */
const STOPPED = process.platform === "win32" ? [1, null] : [null, "SIGTERM"];

let child: ChildProcess;

// The first start pairs this test and opts the fake agent in; the processes below find both in the home.
beforeAll(async () => {
	await pl.boot();
	// Titles off: the thread namer opens its own session beside turn 1 (#1435).
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
	await pl.stop();
}, 90_000);
beforeEach(() => rmSync(NOTES, { force: true }));
afterEach(async () => {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	await exited;
});
afterAll(() => pl.dispose());

const lines = (file: string) =>
	existsSync(file)
		? readFileSync(file, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((line) => JSON.parse(line))
		: [];
const notes = () => lines(NOTES);

function sql<T>(statement: string, ...values: string[]): T[] {
	const db = new DatabaseSync(DATABASE, { timeout: 10_000 });
	try {
		return db.prepare(statement).all(...values) as T[];
	} finally {
		db.close();
	}
}
/** What the home's record says of the last process on it: stopped cleanly, or cut off. */
const lastRun = () => {
	const [row] = sql<{ value: string }>("SELECT value FROM settings WHERE key = 'runtime.lifecycle'");
	return JSON.parse(row?.value as string).stoppedAt === null ? "cut off" : "stopped cleanly";
};

async function takenPort() {
	const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	return {
		port,
		free: async () => {
			server.close();
			await once(server, "close");
		},
	};
}

async function start(probe = "", onPort?: number) {
	const { port, free } = onPort ? { port: onPort, free: async () => {} } : await takenPort();
	await free();
	child = spawn(process.execPath, ["--import", PROBE, MAIN], {
		env: {
			...process.env,
			NODE_ENV: "production",
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_LOG_CONSOLE: "quiet",
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			PROBE: probe,
			PROBE_NOTES: NOTES,
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		windowsHide: true,
	});
	const app = child;
	let output = "";
	app.stdout?.on("data", (chunk) => (output += String(chunk)));
	app.stderr?.on("data", (chunk) => (output += String(chunk)));
	const closed = once(app, "close");
	pl.url = `http://127.0.0.1:${port}`;
	return {
		serves: () =>
			eventually(
				async () => {
					if (app.exitCode !== null || app.signalCode !== null) throw new Error(`it exited: ${output}`);
					return fetch(`${pl.url}/health/ready`).then(
						(res) => res.status,
						() => null,
					);
				},
				(status) => status === 200,
				"PrismaLens to serve",
				90_000,
			),
		stop: () => app.send(LAUNCHER_STOP_MESSAGE),
		exited: async () => {
			await closed;
			return [app.exitCode, app.signalCode];
		},
		errors: () =>
			output
				.split(/\r?\n/)
				.filter((line) => line.startsWith("ERROR: "))
				.map((line) => withoutLogFields(line).replace(/^ERROR: /, "")),
		output: () => output,
	};
}

/** A thread whose agent holds its first turn; the agent's own process. */
async function heldTurn(name: string): Promise<{ id: string; agent: number }> {
	const id = await pl.startChat(`${name} fake-session:live-stuck`, "auto");
	const prompts = join(pl.fakeState, "prompts.jsonl");
	const mine = () => lines(prompts).filter((p) => JSON.stringify(p.prompt).includes(name));
	const [prompt] = await eventually(async () => mine(), (all) => all.length === 1, "the agent's prompt", 60_000);
	return { id, agent: Number(String(prompt.sessionId).split("-").at(-1)) };
}

const gone = (pid: number) =>
	eventually(
		async () => {
			try {
				process.kill(pid, 0);
				return "running";
			} catch (e) {
				return (e as NodeJS.ErrnoException).code;
			}
		},
		(state) => state === "ESRCH",
		`process ${pid} to be gone`,
		10_000,
	);

it("a stop closes the port, then the database, and gives the home's lock back last", async () => {
	const app = await start();
	await app.serves();
	expect(existsSync(LOCK)).toBe(true);

	app.stop();

	expect(await app.exited()).toEqual(STOPPED);
	expect(notes()).toEqual([
		{ database: "closing", locked: true, answers: false },
		{ database: "closed", locked: true },
	]);
	expect(existsSync(LOCK)).toBe(false);
	expect(lastRun()).toBe("stopped cleanly");
	expect(app.errors()).toEqual([]);
});

it("every service has started before the port opens, and has stopped, in its turn, before the database closes", async () => {
	const app = await start("order");
	await app.serves();
	app.stop();

	expect(await app.exited()).toEqual(STOPPED);
	expect(notes()).toEqual([
		"RuntimeLifecycleService.onModuleInit",
		"DispatchService.onModuleInit",
		"InboxService.onModuleInit",
		"SessionLifecycleService.onModuleInit",
		"AgentInstallService.onModuleInit",
		"ImagesService.onModuleInit",
		"IntegrationsService.onModuleInit",
		"TokenRefreshProcessor.onModuleInit",
		"UpdateService.onModuleInit",
		"ToolAsksService.onModuleInit",
		"RunWorkspacesService.onModuleInit",
		"CronService.onModuleInit",
		"RemoteBranchesService.onModuleInit",
		"PullRequestsService.onModuleInit",
		"ThreadLifecycleService.onModuleInit",
		"RepositoriesService.onModuleInit",
		"PrSubscriptionsService.onModuleInit",
		"ThreadBatchService.onModuleInit",
		"TreeGateway.onModuleInit",
		"ThreadTools.onModuleInit",
		"PreviewsService.onApplicationBootstrap",
		"TelemetryService.onApplicationBootstrap",
		"RuntimeLifecycleService.onApplicationBootstrap",
		"HarnessService.onApplicationBootstrap",
		"PriceRefreshService.onApplicationBootstrap",
		"HarnessRefreshService.onApplicationBootstrap",
		"DraftsService.onApplicationBootstrap",
		"ThreadCommandsService.onApplicationBootstrap",
		"SchedulesService.onApplicationBootstrap",
		"ProposalsService.onApplicationBootstrap",
		"ThreadTreeService.onApplicationBootstrap",
		"BrowserHostService.onApplicationBootstrap",
		"PushService.onApplicationBootstrap",
		"AttentionService.onApplicationBootstrap",
		{ port: "open", running: [] },
		{ port: "closed" },
		"BrowserHostService.onModuleDestroy",
		"DesktopBrowser.onModuleDestroy",
		"ThreadTreeService.onModuleDestroy",
		"ThreadBatchService.onModuleDestroy",
		"ThreadContextService.onModuleDestroy",
		"PrSubscriptionsService.onModuleDestroy",
		"ThreadLifecycleService.onModuleDestroy",
		"RemoteBranchesService.onModuleDestroy",
		"SchedulesService.onModuleDestroy",
		"CronService.onModuleDestroy",
		"RunWorkspacesService.onModuleDestroy",
		"StreamRelayService.onModuleDestroy",
		"ThreadCommandsService.onModuleDestroy",
		"DraftsService.onModuleDestroy",
		"UpdateService.onModuleDestroy",
		"TokenRefreshProcessor.onModuleDestroy",
		"IntegrationsService.onModuleDestroy",
		"HarnessRefreshService.onModuleDestroy",
		"PriceRefreshService.onModuleDestroy",
		"TelemetryService.onModuleDestroy",
		"AttentionService.beforeApplicationShutdown",
		"DispatchService.beforeApplicationShutdown",
		"RuntimeLifecycleService.beforeApplicationShutdown",
		"PushService.onApplicationShutdown",
		"OutsideAppsService.onApplicationShutdown",
		"TerminalService.onApplicationShutdown",
		"HarnessService.onApplicationShutdown",
		{ database: "closing", locked: true, answers: false, running: [] },
		{ database: "closed", locked: true },
	]);
});

it("a stop ends an open stream at once, waits for a held write, and leaves the running turn for the next start", async () => {
	const app = await start();
	await app.serves();
	const { id, agent } = await heldTurn("held-across-stop");
	const stream = await pl.fetchRaw("/live/changes");
	const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
	const streaming = (async () => {
		try {
			while (!(await reader.read()).done);
		} catch {}
		return "over";
	})();
	const writer = new DatabaseSync(DATABASE, { timeout: 10_000 });
	try {
		writer.exec("BEGIN IMMEDIATE");
		app.stop();
		const held = new Promise((done) => setTimeout(() => done("open"), 1_500));
		expect(await Promise.race([streaming, held])).toBe("over");
		await held;
		expect([child.exitCode, child.signalCode, existsSync(LOCK)]).toEqual([null, null, true]);
		writer.exec("ROLLBACK");
	} finally {
		writer.close();
	}

	expect(await app.exited()).toEqual(STOPPED);
	expect(lastRun()).toBe("stopped cleanly");
	expect(sql("SELECT status, claimedBy IS NOT NULL AS claimed FROM jobs WHERE threadId = ?", id)).toEqual([
		{ status: "running", claimed: 1 },
	]);
	const kinds = sql<{ kind: string }>("SELECT json_extract(event, '$.kind') AS kind FROM thread_events WHERE threadId = ?", id);
	expect(kinds.filter(({ kind }) => kind === "error")).toEqual([]);
	await gone(agent);
});

it("a stop whose server and database both fail to close names both failures and still gives the lock back", async () => {
	const app = await start("failing-release");
	await app.serves();

	app.stop();

	expect(await app.exited()).toEqual(STOPPED);
	expect(app.errors()).toEqual([
		"Shutdown failed: the server could not be closed",
		"Shutdown failed: the database could not be closed",
	]);
	expect(existsSync(LOCK)).toBe(false);
});

it("a stop that comes while the services are being built closes them before the process ends, and it never serves", async () => {
	const app = await start("stop-in-start");
	await once(child, "message");

	app.stop();

	expect(await app.exited()).toEqual(STOPPED);
	expect(notes()).toEqual([
		{ database: "closing", locked: true, answers: false },
		{ database: "closed", locked: true },
	]);
	expect(lastRun()).toBe("stopped cleanly");
	expect(existsSync(LOCK)).toBe(false);
	expect(app.output()).not.toContain("PrismaLens API running on");
	expect(app.errors()).toEqual([]);
});

it("a start whose port is taken closes what it built, then exits 1 with that reason alone", async () => {
	const { port, free } = await takenPort();
	try {
		const app = await start("", port);

		expect(await app.exited()).toEqual([1, null]);
		expect(app.errors()).toEqual([
			`Port ${port} on 127.0.0.1 is already in use. Specify a different port with --port or PRISMALENS_PORT.`,
		]);
	} finally {
		await free();
	}
	expect(notes().map((n) => n.database)).toEqual(["closing", "closed"]);
	expect(lastRun()).toBe("stopped cleanly");
	expect(existsSync(LOCK)).toBe(false);
});

it("a start over https whose certificate is missing exits 1 naming both files, before anything is built", async () => {
	const [key, cert] = [join(pl.workspace, "tls.key"), join(pl.workspace, "tls.crt")];
	writeFileSync(key, "synthetic");
	vi.stubEnv("PRISMALENS_PROTOCOL", "https");
	vi.stubEnv("PRISMALENS_SSL_KEY", key);
	vi.stubEnv("PRISMALENS_SSL_CERT", cert);
	try {
		const app = await start();

		expect(await app.exited()).toEqual([1, null]);
		expect(app.errors()).toEqual([`SSL Key or Cert file not found. Key: ${key}, Cert: ${cert}`]);
	} finally {
		vi.unstubAllEnvs();
	}
	expect(notes()).toEqual([]);
	expect(existsSync(LOCK)).toBe(false);
});

it("a schedule that came due while PrismaLens was off is decided once over two starts", async () => {
	const first = await start();
	await first.serves();
	const { id } = await pl.api<Schedule>("/schedules", {
		method: "POST",
		body: {
			name: "due",
			repositoryId: null,
			brief: "Say hello.",
			recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
			harness: "claude-code",
			model: null,
			effort: null,
			accessLevel: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		},
	});
	first.stop();
	expect(await first.exited()).toEqual(STOPPED);
	sql("UPDATE schedules SET nextRunAt = createdAt WHERE id = ?", id);
	const ticks = () => sql<{ n: number }>("SELECT count(*) AS n FROM schedule_ticks WHERE scheduleId = ?", id)[0]?.n;
	expect(ticks()).toBe(0);

	const second = await start();
	await second.serves();
	await eventually(async () => ticks(), (n) => n !== 0, "the missed time to be decided", 30_000);
	second.stop();
	expect(await second.exited()).toEqual(STOPPED);
	const third = await start();
	await third.serves();
	// A stop waits for the pass every start makes.
	third.stop();
	expect(await third.exited()).toEqual(STOPPED);

	expect(ticks()).toBe(1);
});

it("nothing PrismaLens started keeps its process alive once it has stopped, and its agent is gone", async () => {
	const app = await start("no-reraise");
	await app.serves();
	const { agent } = await heldTurn("natural-exit");

	app.stop();

	const late = new Promise((done) => setTimeout(() => done(notes().filter((n) => "left" in n)), 20_000).unref());
	expect(await Promise.race([app.exited(), late])).toEqual([0, null]);
	expect(existsSync(LOCK)).toBe(false);
	await gone(agent);
});
