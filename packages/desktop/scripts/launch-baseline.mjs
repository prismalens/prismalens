// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function processMemory(pid) {
	const script = `
import json, psutil, sys
root = psutil.Process(int(sys.argv[1]))
rows = []
for proc in [root, *root.children(recursive=True)]:
    try:
        info = proc.memory_full_info()
        rows.append(dict(pid=proc.pid, rssBytes=info.rss, privateBytes=info.uss))
    except psutil.NoSuchProcess:
        sys.exit(f"Invalid packaged baseline: process {proc.pid} exited during sampling")
print(json.dumps(rows))
`;
	return JSON.parse(
		execFileSync(
			process.platform === "win32" ? "python" : "python3",
			["-c", script, String(pid)],
			{ encoding: "utf8", timeout: 30_000, stdio: "pipe" },
		),
	);
}

export function launchBaseline({
	pid,
	backend,
	startedAt,
	events,
	boot,
	memory,
	idleMs,
	shutdownMs,
}) {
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
		nestMs: boot.nestMs,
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
		platform: process.platform,
		...timings,
		rssBytes: sum("rssBytes"),
		privateBytes: sum("privateBytes"),
	};
}
