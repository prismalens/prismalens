// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function processMemory(pid, platform = process.platform) {
	const script = `
import json, psutil, sys
if sys.argv[2] == "darwin":
    import ctypes, errno
    # Darwin sys/resource.h, rusage_info_v2. Same-user libproc reads need no Mach task port.
    class Usage(ctypes.Structure):
        _fields_ = [
            ("ri_uuid", ctypes.c_uint8 * 16),
            ("times_wakeups_pageins_wired", ctypes.c_uint64 * 6),
            ("ri_resident_size", ctypes.c_uint64),
            ("ri_phys_footprint", ctypes.c_uint64),
            ("ri_proc_start_abstime", ctypes.c_uint64),
            ("ri_proc_exit_abstime", ctypes.c_uint64),
            ("children_and_diskio", ctypes.c_uint64 * 8),
        ]
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    def sample(proc):
        usage = Usage()
        if libproc.proc_pid_rusage(proc.pid, 2, ctypes.byref(usage)) != 0:
            code = ctypes.get_errno()
            if code == errno.ESRCH:
                raise psutil.NoSuchProcess(proc.pid)
            raise OSError(code, f"proc_pid_rusage failed for {proc.pid}")
        if usage.ri_proc_exit_abstime:
            raise psutil.NoSuchProcess(proc.pid)
        return usage.ri_resident_size, usage.ri_phys_footprint
else:
    def sample(proc):
        info = proc.memory_full_info()
        return info.rss, info.uss

root = psutil.Process(int(sys.argv[1]))
rows = []
for proc in [root, *root.children(recursive=True)]:
    try:
        rss, private = sample(proc)
        rows.append(dict(pid=proc.pid, rssBytes=rss, privateBytes=private))
    except psutil.NoSuchProcess:
        sys.exit(f"Invalid packaged baseline: process {proc.pid} exited during sampling")
print(json.dumps(rows))
`;
	return JSON.parse(
		execFileSync(
			process.platform === "win32" ? "python" : "python3",
			["-c", script, String(pid), platform],
			{ encoding: "utf8", timeout: 30_000, stdio: "pipe" },
		),
	);
}

export function launchBaseline(
	{ pid, backend, startedAt, events, boot, memory, idleMs, shutdownMs },
	platform = process.platform,
) {
	const check = (ok, field) =>
		assert.ok(ok, `Invalid packaged baseline: ${field}`);
	check(boot?.pid === backend && backend !== pid, "backend");
	const first = (kind) =>
		events.find(
			(event) =>
				event.pid === pid &&
				event.kind === kind &&
				(kind !== "tick" || event.status === 200),
		)?.at - startedAt;
	const timings = {
		healthyMs: first("healthy"),
		firstDbMs: first("tick"),
		migrationMs: boot.migrationMs,
		servicesMs: boot.servicesMs,
		workerReadyMs: boot.workerReadyAt - startedAt,
		idleMs,
		shutdownMs,
	};
	for (const [name, value] of Object.entries(timings))
		check(Number.isFinite(value) && value >= 0, name);
	check(idleMs >= 60_000 && timings.firstDbMs >= timings.healthyMs, "order");
	const sampled = new Set(memory.map((row) => row.pid));
	check(
		sampled.size === memory.length && sampled.has(pid) && sampled.has(backend),
		"process tree",
	);
	const sum = (field) =>
		memory.reduce((total, row) => {
			check(Number.isSafeInteger(row[field]) && row[field] >= 0, field);
			return total + row[field];
		}, 0);
	return {
		platform,
		privateMetric: platform === "darwin" ? "phys_footprint" : "uss",
		...timings,
		rssBytes: sum("rssBytes"),
		privateBytes: sum("privateBytes"),
	};
}
