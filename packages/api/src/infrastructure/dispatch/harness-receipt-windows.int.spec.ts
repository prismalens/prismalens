// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveWindowsPowerShell } from "@prismalens/config";
import { expect, it, vi } from "vitest";
import { containPrevious, osHost } from "./harness-receipt.js";
import { WINDOWS_PROCESS_SNAPSHOT } from "./windows-process-snapshot.js";

vi.setConfig({ testTimeout: 20_000 });

const platformReason = "Windows PowerShell process listing requires Windows";
const listProcesses = process.platform === "win32" ? it : it.skip;

listProcesses(
	`lists the current process with only System32 on PATH (${platformReason})`,
	async () => {
		const systemRoot = process.env.SystemRoot;
		if (!systemRoot) throw new Error("SystemRoot is required on this Windows runner");
		vi.stubEnv("PATH", join(systemRoot, "System32"));
		try {
			const processes = await osHost().list();
			expect(processes.find(({ pid }) => pid === process.pid)?.parent).toBe(
				process.ppid,
			);
		} finally {
			vi.unstubAllEnvs();
		}
	},
);

listProcesses(
	`refuses containment when a live process postdates the snapshot boundary (${platformReason})`,
	async () => {
		const script = WINDOWS_PROCESS_SNAPSHOT.replace(
			"GetSystemTimePreciseAsFileTime(out boundary);",
			"boundary = 1;",
		);
		const probe = promisify(execFile)(
			resolveWindowsPowerShell(),
			[
				"-NoProfile",
				"-NonInteractive",
				"-EncodedCommand",
				Buffer.from(script, "utf16le").toString("base64"),
			],
			{ windowsHide: true },
		).then(() => []);
		await expect(probe).rejects.toThrow("Process creation time postdates the snapshot boundary");
		const host = { ...osHost(), list: () => probe, sleep: async () => {}, kill: vi.fn() };
		await expect(containPrevious({ pid: process.pid, startedAt: Date.now() }, host)).resolves.toBe(false);
		expect(host.kill).not.toHaveBeenCalled();
	},
);
