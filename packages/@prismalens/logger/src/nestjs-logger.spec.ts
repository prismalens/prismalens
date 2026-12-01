// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig, resetConfig } from "@prismalens/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "./index.js";
import {
	FRAMEWORK_BOOTSTRAP_CONTEXTS,
	LoggerService,
} from "./integrations/nestjs/index.js";

// pino-roll writes from a worker thread whose cold start grows with runner load.
const FILE_WAIT_MS = 20_000;

const INFO = 30;
const DEBUG = 20;
const WARN = 40;
const ERROR = 50;

const FRAMEWORK_CONTEXTS = [
	"NestFactory",
	"NestApplication",
	"NestApplicationContext",
	"InstanceLoader",
	"RoutesResolver",
	"RouterExplorer",
	"MiddlewareModule",
	"LazyModuleLoader",
	"ExpressAdapter",
];

describe("Startup log noise", { timeout: FILE_WAIT_MS + 10_000 }, () => {
	let testDir: string;
	let stdout: string;
	let stderr: string;
	const originalEnv = { ...process.env };

	beforeEach(() => {
		testDir = join(
			tmpdir(),
			`prismalens-nest-logger-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		mkdirSync(testDir, { recursive: true });
		process.env.PRISMALENS_WORKSPACE_DIR = testDir;
		delete process.env.PRISMALENS_LOG_FILE_LOCATION;
		delete process.env.PRISMALENS_LOG_FILE_NAME;
		delete process.env.PRISMALENS_LOG_LEVEL;
		delete process.env.PRISMALENS_LOG_CONSOLE;
		delete process.env.PRISMALENS_RUN_MODE;
		// Generates the workspace's secrets now, so their notices are not among the captured lines.
		resetConfig();
		getConfig();
		Logger.resetInstance();
		resetConfig();
		stdout = "";
		stderr = "";
		vi.spyOn(process.stdout, "write").mockImplementation((str: unknown) => {
			stdout += String(str);
			return true;
		});
		vi.spyOn(process.stderr, "write").mockImplementation((str: unknown) => {
			stderr += String(str);
			return true;
		});
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		Logger.resetInstance();
		resetConfig();
		vi.restoreAllMocks();
		try {
			rmSync(testDir, { recursive: true, force: true });
		} catch {}
	});

	const logFile = () => join(testDir, "logs", "prismalens.1.log");

	function readRecords(): [string, string, number][] {
		if (!existsSync(logFile())) return [];
		return readFileSync(logFile(), "utf-8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line))
			.map((r) => [r.context, r.msg, r.level]);
	}

	/** Records are written in order, so once the closing one is on disk all earlier ones are. */
	async function recordsBeforeSentinel(): Promise<[string, string, number][]> {
		new Logger("Sentinel").error("sentinel");
		await vi.waitFor(
			() => expect(readRecords().at(-1)?.[1]).toBe("sentinel"),
			{ timeout: FILE_WAIT_MS, interval: 50 },
		);
		return readRecords().slice(0, -1);
	}

	describe("LoggerService framework contexts", () => {
		it("exports every NestJS bootstrap context as framework", () => {
			expect([...FRAMEWORK_BOOTSTRAP_CONTEXTS].sort()).toEqual(
				[...FRAMEWORK_CONTEXTS].sort(),
			);
		});

		it.each(FRAMEWORK_CONTEXTS)(
			"writes %s log() at debug and keeps its warn and error, when Nest passes the context",
			async (context) => {
				process.env.PRISMALENS_LOG_LEVEL = "debug";
				const service = new LoggerService();

				service.log("framework log", context);
				service.warn("framework warn", context);
				service.error("framework error", undefined, context);

				expect(await recordsBeforeSentinel()).toEqual([
					[context, "framework log", DEBUG],
					[context, "framework warn", WARN],
					[context, "framework error", ERROR],
				]);
			},
		);

		it.each(FRAMEWORK_CONTEXTS)(
			"writes %s log() at debug when the context comes from setContext",
			async (context) => {
				process.env.PRISMALENS_LOG_LEVEL = "debug";
				const service = new LoggerService().setContext(context);

				service.log("framework log");

				expect(await recordsBeforeSentinel()).toEqual([
					[context, "framework log", DEBUG],
				]);
			},
		);

		it("leaves framework log() out of the file at the default level and keeps their warn and error", async () => {
			const service = new LoggerService();

			for (const context of FRAMEWORK_CONTEXTS)
				service.log("framework log", context);
			service.warn("framework warn", "InstanceLoader");
			service.error("framework error", undefined, "RouterExplorer");

			expect(await recordsBeforeSentinel()).toEqual([
				["InstanceLoader", "framework warn", WARN],
				["RouterExplorer", "framework error", ERROR],
			]);
		});

		it("keeps log() from other contexts at info", async () => {
			const service = new LoggerService();

			service.log("feature log", "AlertPullService");
			service.log("look-alike log", "InstanceLoaderService");
			new LoggerService().setContext("Bootstrap").log("ready log");

			expect(await recordsBeforeSentinel()).toEqual([
				["AlertPullService", "feature log", INFO],
				["InstanceLoaderService", "look-alike log", INFO],
				["Bootstrap", "ready log", INFO],
			]);
		});
	});

	describe("Logger.flush", () => {
		it("has every pending record in the log file once it resolves", async () => {
			const logger = new Logger("FlushTest");
			const messages = Array.from({ length: 200 }, (_, i) => `pending ${i}`);

			for (const message of messages) logger.info(message);
			await Logger.flush();

			expect(readRecords()).toEqual(
				messages.map((message) => ["FlushTest", message, INFO]),
			);
		});
	});

	describe("Console routing", () => {
		const lines = (chunks: string) => chunks.split("\n").filter(Boolean);

		function logOneOfEach() {
			const logger = new Logger("ConsoleTest");
			logger.info("console info");
			logger.warn("console warn");
			logger.error("console error");
		}

		it("sends verbose console records to stderr and nothing to stdout under electron", async () => {
			process.env.PRISMALENS_LOG_CONSOLE = "verbose";
			process.env.PRISMALENS_RUN_MODE = "electron";

			logOneOfEach();

			expect({ stdout: lines(stdout), stderr: lines(stderr) }).toEqual({
				stdout: [],
				stderr: [
					'INFO: console info {"context":"ConsoleTest"}',
					'WARN: console warn {"context":"ConsoleTest"}',
					'ERROR: console error {"context":"ConsoleTest"}',
				],
			});
		});

		it("sends verbose console records to stdout and nothing to stderr outside electron", async () => {
			process.env.PRISMALENS_LOG_CONSOLE = "verbose";

			logOneOfEach();

			expect({ stdout: lines(stdout), stderr: lines(stderr) }).toEqual({
				stdout: [
					'INFO: console info {"context":"ConsoleTest"}',
					'WARN: console warn {"context":"ConsoleTest"}',
					'ERROR: console error {"context":"ConsoleTest"}',
				],
				stderr: [],
			});
		});

		it("sends only warn and error to stderr and nothing to stdout under electron by default", async () => {
			process.env.PRISMALENS_RUN_MODE = "electron";

			logOneOfEach();

			expect({ stdout: lines(stdout), stderr: lines(stderr) }).toEqual({
				stdout: [],
				stderr: [
					'WARN: console warn {"context":"ConsoleTest"}',
					'ERROR: console error {"context":"ConsoleTest"}',
				],
			});
		});
	});
});
