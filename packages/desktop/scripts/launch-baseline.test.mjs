// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The baseline of an installed launch (#1487): timings from the launch, and the memory of the app
// and every process under it. A missing or mismatched sample is refused, not reported.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { launchBaseline, processMemory } from "./launch-baseline.mjs";

const startedAt = 1_800_000_000_000;
const APP = 4100;
const BACKEND = 4200;
const OTHER = 999;

const event = (pid, kind, ms, status) => ({
	pid,
	kind,
	at: startedAt + ms,
	...(status === undefined ? {} : { status }),
});

const input = () => ({
	pid: APP,
	backend: BACKEND,
	startedAt,
	events: [
		event(OTHER, "healthy", 10),
		event(OTHER, "tick", 20, 200),
		event(APP, "tick", 300, null),
		event(APP, "tick", 400, 503),
		event(APP, "healthy", 1200),
		event(OTHER, "tick", 1300, 200),
		event(APP, "tick", 1500, 200),
		event(APP, "healthy", 2500),
		event(APP, "tick", 2600, 200),
	],
	boot: {
		pid: BACKEND,
		migrationMs: 70,
		nestMs: 450,
		workerReadyAt: startedAt + 900,
	},
	memory: [
		{ pid: APP, rssBytes: 1000, privateBytes: 600 },
		{ pid: BACKEND, rssBytes: 200, privateBytes: 120 },
		{ pid: 4300, rssBytes: 30, privateBytes: 7 },
		{ pid: 4301, rssBytes: 4, privateBytes: 1 },
	],
	idleMs: 60_000,
	shutdownMs: 850,
});

it("rejects a missing descendant even after sampling the shell and backend", () => {
	const dir = mkdtempSync(join(tmpdir(), "baseline-"));
	try {
		writeFileSync(
			join(dir, "psutil.py"),
			`from types import SimpleNamespace
class NoSuchProcess(Exception):
    pass
class Process:
    def __init__(self, pid):
        self.pid = pid
    def children(self, recursive):
        return [Process(${BACKEND}), Process(4300)] if recursive else []
    def memory_full_info(self):
        if self.pid == 4300:
            raise NoSuchProcess(self.pid)
        return SimpleNamespace(rss=100, uss=50)
`,
		);
		vi.stubEnv("PYTHONPATH", dir);
		expect(() => processMemory(APP)).toThrow(
			/Invalid packaged baseline: process 4300 exited during sampling\s*$/,
		);
	} finally {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("launchBaseline", () => {
	it("times this pid's first healthy and first 200 tick from the launch, and sums every process's memory", () => {
		expect(launchBaseline(input())).toStrictEqual({
			platform: process.platform,
			healthyMs: 1200,
			firstDbMs: 1500,
			migrationMs: 70,
			nestMs: 450,
			workerReadyMs: 900,
			idleMs: 60_000,
			rssBytes: 1234,
			privateBytes: 728,
			shutdownMs: 850,
		});
	});

	const without = (pid) => (i) => {
		i.memory = i.memory.filter((m) => m.pid !== pid);
	};
	const privateBytes = (value) => (i) => {
		i.memory[2].privateBytes = value;
	};

	it.each([
		["the backend has no memory sample", "process tree", without(BACKEND)],
		["the app has no memory sample", "process tree", without(APP)],
		[
			"the boot record is another backend's",
			"backend",
			(i) => {
				i.boot.pid = OTHER;
			},
		],
		[
			"the boot record is absent",
			"backend",
			(i) => {
				i.boot = undefined;
			},
		],
		[
			"this pid never reported healthy",
			"healthyMs",
			(i) => {
				i.events = i.events.filter(
					(e) => !(e.pid === APP && e.kind === "healthy"),
				);
			},
		],
		[
			"this pid has no 200 tick",
			"firstDbMs",
			(i) => {
				i.events = i.events.filter((e) => !(e.pid === APP && e.status === 200));
			},
		],
		["a privateBytes is missing", "privateBytes", privateBytes(undefined)],
		[
			"a privateBytes is not a number",
			"privateBytes",
			privateBytes(Number.NaN),
		],
		["a privateBytes is negative", "privateBytes", privateBytes(-1)],
		[
			"the idle window is under 60 seconds",
			"order",
			(i) => {
				i.idleMs = 59_999;
			},
		],
	])("refuses a launch where %s", (_name, field, spoil) => {
		const spoiled = input();
		spoil(spoiled);
		expect(() => launchBaseline(spoiled)).toThrow(
			expect.objectContaining({
				message: `Invalid packaged baseline: ${field}`,
			}),
		);
	});
});
