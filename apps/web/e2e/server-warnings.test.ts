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
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEVICE_KEY_ITEM } from "../src/lib/device-key-item";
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

/** A fake API that takes the paired browser's cookie and key, acknowledges a log mark at once and writes it, after a pending warning, later. */
const APP = `
const [log, warn] = process.argv.slice(1);
const server = require("node:http").createServer((q, r) => {
	let body = "";
	q.on("data", (c) => (body += c));
	q.on("end", () => {
		if (q.url !== "/api/settings/about/log-mark" || q.headers.cookie !== "pl_device=owner" || q.headers["${DEVICE_KEY_HEADER.toLowerCase()}"] !== "owner-key") {
			r.writeHead(403).end();
			return;
		}
		r.writeHead(200, { "content-type": "application/json" }).end('{"written":true}');
		const { mark } = JSON.parse(body);
		const markRecord = JSON.stringify({ level: 30, time: 1, msg: "Log mark " + mark });
		setTimeout(() => require("node:fs").appendFileSync(log, warn + markRecord + "\\n"), 600);
	});
});
server.listen(0, () => console.log(server.address().port));
`;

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

it("keeps a warning the app had not yet flushed when the run ended: the teardown waits for the app to acknowledge its log", async () => {
	// The child stands in for the API: it answers the mark at once, but its transport lands
	// the pending warning and the mark 600 ms later, past any quiet-window guess.
	const app = spawn(process.execPath, [
		"-e",
		APP,
		logFile,
		record(40, "Late", "flushed after the mark was asked for"),
	]);
	try {
		const [port] = (await once(app.stdout, "data")) as [Buffer];
		vi.stubEnv(
			"PRISMALENS_E2E_STACKS",
			JSON.stringify([
				{
					index: 0,
					workspaceDir: join(root, "stack-0"),
					apiPort: port.toString().trim(),
				},
			]),
		);
		writeFileSync(
			join(root, "stack-0", "paired-state.json"),
			JSON.stringify({
				cookies: [{ name: "pl_device", value: "owner", domain: "localhost" }],
				origins: [
					{ localStorage: [{ name: DEVICE_KEY_ITEM, value: "owner-key" }] },
				],
			}),
		);
		const reporter = new ServerWarningsReporter({ allowlist });
		reporter.onTestEnd(test("last"), on(0));
		await serverWarningsTeardown();
		app.kill("SIGKILL");

		expect(await reporter.onEnd(passed)).toEqual({ status: "failed" });
		expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
			"after the last test on stack 0\n  pino: [Late] flushed after the mark was asked for",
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

it("tears down a run that selected no tests: a stack nothing paired has no log to acknowledge", async () => {
	await expect(serverWarningsTeardown()).resolves.toBeUndefined();
	expect(await new ServerWarningsReporter({ allowlist }).onEnd(passed)).toBe(
		undefined,
	);
});
