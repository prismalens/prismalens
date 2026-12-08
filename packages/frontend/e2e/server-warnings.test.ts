// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	FullResult,
	TestCase,
	TestResult,
} from "@playwright/test/reporter";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ServerWarningsReporter from "./server-warnings";
import serverWarningsTeardown from "./server-warnings.teardown";

let root: string;
let logFile: string;
let allowlist: string;

const test = (title: string, stack?: number) =>
	({
		location: { file: "e2e/journeys/x.spec.ts", line: 7, column: 1 },
		titlePath: () => ["", "chromium", title],
		annotations:
			stack === undefined
				? []
				: [{ type: "stack", description: String(stack) }],
	}) as unknown as TestCase;
const on = (parallelIndex: number) => ({ parallelIndex }) as TestResult;
const passed = { status: "passed" } as FullResult;
const record = (level: number, context: string, msg: string) =>
	`${JSON.stringify({ level, time: 1, context, msg })}\n`;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-server-warnings-"));
	mkdirSync(join(root, "stack-0", "logs"), { recursive: true });
	logFile = join(root, "stack-0", "logs", "prismalens.1.log");
	writeFileSync(logFile, record(30, "Boot", "API running on 3001"));
	allowlist = join(root, "e2e.json");
	writeFileSync(
		allowlist,
		JSON.stringify({
			allow: [{ match: "^pino: \\[Known\\] ", why: "fixture", ref: "#1372" }],
		}),
	);
	vi.stubEnv(
		"PRISMALENS_E2E_STACKS",
		JSON.stringify([{ index: 0, workspaceDir: join(root, "stack-0") }]),
	);
	vi.stubEnv("GITHUB_STEP_SUMMARY", "");
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("fails a passing run when the API logs a WARN no entry names, naming the test it logged during", async () => {
	const reporter = new ServerWarningsReporter({ allowlist });
	reporter.onTestEnd(test("before"), on(0));
	appendFileSync(logFile, record(40, "Fixture", "a new warning"));
	reporter.onTestEnd(test("sends a prompt"), on(0));

	expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
	expect(vi.mocked(console.error).mock.calls[0]?.[0]).toContain(
		"e2e/journeys/x.spec.ts:7 chromium > sends a prompt\n  pino: [Fixture] a new warning",
	);
});

it("passes when every WARN and ERROR it logged is on the allowlist, and info lines never count", async () => {
	const reporter = new ServerWarningsReporter({ allowlist });
	appendFileSync(logFile, record(50, "Known", "expected error"));
	appendFileSync(logFile, record(30, "Fixture", "only info"));
	reporter.onTestEnd(test("sends a prompt"), on(0));

	expect(await reporter.onEnd(passed)).toBeUndefined();
});

it("reads a half-written line on the next test, not twice and not never", async () => {
	const reporter = new ServerWarningsReporter({ allowlist });
	const line = record(40, "Fixture", "split write");
	appendFileSync(logFile, line.slice(0, 20));
	reporter.onTestEnd(test("first"), on(0));
	expect(await reporter.onEnd(passed)).toBeUndefined();

	appendFileSync(logFile, line.slice(20));
	reporter.onTestEnd(test("second"), on(0));
	reporter.onTestEnd(test("third"), on(0));

	expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
	const out = String(vi.mocked(console.error).mock.calls[0]?.[0]);
	expect(out).toContain("chromium > second\n  pino: [Fixture] split write");
	expect(out).not.toContain("chromium > third");
});

it("leaves a failed run's status alone", async () => {
	const reporter = new ServerWarningsReporter({ allowlist });
	appendFileSync(logFile, record(40, "Fixture", "a new warning"));
	reporter.onTestEnd(test("sends a prompt"), on(0));

	expect(
		await reporter.onEnd({ status: "failed" } as FullResult),
	).toBeUndefined();
});

it("reads a pairing test's warnings from the stack it pairs, not the worker's", async () => {
	mkdirSync(join(root, "stack-1", "logs"), { recursive: true });
	vi.stubEnv(
		"PRISMALENS_E2E_STACKS",
		JSON.stringify([
			{ index: 0, workspaceDir: join(root, "stack-0") },
			{ index: 1, workspaceDir: join(root, "stack-1") },
		]),
	);
	const reporter = new ServerWarningsReporter({ allowlist });
	appendFileSync(
		join(root, "stack-1", "logs", "prismalens.1.log"),
		record(40, "Pair", "pairing warned"),
	);
	reporter.onTestEnd(
		test("pair this browser as the host of stack 1", 1),
		on(0),
	);

	expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
	expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
		"chromium > pair this browser as the host of stack 1\n  pino: [Pair] pairing warned",
	);
});

it("fails on a warning written after the last test ended, naming the stack", async () => {
	const reporter = new ServerWarningsReporter({ allowlist });
	reporter.onTestEnd(test("last"), on(0));
	appendFileSync(logFile, record(40, "Late", "written after the test"));

	expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
	expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
		"after the last test on stack 0\n  pino: [Late] written after the test",
	);
});

it("keeps a warning the app was still writing when the run ended: the teardown waits for it before the servers are killed", async () => {
	// The child stands in for the API: its log transport lands the record 100 ms after the last test.
	const app = spawn(process.execPath, [
		"-e",
		`console.log("up");setTimeout(()=>require("node:fs").appendFileSync(process.argv[1],process.argv[2]),100);setInterval(()=>{},1e3)`,
		logFile,
		record(40, "Late", "written during shutdown"),
	]);
	try {
		await once(app.stdout, "data");
		const reporter = new ServerWarningsReporter({ allowlist });
		reporter.onTestEnd(test("last"), on(0));
		await serverWarningsTeardown();
		app.kill("SIGKILL");

		expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
		expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
			"after the last test on stack 0\n  pino: [Late] written during shutdown",
		);
	} finally {
		app.kill("SIGKILL");
	}
});

it("reads the installed app's workspace when the suite runs against pl up", async () => {
	const prefix = join(root, "pl-up");
	mkdirSync(join(prefix, "workspace", "logs"), { recursive: true });
	vi.stubEnv("PL_UP_E2E", "1");
	vi.stubEnv("PL_UP_PREFIX", prefix);
	const reporter = new ServerWarningsReporter({ allowlist });
	appendFileSync(
		join(prefix, "workspace", "logs", "prismalens.1.log"),
		record(50, "Shipped", "the installed app erred"),
	);
	reporter.onTestEnd(test("first run"), on(0));

	expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
	expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
		"chromium > first run\n  pino: [Shipped] the installed app erred",
	);
});
