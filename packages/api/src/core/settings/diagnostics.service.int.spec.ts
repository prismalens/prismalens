// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DiagnosticsService, plVersion } from "./diagnostics.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 716 ms; 3x, rounded up to the second, at least 5 s (#1154)

describe("DiagnosticsService", () => {
	it("runs the shared checks with the server's git and clock", () => {
		const s = new DiagnosticsService();
		s.nodeVersion = "24.22.1";
		s.git = () => ({ status: 0, stdout: "git version 2.47.0" });
		s.runVersion = () => null;
		s.now = () => Date.UTC(2026, 10, 6);
		const d = s.run();
		expect(d.ranAt).toBe("2026-11-06T00:00:00.000Z");
		const ids = d.checks.map((c) => c.id);
		expect(ids).toEqual(
			expect.arrayContaining(["node", "workspace", "path", "installs", "git", "service"]),
		);
		expect(ids).not.toContain("webhook-token");
		expect(d.checks.find((c) => c.id === "git")?.detail).toContain("git 2.47.0 (for PrismaLens)");
	});

	it("checks git through the filtered env, real git included", () => {
		const d = new DiagnosticsService().run();
		const git = d.checks.find((c) => c.id === "git");
		expect(git?.status).toBe("ok");
		expect(git?.detail).toMatch(/^git \d+\.\d+.*\(for PrismaLens\)/);
	});

	it("fails the git check when the server's PATH has no git", () => {
		const path = process.env.PATH;
		process.env.PATH = "";
		try {
			const git = new DiagnosticsService().run().checks.find((c) => c.id === "git");
			expect(git?.status).toBe("fail");
		} finally {
			process.env.PATH = path;
		}
	});

	it("reads a copy's version, through cmd.exe for a Windows .cmd", () => {
		expect(plVersion(process.execPath, process.platform)).toBe(process.version);
		const dir = mkdtempSync(join(tmpdir(), "pl-diag-"));
		const root = process.env.SystemRoot;
		try {
			const cmdPath = join(dir, "pl.cmd");
			if (process.platform === "win32") {
				writeFileSync(cmdPath, "@echo 1.4.2\r\n");
			} else {
				mkdirSync(join(dir, "System32"));
				writeFileSync(join(dir, "System32", "cmd.exe"), "#!/bin/sh\necho '1.4.2'\n", { mode: 0o755 });
				writeFileSync(cmdPath, "");
				process.env.SystemRoot = dir;
			}
			expect(plVersion(cmdPath, "win32")).toBe("1.4.2");
		} finally {
			if (root === undefined) delete process.env.SystemRoot;
			else process.env.SystemRoot = root;
			rmSync(dir, { recursive: true, force: true });
		}
		expect(plVersion("Z:\\nowhere\\pl.cmd", "win32")).toBeNull();
	});
});
