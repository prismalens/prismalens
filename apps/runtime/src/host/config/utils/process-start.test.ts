// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, describe, expect, it } from "vitest";
import {
	linuxStartTicks,
	ownProcessStart,
	type ProcessStart,
	processStart,
	sameProcess,
} from "./process-start.js";

/** A /proc/<pid>/stat line: field 22 is `ticks`, the 18 fields before it are filler. */
const statLine = (name: string, ticks: number): string =>
	`4242 (${name}) S ${"7 ".repeat(18)}${ticks} 11 12 13`;

describe("linuxStartTicks (#1356)", () => {
	it("reads field 22 of a plain name", () => {
		expect(linuxStartTicks(statLine("node", 987_654))).toBe(987_654);
	});

	it("reads field 22 when the name holds spaces and parentheses: `a) (b c`", () => {
		expect(linuxStartTicks(statLine("a) (b c", 123_456))).toBe(123_456);
	});

	it("reads field 22 when the name is `) 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 (`", () => {
		const name = ") 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 (";
		expect(linuxStartTicks(statLine(name, 55))).toBe(55);
	});

	it("is null for an empty string", () => {
		expect(linuxStartTicks("")).toBe(null);
	});

	it("is null when the line stops before field 22", () => {
		expect(linuxStartTicks("4242 (node) S 1 2 3")).toBe(null);
	});

	it("is null when field 22 is not a number", () => {
		expect(
			linuxStartTicks(statLine("node", 1).replace(" 1 11 12", " x 11 12")),
		).toBe(null);
	});
});

describe("sameProcess (#1356)", () => {
	const cases: [string, string | undefined, ProcessStart | null, boolean][] = [
		["equal ticks", "ticks:500", "ticks:500", true],
		["ticks differing by 1", "ticks:500", "ticks:501", false],
		["ms 2000 apart, later", "ms:1000000", "ms:1002000", true],
		["ms 2000 apart, earlier", "ms:1002000", "ms:1000000", true],
		["ms 2001 apart, later", "ms:1000000", "ms:1002001", false],
		["ms 2001 apart, earlier", "ms:1002001", "ms:1000000", false],
		["no recorded token", undefined, "ticks:500", true],
		["an empty recorded token", "", "ticks:500", true],
		["no current token", "ticks:500", null, true],
		["a ticks record against an ms reading", "ticks:500", "ms:500", true],
		["an ms record against a ticks reading", "ms:500", "ticks:501", true],
		["an unparseable recorded value", "ticks:abc", "ticks:500", true],
		["a record with no value", "ticks:", "ticks:500", true],
		["an unknown recorded kind", "jiffies:1", "ticks:500", true],
	];
	it.each(cases)("%s: %s vs %s is %s", (_name, recorded, now, expected) => {
		expect(sameProcess(recorded, now)).toBe(expected);
	});	it.each([
		[123, "ms:1"],
		[true, "ticks:1"],
		[{}, "ms:1"],
	])("a non-string recorded value %j is unknown, so sameProcess is true", (recorded, now) => {
		expect(sameProcess(recorded, now as ProcessStart)).toBe(true);
	});

});

/** A cold Windows runner's first PowerShell can outlast the reader's own 5 s timeout. */
const POWERSHELL_TEST_TIMEOUT_MS = 90_000;

describe("processStart (#1356)", () => {
	// Warm PowerShell, so a null below is the reader's answer, not its 5 s timeout.
	beforeAll(() => {
		const warmed = [1, 2, 3, 4].some(() => processStart(process.pid) !== null);
		expect(warmed).toBe(true);
	}, POWERSHELL_TEST_TIMEOUT_MS);

	it(
		"is null for a pid that has exited",
		() => {
			const dead = spawnSync(process.execPath, ["-e", ""]).pid as number;
			expect(processStart(dead)).toBe(null);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	it("is null on a platform it does not support", () => {
		expect(processStart(process.pid, "aix")).toBe(null);
	});

	it.skipIf(process.platform !== "linux")(
		"equals ticks: plus field 22 read by sed and cut from /proc (skipped off Linux: no /proc; CI: ubuntu-latest)",
		() => {
			const field22 = spawnSync(
				"sh",
				["-c", "sed 's/.*) //' /proc/$PPID/stat | cut -d' ' -f20"],
				{ encoding: "utf8", windowsHide: true },
			).stdout.trim();
			expect(field22).toMatch(/^\d+$/);
			expect(processStart(process.pid)).toBe(`ticks:${field22}`);
		},
	);

	it.skipIf(process.platform !== "linux")(
		"reads the same token twice, and the token is the raw field 22 of /proc/self/stat (skipped off Linux: no /proc; CI: ubuntu-latest)",
		() => {
			const stat = readFileSync("/proc/self/stat", "utf8");
			const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			expect(processStart(process.pid)).toBe(`ticks:${after[19]}`);
			expect(processStart(process.pid)).toBe(processStart(process.pid));
		},
	);

	it.skipIf(process.platform !== "win32")(
		"is the CIM creation time of a child within 2 s, when the child is older than that (skipped off Windows: reads Get-Process; the Linux and macOS readers have their own tests)",
		async () => {
			const child = spawn(
				process.execPath,
				["-e", "process.stdin.resume()"],
				{
					stdio: ["pipe", "ignore", "ignore"],
					windowsHide: true,
				},
			);
			try {
				await sleep(2_500);
				const pid = child.pid as number;
				const cim = spawnSync(
					"powershell.exe",
					[
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate.ToUniversalTime().ToString('o')`,
					],
					{ encoding: "utf8", windowsHide: true },
				);
				expect(cim.status, cim.stderr).toBe(0);
				const expected = Date.parse(cim.stdout.trim());
				expect(expected).toBeGreaterThan(0);
				const token = processStart(pid) as string;
				expect(token).toMatch(/^ms:\d+$/);
				const ms = Number(token.slice(3));
				expect(Math.abs(ms - expected)).toBeLessThanOrEqual(2_000);
				// A reader that answered "now" would be at least the child's 2.5 s age away.
				expect(Date.now() - ms).toBeGreaterThanOrEqual(2_400);
			} finally {
				child.kill();
			}
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);
});

describe("ownProcessStart (#1356)", () => {
	it.each(["win32", "darwin"] as const)(
		"is `ms:` plus performance.timeOrigin rounded, on %s",
		(platform) => {
			expect(ownProcessStart(platform)).toBe(
				`ms:${Math.round(performance.timeOrigin)}`,
			);
		},
	);

	it("is null on a platform it does not support", () => {
		expect(ownProcessStart("aix")).toBe(null);
	});

	it.skipIf(process.platform !== "linux")(
		"is the ticks: token of /proc/self/stat on linux (skipped off Linux: no /proc; CI: ubuntu-latest)",
		() => {
			const stat = readFileSync("/proc/self/stat", "utf8");
			const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			expect(ownProcessStart("linux")).toBe(`ticks:${after[19]}`);
		},
	);

	it(
		"matches what processStart reads for this pid, within the 2 s tolerance sameProcess applies",
		() => {
			const own = ownProcessStart();
			const read = processStart(process.pid);
			expect(own).toMatch(/^(ticks|ms):\d+$/);
			expect(read).toMatch(/^(ticks|ms):\d+$/);
			expect(sameProcess(own as string, read)).toBe(true);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);
});
