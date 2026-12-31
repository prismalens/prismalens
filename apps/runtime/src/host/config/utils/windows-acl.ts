// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { hostname } from "node:os";
import { join } from "node:path";

function systemTool(name: string, args: string[], cwd?: string) {
	const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
	return execFileSync(join(system, name), args, {
		cwd,
		windowsHide: true,
		encoding: "utf8",
		timeout: 5000,
	});
}

export function windowsUser(): { sid: string; local: boolean } {
	const account = systemTool("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
	const sid = /,"(S-1-[\d-]+)"$/.exec(account.trim())?.[1];
	if (!sid) throw new Error("Could not identify the Windows account.");
	const local = account
		.toLowerCase()
		.startsWith(`"${hostname().toLowerCase()}\\`);
	return { sid, local };
}

export function icacls(args: string[], cwd?: string): void {
	systemTool("icacls.exe", args, cwd);
}
