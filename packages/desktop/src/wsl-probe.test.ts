// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The real probe script under sh, as a distro runs it, against homes seeded on disk and against
// scripts/install/home-roots.json (the WSL probe is one of homePaths()'s copies).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeRootCases } from "../../../scripts/install/home-roots.mjs";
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

	for (const c of homeRootCases(root, "linux"))
		it(`against home-roots.json: ${c.name}`, () => {
			const seen = probe(c.env);
			expect(seen.refused).toBe(c.message ?? null);
			if (c.message)
				expect(planWslLaunch(seen)).toEqual({
					kind: "none",
					reason: "refused",
					message: c.message,
				});
		});

	it("reads the default home's stored port and attaches to its held lock", () => {
		const user = join(root, "default-user");
		mkdirSync(join(user, ".prismalens"), { recursive: true });
		writeFileSync(
			join(user, ".prismalens", "instance.json"),
			'{"instanceId":"i-default","port":6491}\n',
		);
		const lock = { pid: process.pid, port: 6491, startedAt: "2026-12-10T00:00:00Z" };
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

	it("reads PRISMALENS_HOME, not ~/.prismalens, when it is set", () => {
		const user = join(root, "override-user");
		const home = join(root, "override-home");
		mkdirSync(join(user, ".prismalens"), { recursive: true });
		mkdirSync(home, { recursive: true });
		writeFileSync(join(user, ".prismalens", "instance.json"), '{"instanceId":"wrong","port":6473}\n');
		writeFileSync(join(home, "instance.json"), '{"instanceId":"right","port":6502}\n');
		const seen = probe({ HOME: user, PRISMALENS_HOME: home });
		expect([seen.instanceId, seen.port, seen.lock]).toEqual(["right", 6502, { kind: "free" }]);
	});
});
