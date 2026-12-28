// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { osHost } from "./harness-receipt.js";

vi.mock("node:child_process", async (importOriginal) => {
	const childProcess = await importOriginal<typeof import("node:child_process")>();
	return { ...childProcess, execFile: vi.fn(childProcess.execFile) };
});

vi.setConfig({ testTimeout: 20_000 });

const platformReason = "Win32 process snapshot requires Windows";
const listProcesses = process.platform === "win32" ? it : it.skip;

listProcesses(
	`lists the current process with only System32 on PATH and no subprocess (${platformReason})`,
	async () => {
		const systemRoot = process.env.SystemRoot;
		if (!systemRoot) throw new Error("SystemRoot is required on this Windows runner");
		vi.stubEnv("PATH", join(systemRoot, "System32"));
		const subprocess = vi.mocked(execFile).mockImplementation(() => {
			throw new Error("A process listing cannot launch a subprocess");
		});
		try {
			const processes = await osHost().list();
			expect(processes.find(({ pid }) => pid === process.pid)?.parent).toBe(
				process.ppid,
			);
		} finally {
			subprocess.mockReset();
			vi.unstubAllEnvs();
		}
	},
);

listProcesses(
	`lists a live child with a readable creation time later than the rolled-back clock (${platformReason})`,
	async () => {
		const cutoff = Date.now() - 60_000;
		const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
			stdio: ["pipe", "ignore", "ignore"],
			windowsHide: true,
		});
		const closed = new Promise<void>((resolve) => {
			child.once("close", () => resolve());
		});
		try {
			await once(child, "spawn");
			const pid = child.pid;
			if (pid === undefined) throw new Error("The child must have a PID");
			const readChild = async () => (await osHost().list()).find((row) => row.pid === pid);
			const before = await readChild();
			expect(before?.parent).toBe(process.pid);
			expect(before?.created).toBeGreaterThan(cutoff);
			using clock = vi.spyOn(Date, "now").mockReturnValue(cutoff);
			expect(await readChild()).toEqual(before);
		} finally {
			child.kill();
			await closed;
		}
	},
);
