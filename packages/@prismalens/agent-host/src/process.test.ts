// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { killProcessTree } from "./process.js";

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(process.platform !== "win32")("killProcessTree on Windows", () => {
	it("returns before taskkill finishes, so the caller's event loop keeps running, then the tree exits", async () => {
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
			stdio: "ignore",
			windowsHide: true,
		});
		await once(child, "spawn");
		const pid = child.pid as number;
		const exited = once(child, "exit");

		expect(killProcessTree(child, "SIGKILL")).toBe(true);
		expect(alive(pid)).toBe(true);

		await exited;
		expect(alive(pid)).toBe(false);
	});

	it("with sync, has killed the tree by the time it returns, for an exit listener", async () => {
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
			stdio: "ignore",
			windowsHide: true,
		});
		await once(child, "spawn");
		const pid = child.pid as number;

		expect(killProcessTree(child, "SIGKILL", "win32", true)).toBe(true);
		expect(alive(pid)).toBe(false);
	});
});

describe.skipIf(process.platform !== "win32")("killProcessTree starts Windows' own taskkill", () => {
	it("runs taskkill from the system folder, not a taskkill.exe in the current folder, and the child exits", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-taskkill-"));
		const marker = join(dir, "decoy-ran");
		writeFileSync(join(dir, "mark.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.exit(0);`);
		copyFileSync(process.execPath, join(dir, "taskkill.exe"));
		const saved = { cwd: process.cwd(), hiding: process.env.NoDefaultCurrentDirectoryInExePath, opts: process.env.NODE_OPTIONS };
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });
		await once(child, "spawn");
		const exited = once(child, "exit");
		// A shell with the first set hides the folder lookup; a person's app runs without it.
		delete process.env.NoDefaultCurrentDirectoryInExePath;
		process.env.NODE_OPTIONS = `--require ${join(dir, "mark.cjs")}`;
		process.chdir(dir);
		try {
			expect(killProcessTree({ pid: child.pid, kill: () => false }, "SIGKILL", "win32", true)).toBe(true);
		} finally {
			process.chdir(saved.cwd);
			if (saved.hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved.hiding;
			if (saved.opts === undefined) delete process.env.NODE_OPTIONS;
			else process.env.NODE_OPTIONS = saved.opts;
		}
		await exited;
		expect(existsSync(marker)).toBe(false);
		rmSync(dir, { recursive: true, force: true });
	});
});
