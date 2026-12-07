// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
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
	`lists the same live process when the wall clock predates its creation (${platformReason})`,
	async () => {
		const own = async () => (await osHost().list()).find(({ pid }) => pid === process.pid);
		const before = await own();
		if (!before) throw new Error("Windows must include the running test process");
		expect(before.created).toBeGreaterThan(0);
		using clock = vi.spyOn(Date, "now").mockReturnValue(before.created - 1);
		expect(await own()).toEqual(before);
	},
);
