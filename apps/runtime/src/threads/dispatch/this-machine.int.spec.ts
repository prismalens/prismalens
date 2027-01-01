// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { thisMachine } from "./harness-receipt.js";

vi.setConfig({ testTimeout: 30_000 }); // room for read() to ask again; the passing case takes under 1 s

// A busy Windows host can run reg.exe past its time limit, which reads as no count at all.
function read() {
	for (let tries = 1; ; tries++) {
		const now = thisMachine();
		if (now.boot !== null || tries === 5) return now;
	}
}

it("names this machine's start, the same at every read", () => {
	const first = read();
	// A count on Windows, a uuid elsewhere: never a time, which a clock change would move.
	const { upSince, ...start } = first;
	expect(start).toEqual({
		host: hostname(),
		boot: expect.stringMatching(process.platform === "win32" ? /^[0-9a-f]{1,8}$/i : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
	});
	const { upSince: again, ...next } = read();
	expect(next).toEqual(start);
	const upNow = Date.now() - uptime() * 1_000;
	expect([upSince, again].map((at) => Math.abs(at - upNow) < 1_000)).toEqual([true, true]);
});

it.runIf(process.platform === "win32")("reads the boot count from Windows' own reg.exe, not one in the current folder", () => {
	const real = read().boot;
	const dir = mkdtempSync(join(tmpdir(), "pl-boot-"));
	const startedIn = process.cwd();
	// A shell with this set hides the folder lookup; a person's app runs without it.
	const hiding = process.env.NoDefaultCurrentDirectoryInExePath;
	delete process.env.NoDefaultCurrentDirectoryInExePath;
	copyFileSync(process.execPath, join(dir, "reg.exe"));
	process.chdir(dir);
	try {
		expect(real).toMatch(/^[0-9a-f]+$/i);
		expect(read().boot).toBe(real);
	} finally {
		process.chdir(startedIn);
		if (hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hiding;
		rmSync(dir, { recursive: true, force: true });
	}
});
