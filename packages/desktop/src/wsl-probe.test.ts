// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The real probe script under sh, as a distro runs it, against a home seeded on disk.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBE_SCRIPT, parseProbe, planWslLaunch, wslLegacyMessage } from "./wsl.js";

const LINUX = process.platform === "linux";
const probe = (env: Record<string, string>) =>
	parseProbe(
		spawnSync("sh", ["-s"], {
			input: PROBE_SCRIPT,
			encoding: "utf8",
			env: { PATH: "/usr/bin:/bin", ...env },
		}).stdout,
	);

describe.skipIf(!LINUX)(
	"the WSL probe script, run by sh (a distro is Linux)",
	() => {
		const root = mkdtempSync(join(tmpdir(), "wsl-probe-"));

		it("refuses a home containing only the legacy auth secret", () => {
			const user = join(root, "secret-user");
			const home = join(user, ".prismalens");
			mkdirSync(home, { recursive: true });
			writeFileSync(join(home, "PRISMALENS_AUTH_SECRET_FILE"), "secret");
			expect(probe({ HOME: user })).toMatchObject({ refused: wslLegacyMessage(home), port: null, instanceId: null });
		});

		it("reads the default home's stored port and attaches to its held lock", () => {
			const user = join(root, "default-user");
			mkdirSync(join(user, ".prismalens", "run"), { recursive: true });
			writeFileSync(
				join(user, ".prismalens", "home.json"),
				'{"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6491,"createdBy":"x","createdAt":"2026-12-10T00:00:00Z"}\n',
			);
			const lock = {
				pid: process.pid,
				port: 6491,
				startedAt: "2026-12-10T00:00:00Z",
			};
			writeFileSync(
				join(user, ".prismalens", "run", "prismalens.lock"),
				JSON.stringify(lock),
			);
			const seen = probe({ HOME: user });
			expect([seen.refused, seen.port, seen.instanceId, seen.lock]).toEqual([
				null,
				6491,
				"11111111-1111-4111-8111-111111111111",
				{ kind: "held", owner: lock },
			]);
			expect(planWslLaunch(seen)).toEqual({
				kind: "attach",
				pid: process.pid,
				target: { protocol: "http", host: "localhost", port: 6491 },
			});
		});

		/** Field 22 of this process's /proc stat, read here rather than by the product code. */
		const ownTicks = (): number => {
			const stat = readFileSync("/proc/self/stat", "utf8");
			return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
		};
		const lockWith = (name: string, extra: Record<string, string>) => {
			const user = join(root, name);
			mkdirSync(join(user, ".prismalens", "run"), { recursive: true });
			writeFileSync(
				join(user, ".prismalens", "home.json"),
				'{"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6492,"createdBy":"x","createdAt":"2026-12-10T00:00:00Z"}\n',
			);
			const lock = {
				pid: process.pid,
				port: 6492,
				startedAt: "2026-12-10T00:00:00Z",
				...extra,
			};
			writeFileSync(
				join(user, ".prismalens", "run", "prismalens.lock"),
				JSON.stringify(lock),
			);
			// parseProbe reports the owner without its start token.
			const owner = {
				pid: lock.pid,
				port: lock.port,
				startedAt: lock.startedAt,
			};
			return { user, owner };
		};

		it("reports a lock whose recorded ticks are this live process's own as held (#1356)", () => {
			const { user, owner } = lockWith("same-ticks-user", {
				processStart: `ticks:${ownTicks()}`,
			});
			expect(probe({ HOME: user }).lock).toEqual({ kind: "held", owner });
		});

		it("reports a lock for a live pid whose recorded ticks differ by 1 as stale: the pid was reused (#1356)", () => {
			const { user, owner } = lockWith("reused-pid-user", {
				processStart: `ticks:${ownTicks() + 1}`,
			});
			expect(probe({ HOME: user }).lock).toEqual({ kind: "stale", owner });
		});

		it("reports a lock of a live pid with no recorded processStart as held (#1356)", () => {
			const { user, owner } = lockWith("old-lock-user", {});
			expect(probe({ HOME: user }).lock).toEqual({ kind: "held", owner });
		});
	},
);
