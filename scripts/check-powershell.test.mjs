// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { findBarePowerShell } from "./check-powershell.mjs";

test("flags bare PowerShell names in spawn calls, argv and command descriptors", () => {
	const source = [
		'// spawn("powershell.exe", args)',
		'spawn("PowerShell.EXE", args)',
		"const argv = ['powershell', ...args]",
		"const tool = { command: `PowerShell` }",
		'spawn("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", args)',
		"spawn(resolveWindowsPowerShell(), args)",
		'execSync("powershell.exe -NoProfile -Command Get-Process")',
		'const note = "Windows PowerShell is missing"',
		'const prose = "PowerShell is missing"',
		'exec("PowerShell -NoProfile -Command Get-Process")',
		'const note = "powershell.exe is missing"',
		'execSync("powershell Get-Process")',
	].join("\n");
	assert.deepEqual(
		findBarePowerShell("commands.ts", source),
		[2, 3, 4, 7, 10, 12],
	);
});
