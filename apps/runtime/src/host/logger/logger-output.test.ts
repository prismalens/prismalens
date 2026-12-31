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
			expect(await Logger.flush()).toBe(true);

			expect(readRecords()).toEqual(
				messages.map((message) => ["FlushTest", message, INFO]),
			);
		});
	});

	describe("A log file that can't be written", () => {
		it("is said once, and the app goes on logging to the console", async () => {
			mkdirSync(logFile(), { recursive: true });
			process.env.PRISMALENS_LOG_CONSOLE = "verbose";
			resetConfig();
			const logger = new Logger("LostFile");
			const said = () => stderr.split("\n").filter((l) => l.includes("EISDIR"));

			logger.info("before");
			await Logger.flush();
			await vi.waitFor(() => expect(said()).toHaveLength(1), FILE_WAIT_MS);
			logger.info("after");
			Logger.mark("after");
			expect(await Logger.flush()).toBe(false);

			expect(said()).toEqual([
				expect.stringMatching(
					/^Could not write the log file, so nothing more is saved there until PrismaLens restarts: EISDIR/,
				),
			]);
			expect(stdout).toContain("before");
			expect(stdout).toContain("after");
		});

		it("is said once to an app too busy to hear of it before its next record", async () => {
			mkdirSync(logFile(), { recursive: true });
			process.env.PRISMALENS_LOG_CONSOLE = "quiet";
			resetConfig();
			const logger = new Logger("BusyApp");
			const said = () => stderr.split("\n").filter((l) => l.includes("EISDIR"));
			const idle = new Int32Array(new SharedArrayBuffer(4));

			const until = Date.now() + FILE_WAIT_MS;
			while (said().length === 0 && Date.now() < until) {
				logger.info("busy");
				// Holds the thread, so the file's failure lands between a record and the word of it.
				Atomics.wait(idle, 0, 0, 5);
				await new Promise((r) => setTimeout(r, 0));
			}
			logger.info("after");

			expect(await Logger.flush()).toBe(false);
			expect(said()).toHaveLength(1);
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
