// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { resolveWindowsPowerShell } from "./windows-powershell.js";

const resolveOnWindows = process.platform === "win32" ? it : it.skip;

resolveOnWindows("resolves PowerShell in SystemRoot (requires Windows PowerShell)", () => {
	const systemRoot = process.env.SystemRoot;
	if (!systemRoot) throw new Error("SystemRoot is required on this Windows runner");
	const exe = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	expect(existsSync(exe)).toBe(true);
	expect(resolveWindowsPowerShell({ SystemRoot: systemRoot, PATH: "" })).toBe(exe);
});

it("falls back to the executable name when SystemRoot is unset, relative or drive-relative", () => {
	expect(resolveWindowsPowerShell({})).toBe("powershell.exe");
	expect(resolveWindowsPowerShell({ SystemRoot: "Windows" })).toBe("powershell.exe");
	expect(resolveWindowsPowerShell({ SystemRoot: "\\Windows" })).toBe("powershell.exe");
});

it("passes the executable name to the WSL lookup when SystemRoot is unset", () => {
	const path = "/mnt/c/ps/powershell.exe";
	const lookup = vi.fn(() => path);
	expect(resolveWindowsPowerShell({}, lookup)).toBe(path);
	expect(lookup).toHaveBeenCalledExactlyOnceWith("powershell.exe");
});

resolveOnWindows("finds SystemRoot under any spelling in a copied environment, as Git Bash exports SYSTEMROOT (requires Windows PowerShell)", () => {
	const systemRoot = process.env.SystemRoot;
	if (!systemRoot) throw new Error("SystemRoot is required on this Windows runner");
	const exe = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	expect(resolveWindowsPowerShell({ SYSTEMROOT: systemRoot, PATH: "" })).toBe(exe);
	expect(resolveWindowsPowerShell({ systemroot: systemRoot, PATH: "" })).toBe(exe);
});
