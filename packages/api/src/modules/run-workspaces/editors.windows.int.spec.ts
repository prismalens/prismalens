// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { launch } from "./editors.js";

vi.setConfig({ testTimeout: 10_000 }); // slowest test 3.3 s on a cold Windows start; 3x, rounded up to the second (#1154)

const NOT_WINDOWS = process.platform !== "win32";
const CAUSE = "(Windows only: cross-spawn 8 rejects ^ and % in paths there)";
const WRITE_MARKER = "require('fs').writeFileSync(process.argv[1],'ok')";
const scratch = mkdtempSync(join(tmpdir(), "editors-windows-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A folder under the scratch dir holding a copy of node as `code.exe` and the marker file's path. */
function exeIn(folder: string): { exe: string; marker: string } {
	const dir = join(scratch, folder);
	mkdirSync(dir, { recursive: true });
	const exe = join(dir, "code.exe");
	copyFileSync(process.execPath, exe);
	return { exe, marker: join(dir, "marker.txt") };
}

/** A `code.cmd` that writes `ok`, no newline, beside itself. */
function cmdIn(folder: string): { cmd: string; marker: string } {
	const dir = join(scratch, folder);
	mkdirSync(dir, { recursive: true });
	const cmd = join(dir, "code.cmd");
	writeFileSync(cmd, '@echo off\r\n<nul set /p =ok>"%~dp0marker.txt"\r\n');
	return { cmd, marker: join(dir, "marker.txt") };
}

const markerText = (marker: string) => vi.waitFor(() => {
	expect(readFileSync(marker, "utf8")).toBe("ok");
}, { timeout: 4_000, interval: 50 });

describe("launch starting real programs on Windows", () => {
	it.skipIf(NOT_WINDOWS).each([["^", "tools^dev"], ["%", "tools%dev"]])(
		`starts a plain .exe in a folder named with %s and the program runs ${CAUSE}`,
		async (_char, folder) => {
			const { exe, marker } = exeIn(folder);
			expect(await launch(exe, ["-e", WRITE_MARKER, marker])).toBe(true);
			await markerText(marker);
		},
	);

	it.skipIf(NOT_WINDOWS)(
		`starts the same .exe in a folder without ^ or % and the program runs (control) ${CAUSE}`,
		async () => {
			const { exe, marker } = exeIn("tools-dev");
			expect(await launch(exe, ["-e", WRITE_MARKER, marker])).toBe(true);
			await markerText(marker);
		},
	);

	it.skipIf(NOT_WINDOWS)(
		`starts a .cmd in a clean folder through cmd.exe and the program runs ${CAUSE}`,
		async () => {
			const { cmd, marker } = cmdIn("cmd-clean");
			expect(await launch(cmd, [])).toBe(true);
			await markerText(marker);
		},
	);

	it.skipIf(NOT_WINDOWS).each([["^", "cmd^dev"], ["%", "cmd%dev"]])(
		`refuses a .cmd in a folder named with %s: resolves false and never runs it ${CAUSE}`,
		async (_char, folder) => {
			const { cmd, marker } = cmdIn(folder);
			expect(await launch(cmd, [])).toBe(false);
			await new Promise((r) => setTimeout(r, 1_000));
			expect(existsSync(marker)).toBe(false);
		},
	);
});
