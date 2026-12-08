// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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

let root: string;
let logFile: string;
let allowlist: string;

const test = (title: string) =>
	({
		location: { file: "e2e/journeys/x.spec.ts", line: 7, column: 1 },
		titlePath: () => ["", "chromium", title],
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
