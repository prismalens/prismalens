// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { osHost } from "./harness-receipt.js";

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
