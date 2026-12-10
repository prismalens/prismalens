// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseProbe, planWslLaunch, PROBE_SCRIPT } from "./wsl.js";

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-wsl-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function runProbe(env: Record<string, string | undefined>) {
	const clean: Record<string, string> = {};
	for (const [k, v] of Object.entries(env)) {
		if (v !== undefined) clean[k] = v;
	}
	return spawnSync("sh", ["-s"], {
		input: PROBE_SCRIPT,
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...clean },
		encoding: "utf8",
		timeout: 10_000,
		windowsHide: true,
	});
}

describe("HOME0: WSL probe parseProbe and planWslLaunch refusals (§3)", () => {
	it("parses retired={value} into refused and planWslLaunch returns { kind: 'none', reason: 'refused', message }", () => {
		const probe = parseProbe("retired=/home/u/old-ws\n");
		const expected =
			"PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to /home/u/old-ws; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default";
		expect(probe).toMatchObject({ refused: expected });
		expect(planWslLaunch(probe)).toEqual({
			kind: "none",
			reason: "refused",
			message: expected,
		});
	});

	it("parses relative={value} into refused and planWslLaunch refuses to attach", () => {
		const probe = parseProbe("relative=rel/ws\n");
		const expected = 'PRISMALENS_HOME must be an absolute path, got "rel/ws"';
		expect(probe).toMatchObject({ refused: expected });
		expect(planWslLaunch(probe)).toEqual({
			kind: "none",
			reason: "refused",
			message: expected,
		});
	});

	it("parses overlap={home}|{install} into refused and planWslLaunch refuses to attach", () => {
		const probe = parseProbe(
			"overlap=/home/u/.local/share/prismalens|/home/u/.local/share/prismalens\n",
		);
		const expected =
			"The home (/home/u/.local/share/prismalens) and the install folder (/home/u/.local/share/prismalens) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.";
		expect(probe).toMatchObject({ refused: expected });
		expect(planWslLaunch(probe)).toEqual({
			kind: "none",
			reason: "refused",
			message: expected,
		});
	});
});

describe("HOME0: WSL PROBE_SCRIPT under sh on Linux (§3, §8)", () => {
	it.skipIf(process.platform !== "linux")(
		"prints retired={value} and stops reading when PRISMALENS_WORKSPACE_DIR is set (skipped off Linux: WSL probe runs inside Linux; CI: ci.yml test ubuntu-latest)",
		() => {
			const base = mkdtempSync(join(scratch, "wsl-r1-"));
			const user = join(base, "user");
			const ws = join(base, "old-ws");
			mkdirSync(join(user, ".prismalens"), { recursive: true });
			writeFileSync(
				join(user, ".prismalens", "instance.json"),
				JSON.stringify({ instanceId: "i1", port: 6480 }),
			);

			const r = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_WORKSPACE_DIR: ws,
			});
			expect(r.status).toBe(0);
			expect(r.stdout).toBe(`retired=${ws}\n`);
			const probe = parseProbe(r.stdout);
			expect(probe.port).toBeNull();
			expect(planWslLaunch(probe)).toEqual({
				kind: "none",
				reason: "refused",
				message: `PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${ws}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
			});
		},
	);

	it.skipIf(process.platform !== "linux")(
		"prints relative={value} and stops reading when PRISMALENS_HOME is relative (skipped off Linux: WSL probe runs inside Linux; CI: ci.yml test ubuntu-latest)",
		() => {
			const base = mkdtempSync(join(scratch, "wsl-r2-"));
			const user = join(base, "user");
			mkdirSync(join(user, ".prismalens"), { recursive: true });
			writeFileSync(
				join(user, ".prismalens", "instance.json"),
				JSON.stringify({ instanceId: "i1", port: 6480 }),
			);

			const r = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_HOME: "rel/home",
			});
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("relative=rel/home\n");
			const probe = parseProbe(r.stdout);
			expect(planWslLaunch(probe)).toEqual({
				kind: "none",
				reason: "refused",
				message: 'PRISMALENS_HOME must be an absolute path, got "rel/home"',
			});
		},
	);

	it.skipIf(process.platform !== "linux")(
		"prints overlap={home}|{install} and stops reading for equal, H-in-I, and I-in-H (skipped off Linux: WSL probe runs inside Linux; CI: ci.yml test ubuntu-latest)",
		() => {
			const base = mkdtempSync(join(scratch, "wsl-r3-"));
			const user = join(base, "user");
			const install = join(base, "data", "prismalens");
			mkdirSync(install, { recursive: true });

			const eq = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_HOME: install,
			});
			expect(eq.status).toBe(0);
			expect(eq.stdout).toBe(`overlap=${install}|${install}\n`);
			expect(planWslLaunch(parseProbe(eq.stdout))).toEqual({
				kind: "none",
				reason: "refused",
				message: `The home (${install}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
			});

			const hInI = join(install, "sub");
			const rIn = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_HOME: hInI,
			});
			expect(rIn.status).toBe(0);
			expect(rIn.stdout).toBe(`overlap=${hInI}|${install}\n`);

			const parentH = join(base, "data");
			const rOut = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_HOME: parentH,
			});
			expect(rOut.status).toBe(0);
			expect(rOut.stdout).toBe(`overlap=${parentH}|${install}\n`);
		},
	);

	it.skipIf(process.platform !== "linux")(
		"reads PRISMALENS_HOME instead of ~/.prismalens and attaches to its held lock (skipped off Linux: WSL probe runs inside Linux; CI: ci.yml test ubuntu-latest)",
		() => {
			const base = mkdtempSync(join(scratch, "wsl-home-"));
			const user = join(base, "user");
			const home = join(base, "custom-home");
			mkdirSync(home, { recursive: true });
			writeFileSync(
				join(home, "instance.json"),
				JSON.stringify({ instanceId: "custom-id", port: 6490 }),
			);
			writeFileSync(
				join(home, "prismalens.lock"),
				JSON.stringify({
					pid: process.pid,
					port: 6490,
					startedAt: new Date().toISOString(),
				}),
			);

			const r = runProbe({
				HOME: user,
				XDG_DATA_HOME: join(base, "data"),
				PRISMALENS_HOME: home,
			});
			expect(r.status).toBe(0);
			const probe = parseProbe(r.stdout);
			expect(probe.port).toBe(6490);
			expect(probe.instanceId).toBe("custom-id");
			expect(planWslLaunch(probe)).toEqual({
				kind: "attach",
				pid: process.pid,
				target: { protocol: "http", host: "localhost", port: 6490 },
			});
		},
	);
});
