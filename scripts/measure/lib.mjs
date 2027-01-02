// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Shared by the engineering-lens measures. Counting only: a measure prints its number.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function sh(cmd, args, opts = {}) {
	const viaShell = process.platform === "win32" && cmd === "pnpm";
	// cmd.exe re-splits arguments, so quote the ones with spaces or metacharacters.
	const argv = viaShell
		? args.map((a) => (/[s|()]/.test(a) ? `"${a}"` : a))
		: args;
	return execFileSync(cmd, argv, {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
		shell: viaShell,
		stdio: ["ignore", "pipe", "pipe"],
		...opts,
	});
}
