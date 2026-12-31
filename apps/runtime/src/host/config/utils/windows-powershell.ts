// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { win32 } from "node:path";

const WINDOWS_POWERSHELL_EXE = "powershell.exe";

export function resolveWindowsPowerShell(
	env: NodeJS.ProcessEnv = process.env,
	fallback?: (file: string) => string,
): string {
	// A copied environment loses Windows' case-blind lookup, and Git Bash exports SYSTEMROOT.
	const key = Object.keys(env).find((k) => k.toUpperCase() === "SYSTEMROOT");
	const root = key ? env[key] : undefined;
	if (root && win32.isAbsolute(root) && win32.parse(root).root.length > 1) {
		const exe = win32.join(
			root,
			"System32",
			"WindowsPowerShell",
			"v1.0",
			WINDOWS_POWERSHELL_EXE,
		);
		if (existsSync(exe)) return exe;
	}
	return fallback?.(WINDOWS_POWERSHELL_EXE) ?? WINDOWS_POWERSHELL_EXE;
}
