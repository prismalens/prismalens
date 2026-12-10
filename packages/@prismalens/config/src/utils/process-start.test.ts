// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	PID_REUSE_SLACK_MS,
	processStartMs,
	startedAfterLock,
} from "./process-start.js";

const STAMP = "2026-12-01T00:00:00.000Z";
const stamped = Date.parse(STAMP);

describe("startedAfterLock (#1356)", () => {
	it("is false at exactly the slack after the stamp", () => {
		expect(startedAfterLock(stamped + PID_REUSE_SLACK_MS, STAMP)).toBe(false);
	});
	it("is true 1 ms past the slack", () => {
		expect(startedAfterLock(stamped + PID_REUSE_SLACK_MS + 1, STAMP)).toBe(true);
	});
	it("is false for a process that started before the stamp", () => {
		expect(startedAfterLock(stamped - 60_000, STAMP)).toBe(false);
	});
	it("is false when the start is unknown", () => {
		expect(startedAfterLock(null, STAMP)).toBe(false);
	});
	it("is false when the stamp does not parse, however late the start", () => {
		expect(startedAfterLock(stamped + 3_600_000, "then")).toBe(false);
	});
});

describe("processStartMs (#1356)", () => {
	it("puts this process's start within 10 minutes before now", () => {
		const start = processStartMs(process.pid);
		expect(start).not.toBeNull();
		expect(start as number).toBeLessThanOrEqual(Date.now() + 2_000);
		expect(start as number).toBeGreaterThan(Date.now() - 10 * 60_000);
	});

	it("is null for a pid that has exited", () => {
		const dead = spawnSync(process.execPath, ["-e", ""]).pid as number;
		expect(processStartMs(dead)).toBe(null);
	});

	it("is null on a platform it does not support", () => {
		expect(processStartMs(process.pid, "aix")).toBe(null);
	});
});
