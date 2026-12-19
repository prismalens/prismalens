// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { once } from "node:events";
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
