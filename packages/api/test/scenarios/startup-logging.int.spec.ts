// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { resetConfig } from "@prismalens/config";
import { Logger } from "@prismalens/logger";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../scripts/fakes/fake-acp-agent.mjs";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 4 ms; 3x, rounded up to the second, at least 5 s (#1154)

// Set at import, before the app module reads the config. Both boots share one
// migrated database and write to their own log directory.
const WORKSPACE = mkdtempSync(join(tmpdir(), "pl-startup-logging-"));
const originalEnv = { ...process.env };
process.env.PRISMALENS_HOME = join(WORKSPACE, "data");

const DEBUG = 20;
const INFO = 30;
const WARN = 40;

interface LogRecord {
	level: number;
	context?: string;
	msg: string;
}

function readRecords(logDir: string): LogRecord[] {
	const file = join(logDir, "prismalens.1.log");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf-8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as LogRecord);
}

/** One `AppModule` start as `main.ts` wires its logger; returns what reached the log file. */
async function bootAndReadLog(level: "info" | "debug") {
	const logDir = join(WORKSPACE, `logs-${level}`);
	process.env.PRISMALENS_LOG_FILE_LOCATION = logDir;
	process.env.PRISMALENS_LOG_LEVEL = level;
	Logger.resetInstance();
	resetConfig();

	const { runMigrations } = await import("@prismalens/database/migrator");
	await runMigrations({ log: () => {} });
	const { NestFactory } = await import("@nestjs/core");
	const { LoggerService } = await import("@prismalens/logger/nestjs");
	const { API_ROUTE_OPTIONS } = await import("../../src/shared/constants/routes.js");
	const { AppModule } = await import("../../src/app.module.js");
	const { AlertPullService } = await import(
		"../../src/modules/alerts/alert-pull.service.js"
	);
	const pull = vi.spyOn(AlertPullService.prototype, "pull");

	const app: INestApplication = await NestFactory.create(AppModule, {
		...API_ROUTE_OPTIONS,
		bufferLogs: true,
		forceCloseConnections: true,
	});
	app.useLogger(await app.resolve(LoggerService));
	await app.init();

	// The boot pull is not awaited by Nest; its announcement follows its result.
	const pulls = await Promise.all(pull.mock.results.map((r) => r.value));
	pull.mockRestore();

	// Records are written in order, so once this one is on disk all earlier ones are.
	new Logger("StartupLoggingSentinel").warn("startup complete");
	await vi.waitFor(
		() =>
			expect(
				readRecords(logDir).filter((r) => r.msg === "startup complete"),
			).toHaveLength(1),
		{ timeout: 20_000, interval: 50 },
	);
	const records = readRecords(logDir);
	return {
		app,
		records,
		pulledSources: pulls.map((p) => p.sources as number),
	};
}

beforeAll(() => {
	const bin = join(WORKSPACE, "harness-bin");
	mkdirSync(bin);
	installFakeAgent(bin, {
		session: "success",
		stateDir: join(WORKSPACE, "fake-state"),
	});
	Object.assign(process.env, {
		PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
		PRISMALENS_LOG_CONSOLE: "quiet",
	});
	// The boot pull is skipped under CI and the demo seed; with no sources it reaches no network.
	delete process.env.CI;
	delete process.env.PRISMALENS_SEED_DEMO;
	delete process.env.PRISMALENS_LOG_FILE_NAME;
	delete process.env.PRISMALENS_RUN_MODE;
});

afterAll(() => {
	process.env = { ...originalEnv };
	Logger.resetInstance();
	resetConfig();
	try {
		rmSync(WORKSPACE, { recursive: true, force: true });
	} catch {}
});

describe("Startup logging at the default info level", () => {
	let boot: Awaited<ReturnType<typeof bootAndReadLog>>;

	beforeAll(async () => {
		boot = await bootAndReadLog("info");
	}, 60_000);
	afterAll(async () => {
		await boot?.app.close();
	});

	it("writes no info record while AppModule starts with no alert sources", () => {
		const infoByContext: Record<string, number> = {};
		for (const r of boot.records.filter((r) => r.level === INFO)) {
			const context = r.context ?? "(none)";
			infoByContext[context] = (infoByContext[context] ?? 0) + 1;
		}

		expect(boot.pulledSources).toEqual([0]);
		expect(infoByContext).toEqual({});
	});

	it("writes no debug record and still writes warnings", () => {
		expect(boot.records.filter((r) => r.level === DEBUG)).toEqual([]);
		expect(
			boot.records
				.filter((r) => r.context === "StartupLoggingSentinel")
				.map((r) => [r.msg, r.level]),
		).toEqual([["startup complete", WARN]]);
	});
});

describe("Startup logging at the debug level", () => {
	let boot: Awaited<ReturnType<typeof bootAndReadLog>>;

	beforeAll(async () => {
		boot = await bootAndReadLog("debug");
	}, 60_000);
	afterAll(async () => {
		await boot?.app.close();
	});

	it.each([
		"NestFactory",
		"InstanceLoader",
		"RoutesResolver",
		"RouterExplorer",
		"NestApplication",
	])("writes %s bootstrap records, all at debug", (context) => {
		const levels = boot.records
			.filter((r) => r.context === context)
			.map((r) => r.level);

		expect([...new Set(levels)]).toEqual([DEBUG]);
	});

	it.each([
		["NestFactory", "Starting Nest application..."],
		["InstanceLoader", "AppModule dependencies initialized"],
		["NestApplication", "Nest application successfully started"],
	])("writes %s '%s' once, at debug", (context, message) => {
		expect(
			boot.records
				.filter((r) => r.msg === message)
				.map((r) => [r.context, r.level]),
		).toEqual([[context, DEBUG]]);
	});

	it.each([
		["CredentialsService", "TokenVault initialized successfully", 2],
		["PrismaService", "Database connection established", 1],
		["DispatchService", "Dispatch loop started", 1],
		["TokenRefreshProcessor", "Token refresh sweep registered", 1],
		["AlertPullService", "Boot pull: 0 source(s)", 1],
	])("writes %s '%s' %i time(s), at debug", (context, prefix, times) => {
		expect(
			boot.records
				.filter((r) => r.msg.startsWith(prefix))
				.map((r) => [r.context, r.level]),
		).toEqual(Array.from({ length: times }, () => [context, DEBUG]));
	});
});
