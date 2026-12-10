// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The real probe script under sh, as a distro runs it, against a home seeded on disk.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBE_SCRIPT, parseProbe, planWslLaunch } from "./wsl.js";

const LINUX = process.platform === "linux";
const probe = (env: Record<string, string>) =>
	parseProbe(
		spawnSync("sh", ["-s"], {
			input: PROBE_SCRIPT,
			encoding: "utf8",
			env: { PATH: "/usr/bin:/bin", ...env },
		}).stdout,
	);

describe.skipIf(!LINUX)("the WSL probe script, run by sh (a distro is Linux)", () => {
	const root = mkdtempSync(join(tmpdir(), "wsl-probe-"));

	it("reads the default home's stored port and attaches to its held lock", () => {
		const user = join(root, "default-user");
		mkdirSync(join(user, ".prismalens"), { recursive: true });
		writeFileSync(
			join(user, ".prismalens", "instance.json"),
			'{"instanceId":"i-default","port":6491}\n',
		);
		const lock = { pid: process.pid, port: 6491, startedAt: new Date().toISOString() };
		writeFileSync(join(user, ".prismalens", "prismalens.lock"), JSON.stringify(lock));
		const seen = probe({ HOME: user });
		expect([seen.refused, seen.port, seen.instanceId, seen.lock]).toEqual([
			null,
			6491,
			"i-default",
			{ kind: "held", owner: lock },
		]);
		expect(planWslLaunch(seen)).toEqual({
			kind: "attach",
			pid: process.pid,
			target: { protocol: "http", host: "localhost", port: 6491 },
		});
	});

	it("reports a lock for a live pid stamped two days before that process started as stale (#1356)", () => {
		const user = join(root, "reused-pid-user");
		mkdirSync(join(user, ".prismalens"), { recursive: true });
		const lock = {
			pid: process.pid,
			port: 6492,
			startedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
		};
		writeFileSync(join(user, ".prismalens", "prismalens.lock"), JSON.stringify(lock));
		expect(probe({ HOME: user }).lock).toEqual({ kind: "stale", owner: lock });
	});
});
