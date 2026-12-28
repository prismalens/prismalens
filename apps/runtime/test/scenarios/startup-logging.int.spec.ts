// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { resetConfig } from "../../src/host/config/index.js";
import { Logger } from "../../src/host/logger/index.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../scripts/fakes/fake-acp-agent.mjs";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 4 ms; 3x, rounded up to the second, at least 5 s (#1154)

// Set at import, before the app reads the config. Both boots share one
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

/** One start of the services as `main.ts` opens them; returns what reached the log file. */
async function bootAndReadLog(level: "info" | "debug") {
	const logDir = join(WORKSPACE, `logs-${level}`);
	process.env.PRISMALENS_LOG_FILE_LOCATION = logDir;
	process.env.PRISMALENS_LOG_LEVEL = level;
	Logger.resetInstance();
	resetConfig();

	const { runMigrations } = await import("../../src/store/migrator/index.js");
	await runMigrations({ log: () => {} });
	const { openServices } = await import("../../src/bootstrap/services.js");

	const scope = Scope.makeUnsafe();
	await Effect.runPromise(Scope.provide(openServices, scope));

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
		close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
		records,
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
		await boot?.close();
	});

	it("writes no info record while the services start with no sources", () => {
		const infoByContext: Record<string, number> = {};
		for (const r of boot.records.filter((r) => r.level === INFO)) {
			const context = r.context ?? "(none)";
			infoByContext[context] = (infoByContext[context] ?? 0) + 1;
		}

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
		await boot?.close();
	});

	it.each([
		["CredentialsService", "TokenVault initialized successfully", 1],
		["PrismaService", "Database connection established", 1],
		["DispatchService", "Dispatch loop started", 1],
		["TokenRefreshProcessor", "Token refresh sweep registered", 1],
	])("writes %s '%s' %i time(s), at debug", (context, prefix, times) => {
		expect(
			boot.records
				.filter((r) => r.msg.startsWith(prefix))
				.map((r) => [r.context, r.level]),
		).toEqual(Array.from({ length: times }, () => [context, DEBUG]));
	});
});
