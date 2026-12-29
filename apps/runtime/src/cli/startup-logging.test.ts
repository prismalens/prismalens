// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHome } from "../host/config/index.js";
import { hasIpv6 } from "./up-console.js";

// The API entrypoint `pl up` imports and the desktop app spawns; turbo builds it
// before this package's tests (`^build`).
const API_MAIN = fileURLToPath(
	new URL("../../dist/src/bootstrap/main.js", import.meta.url),
);
const BOOT_MS = 90_000;

const DEBUG = 20;
const INFO = 30;
const WARN = 40;
const ERROR = 50;

const FRAMEWORK = /^(Nest\w*|InstanceLoader|RoutesResolver|RouterExplorer|MiddlewareModule|LazyModuleLoader|ExpressAdapter)$/;

interface LogRecord {
	level: number;
	context?: string;
	msg: string;
}

interface Run {
	code: number | null;
	stdout: string;
	stderr: string;
	records: LogRecord[];
	workspace: string;
	logDir: string;
	port: number;
}

const roots: string[] = [];
afterAll(() => {
	for (const root of roots)
		try {
			rmSync(root, { recursive: true, force: true });
		} catch {}
});

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

function readRecords(logDir: string): LogRecord[] {
	if (!existsSync(logDir)) return [];
	return readdirSync(logDir)
		.filter((f) => /^prismalens\.\d+\.log$/.test(f))
		.sort()
		.flatMap((f) => readFileSync(join(logDir, f), "utf-8").split("\n"))
		.filter(Boolean)
		.map((line) => JSON.parse(line) as LogRecord);
}

const READY = /PrismaLens API running on /;

/**
 * Spawns the API as the desktop app does (stdout ignored there, captured here to
 * prove it stays empty) and stops it once the ready line reaches the log file, or
 * waits for its exit when `expectExit` is set.
 */
async function boot(
	env: Record<string, string>,
	opts: {
		expectExit?: boolean;
		workspace?: string;
		host?: string;
		onReady?: (logDir: string) => void;
		main?: string;
	} = {},
): Promise<Run> {
	const workspace =
		opts.workspace ?? mkdtempSync(join(tmpdir(), "pl-startup-log-"));
	if (!opts.workspace) roots.push(workspace);
	const logDir = join(workspace, "logs");
	const port = await freePort();
	const earlier = readRecords(logDir).length;
	const child = spawn(process.execPath, [opts.main ?? API_MAIN], {
		env: {
			PATH: process.env.PATH ?? "",
			SystemRoot: process.env.SystemRoot ?? "",
			NODE_ENV: "production",
			PRISMALENS_HOME: workspace,
			PRISMALENS_LOG_FILE_LOCATION: logDir,
			PRISMALENS_HOST: opts.host ?? "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			...env,
		},
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => (stdout += String(d)));
	child.stderr.on("data", (d) => (stderr += String(d)));
	const exited = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));

	const deadline = Date.now() + BOOT_MS;
	let code: number | null = null;
	let done = false;
	void exited.then((c) => {
		code = c;
		done = true;
	});
	let startupRecords: LogRecord[] | undefined;
	while (!done && Date.now() < deadline) {
		if (!opts.expectExit) {
			const records = readRecords(logDir).slice(earlier);
			if (records.some((r) => READY.test(r.msg))) {
				startupRecords = records;
				opts.onReady?.(logDir);
				break;
			}
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	if (!done) {
		child.kill();
		code = await exited;
	}
	const finalRecords = readRecords(logDir).slice(earlier);
	return {
		code,
		stdout,
		stderr,
		records: startupRecords && finalRecords.length < startupRecords.length
			? startupRecords
			: finalRecords,
		workspace,
		logDir,
		port,
	};
}

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const readyRecords = (run: Run) => run.records.filter((r) => READY.test(r.msg));
const startupLog = (run: Run) => run.records.filter((r) => !(
	r.level === INFO &&
	r.context === "WorkspaceLockShutdownService" &&
	r.msg === "Workspace lock released on SIGTERM"
));

describe("API startup on the real entrypoint, at the default level", { timeout: BOOT_MS * 2 + 30_000 }, () => {
	let cold: Run;
	let warm: Run;

	beforeAll(async () => {
		cold = await boot({ PRISMALENS_RUN_MODE: "electron" });
		warm = await boot({ PRISMALENS_RUN_MODE: "electron" }, { workspace: cold.workspace });
	}, BOOT_MS * 2);

	it("writes one ready line carrying URL, version, data dir and log dir", () => {
		expect(readyRecords(cold).map((r) => r.level)).toEqual([INFO]);
		const ready = readyRecords(cold)[0]?.msg ?? "";
		expect(ready).toContain(`http://127.0.0.1:${cold.port}`);
		expect(ready).toMatch(/\(v\d+\.\d+\.\d+/);
		expect(ready).toContain(`data: ${cold.workspace}`);
		expect(ready).toContain(`logs: ${cold.logDir}`);
	});

	it("writes at most a handful of records, and every info one is the ready line or a migration summary", () => {
		const records = startupLog(cold);
		const info = records.filter((r) => r.level === INFO);
		const schemaDir = fileURLToPath(
			new URL("../../../../packages/@prismalens/database/prisma/sqlite/schema", import.meta.url),
		);
		const expectedMigrations = readdirSync(schemaDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && existsSync(join(schemaDir, entry.name, "migration.sql")))
			.map((entry) => entry.name)
			.sort();

		expect(records.length).toBeLessThanOrEqual(6);
		expect(info.filter((r) => !READY.test(r.msg)).map((r) => r.msg)).toEqual([
			`Database migrated: ${expectedMigrations.join(", ")}`,
		]);
		expect(cold.records.filter((r) => r.level < INFO)).toEqual([]);
	});

	it("writes no framework bootstrap record at info or below", () => {
		expect(
			cold.records.filter((r) => FRAMEWORK.test(r.context ?? "") && r.level < WARN),
		).toEqual([]);
	});

	it("puts only the ready line and warnings or errors on the desktop's stderr, and nothing on stdout", () => {
		// A fresh workspace's first boot also announces its generated secrets; the warm one shows the steady state.
		const err = lines(warm.stderr);

		expect(lines(cold.stdout)).toEqual([]);
		expect(lines(warm.stdout)).toEqual([]);
		expect(err.filter((l) => !/^(WARN|ERROR):/.test(l))).toEqual([
			expect.stringMatching(/^INFO: PrismaLens API running on http:\/\/127\.0\.0\.1:\d+ /),
		]);
		expect(cold.stderr).not.toContain("[Nest]");
	});

	it("on a warm restart writes the ready line and no migration summary", () => {
		const after = startupLog(warm);

		expect(after.filter((r) => r.level === INFO).map((r) => r.msg)).toEqual([
			expect.stringMatching(READY),
		]);
		expect(after.filter((r) => r.level < INFO)).toEqual([]);
	});
});

describe("API startup with full detail requested", { timeout: BOOT_MS + 30_000 }, () => {
	it("PRISMALENS_LOG_LEVEL=debug writes framework bootstrap records and captures records after readiness", async () => {
		const late = { level: INFO, msg: "late fixture record" };
		const run = await boot({ PRISMALENS_LOG_LEVEL: "debug" }, {
			onReady(logDir) {
				appendFileSync(join(logDir, "prismalens.1.log"), `${JSON.stringify(late)}\n`);
			},
		});
		expect(run.records.filter((r) => r.msg === late.msg)).toEqual([late]);
		const framework = run.records.filter((r) => FRAMEWORK.test(r.context ?? ""));

		expect([...new Set(framework.map((r) => r.level))]).toEqual([DEBUG]);
		expect(
			framework.map((r) => `${r.context}: ${r.msg}`),
		).toEqual(
			expect.arrayContaining([
				"NestFactory: Starting Nest application...",
				"InstanceLoader: AppModule dependencies initialized",
				"InstanceLoader: ThreadsModule dependencies initialized",
			]),
		);
	});

	it("debug with a verbose electron console sends them to stderr, never stdout", async () => {
		const run = await boot({
			PRISMALENS_LOG_LEVEL: "debug",
			PRISMALENS_LOG_CONSOLE: "verbose",
			PRISMALENS_RUN_MODE: "electron",
		});

		expect(lines(run.stdout)).toEqual([]);
		expect(
			lines(run.stderr).filter((l) => l.includes("InstanceLoader")).length,
		).toBeGreaterThan(10);
	});

	it("a verbose console alone stays at info: no framework lines, one ready line", async () => {
		const run = await boot({
			PRISMALENS_LOG_CONSOLE: "verbose",
			PRISMALENS_RUN_MODE: "electron",
		});
		const err = lines(run.stderr);

		expect(lines(run.stdout)).toEqual([]);
		expect(err.filter((l) => /InstanceLoader|RouterExplorer|RoutesResolver/.test(l))).toEqual([]);
		expect(err.filter((l) => READY.test(l))).toHaveLength(1);
	});
});

describe("API startup that fails", { timeout: BOOT_MS + 30_000 }, () => {
	it("a provider that fails to construct exits 1 with its error in the log file and no framework lines on the console", async () => {
		const run = await boot(
			{ PRISMALENS_ENCRYPTION_KEY: "abcd" },
			{ expectExit: true },
		);
		const console = `${run.stdout}${run.stderr}`;

		expect(run.code).toBe(1);
		expect(
			run.records.filter((r) => r.level >= ERROR).map((r) => [r.context, r.msg]),
		).toContainEqual([
			"Bootstrap",
			"Startup failed: Hex key must be 64 characters (32 bytes)",
		]);
		expect(console).not.toMatch(/\[Nest\]|InstanceLoader|RoutesResolver/);
	});

	it("a workspace another live process holds exits 1 with the refusal in the log file", async () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-startup-log-"));
		roots.push(workspace);
		openHome(workspace);
		mkdirSync(join(workspace, "run"));
		const lock = join(workspace, "run", "prismalens.lock");
		// This test process is the live owner the refusal must name.
		writeFileSync(
			lock,
			JSON.stringify({ pid: process.pid, port: 1, host: "127.0.0.1", startedAt: new Date().toISOString() }),
		);
		const run = await boot({}, { expectExit: true, workspace });

		expect(run.code).toBe(1);
		expect(
			run.records.filter((r) => r.level >= ERROR).map((r) => [r.context, r.msg]),
		).toEqual([
			[
				"Bootstrap",
				expect.stringMatching(
					new RegExp(`^Another PrismaLens process \\(pid ${process.pid}, port 1, `),
				),
			],
		]);
	});
});

describe("API startup on an IPv6 loopback", { timeout: BOOT_MS + 30_000 }, () => {
	it.skipIf(!hasIpv6())(
		"writes a ready URL that parses, http://[::1]:<port> (skipped where the host has no IPv6)",
		async () => {
			const run = await boot({}, { host: "::1" });
			const url = readyRecords(run)[0]?.msg.match(/running on (\S+)/)?.[1] ?? "";

			expect(url).toBe(`http://[::1]:${run.port}`);
			expect(new URL(url).hostname).toBe("[::1]");
		},
	);
});

// `pnpm dev` empties `dist` and compiles into it without copying the migration SQL there.
describe("the compiled API with no SQL beside it, as `pnpm dev` runs it", { timeout: BOOT_MS + 30_000 }, () => {
	const SHIPPED = join("prisma", "sqlite", "schema");
	const lineage = fileURLToPath(new URL(`../../../../packages/@prismalens/database/${SHIPPED}`, import.meta.url));
	let out: string;

	beforeAll(() => {
		// Beside `dist`, so every relative path out of it is the same length.
		out = mkdtempSync(fileURLToPath(new URL("../../.tmp-watch-build-", import.meta.url)));
		roots.push(out);
		cpSync(fileURLToPath(new URL("../../dist/src", import.meta.url)), join(out, "src"), { recursive: true });
	}, 60_000);

	const resolved = async (): Promise<string> =>
		(await import(pathToFileURL(join(out, "src/store/migrator/migration-source.js")).href)).resolveMigrationsDir();

	it("migrates a new home from the repository's lineage and answers", async () => {
		expect(existsSync(join(out, "prisma"))).toBe(false);
		expect(await resolved()).toBe(lineage);

		const run = await boot({ NODE_ENV: "development" }, { main: join(out, "src/bootstrap/main.js") });

		expect(run.records.map((r) => r.msg)).toContainEqual(
			expect.stringMatching(/^Database migrated: 20261212000000_baseline_060/),
		);
		expect(readyRecords(run).map((r) => r.level)).toEqual([INFO]);
	});

	it("takes the SQL shipped beside it over the repository's", async () => {
		mkdirSync(join(out, SHIPPED), { recursive: true });
		expect(await resolved()).toBe(join(out, SHIPPED));
	});
});
