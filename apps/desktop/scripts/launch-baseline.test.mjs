// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The baseline of an installed launch (#1487): timings from the launch, and the memory of the app
// and every process under it. A missing or mismatched sample is refused, not reported.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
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
		servicesMs: 450,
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

const withFakes = (files, run) => {
	const dir = mkdtempSync(join(tmpdir(), "baseline-"));
	try {
		for (const [name, source] of Object.entries(files))
			writeFileSync(join(dir, name), source);
		vi.stubEnv("PYTHONPATH", dir);
		return run();
	} finally {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	}
};

// children() lists the app, the backend and 4300; memory_full_info is denied for every pid, as
// macOS denies task_for_pid to an unentitled process.
const deniedPsutil = `class NoSuchProcess(Exception):
    pass
class AccessDenied(Exception):
    pass
class Process:
    def __init__(self, pid):
        self.pid = pid
    def children(self, recursive):
        return [Process(${BACKEND}), Process(4300)] if recursive else []
    def memory_full_info(self):
        raise AccessDenied(self.pid)
`;

// Real ctypes with only CDLL replaced. proc_pid_rusage writes a 160-byte rusage_info_v2 at its real
// offsets (ri_resident_size 64, ri_phys_footprint 72, ri_proc_exit_abstime 88), with nonzero decoys
// at 56 and 80, and fails with ESRCH for `gone`. A pid in `zombie` succeeds with an exit time set.
const libproc = ({ gone, zombie } = {}) => `import ctypes, errno, struct
_real = ctypes.CDLL
class _Libproc:
    def proc_pid_rusage(self, pid, flavor, buf):
        usage = getattr(buf, "_obj", buf)
        assert flavor == 2, flavor
        assert ctypes.sizeof(usage) == 160, ctypes.sizeof(usage)
        if pid == ${gone ?? -1}:
            ctypes.set_errno(errno.ESRCH)
            return -1
        for offset, value in [(56, 9), (64, pid * 1000 + 1), (72, pid * 1000 + 2), (80, 5),
                              (88, 8 if pid == ${zombie ?? -1} else 0)]:
            struct.pack_into("<Q", usage, offset, value)
        return 0
def _cdll(path, *args, **kwargs):
    if path != "/usr/lib/libproc.dylib":
        return _real(path, *args, **kwargs)
    assert kwargs.get("use_errno") is True, kwargs
    return _Libproc()
ctypes.CDLL = _cdll
`;

describe("processMemory", () => {
	// Python's first start on a fresh Mac took over 5 s; the tests time only what comes after it.
	beforeAll(() => {
		withFakes({}, () =>
			execFileSync(
				process.platform === "win32" ? "python" : "python3",
				["-c", "import ctypes, json"],
				{ timeout: 50_000 },
			),
		);
	}, 60_000);

	it("rejects a missing descendant even after sampling the shell and backend", () => {
		withFakes(
			{
				"psutil.py": `from types import SimpleNamespace
${deniedPsutil.replace(
	"raise AccessDenied(self.pid)",
	`if self.pid == 4300:
            raise NoSuchProcess(self.pid)
        return SimpleNamespace(rss=100, uss=50)`,
)}`,
			},
			() =>
				expect(() => processMemory(APP, "linux")).toThrow(
					/Invalid packaged baseline: process 4300 exited during sampling\s*$/,
				),
		);
	});

	it("reads each process's resident size and physical footprint from libproc on darwin when psutil is denied", () => {
		withFakes(
			{ "psutil.py": deniedPsutil, "sitecustomize.py": libproc() },
			() =>
				expect(processMemory(APP, "darwin")).toStrictEqual([
					{ pid: APP, rssBytes: 4_100_001, privateBytes: 4_100_002 },
					{ pid: BACKEND, rssBytes: 4_200_001, privateBytes: 4_200_002 },
					{ pid: 4300, rssBytes: 4_300_001, privateBytes: 4_300_002 },
				]),
		);
	});

	it("rejects a darwin process that libproc reports gone with ESRCH as exited during sampling", () => {
		withFakes(
			{
				"psutil.py": deniedPsutil,
				"sitecustomize.py": libproc({ gone: 4300 }),
			},
			() =>
				expect(() => processMemory(APP, "darwin")).toThrow(
					/Invalid packaged baseline: process 4300 exited during sampling\s*$/,
				),
		);
	});

	it("rejects a darwin zombie that libproc reports with a nonzero ri_proc_exit_abstime as exited during sampling", () => {
		withFakes(
			{
				"psutil.py": deniedPsutil,
				"sitecustomize.py": libproc({ zombie: 4300 }),
			},
			() =>
				expect(() => processMemory(APP, "darwin")).toThrow(
					/Invalid packaged baseline: process 4300 exited during sampling\s*$/,
				),
		);
	});
});

describe("launchBaseline", () => {
	it("times this pid's first healthy and first 200 tick from the launch, and sums every process's memory", () => {
		expect(launchBaseline(input(), "linux")).toStrictEqual({
			platform: "linux",
			privateMetric: "uss",
			healthyMs: 1200,
			firstDbMs: 1500,
			migrationMs: 70,
			servicesMs: 450,
			workerReadyMs: 900,
			idleMs: 60_000,
			rssBytes: 1234,
			privateBytes: 728,
			shutdownMs: 850,
		});
	});

	it.each([
		["darwin", "phys_footprint"],
		["win32", "uss"],
		["linux", "uss"],
	])("labels %s private memory %s", (platform, privateMetric) => {
		expect(launchBaseline(input(), platform)).toMatchObject({
			platform,
			privateMetric,
			rssBytes: 1234,
			privateBytes: 728,
		});
	});

	it("defaults the platform to the host's", () => {
		expect(launchBaseline(input())).toMatchObject({
			platform: process.platform,
			privateMetric: process.platform === "darwin" ? "phys_footprint" : "uss",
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
