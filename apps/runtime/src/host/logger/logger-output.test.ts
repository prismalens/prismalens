// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig, resetConfig } from "../config/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "./index.js";

// pino-roll writes from a worker thread whose cold start grows with runner load.
const FILE_WAIT_MS = 20_000;

const INFO = 30;

describe("Logger output", { timeout: FILE_WAIT_MS + 10_000 }, () => {
	let testDir: string;
	let stdout: string;
	let stderr: string;
	const originalEnv = { ...process.env };

	beforeEach(() => {
		testDir = join(
			tmpdir(),
			`prismalens-logger-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		mkdirSync(testDir, { recursive: true });
		process.env.PRISMALENS_HOME = testDir;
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

	it("goes on without its log file when it can't be written, and says so once", async () => {
		mkdirSync(logFile(), { recursive: true });
		process.env.PRISMALENS_LOG_CONSOLE = "verbose";
		const said = () => stderr.split("\n").filter((line) => line.startsWith("WARN: PrismaLens can't write its log to "));
		const logger = new Logger("LostFile");
		logger.info("first");
		await vi.waitFor(() => expect(said()).toHaveLength(1), { timeout: FILE_WAIT_MS });
		logger.info("second");
		logger.info("third");
		// The transport reports a record it can't take on the next turn of the event loop.
		await new Promise((done) => setTimeout(done, 50));

		expect(said()).toHaveLength(1);
		expect(said()[0]).toContain(join(testDir, "logs"));
		expect(stdout.split("\n").filter(Boolean)).toEqual([
			'INFO: first {"context":"LostFile"}',
			'INFO: second {"context":"LostFile"}',
			'INFO: third {"context":"LostFile"}',
		]);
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
