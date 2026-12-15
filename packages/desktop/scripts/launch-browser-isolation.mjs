// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openHome } from "@prismalens/config";
import electron from "electron";

const scratch = mkdtempSync(join(tmpdir(), "pl-browser-"));
const script = fileURLToPath(
	new URL("./browser-isolation.mjs", import.meta.url),
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
try {
	for (const key of [
		"HOME",
		"USERPROFILE",
		"APPDATA",
		"LOCALAPPDATA",
		"TEMP",
		"TMP",
		"TMPDIR",
		"PRISMALENS_HOME",
		"CODEX_HOME",
		"TURBO_CONFIG_DIR_PATH",
		"XDG_CACHE_HOME",
		"XDG_STATE_HOME",
		"XDG_CONFIG_HOME",
		"XDG_DATA_HOME",
		"XDG_RUNTIME_DIR",
		...Object.keys(env).filter((name) => name.startsWith("XDG_")),
	]) {
		env[key] = join(scratch, key);
		mkdirSync(env[key], { recursive: true, mode: 0o700 });
	}
	// The fixture writes its port into the home before opening the profile (#1411).
	openHome(env.PRISMALENS_HOME);
	const args = [
		...process.argv.slice(2),
		`--user-data-dir=${join(scratch, "profile")}`,
		script,
	];
	for (const phase of ["write", "read"]) {
		const child = spawnSync(electron, [...args, phase], {
			env,
			stdio: "inherit",
		});
		if (child.error) throw child.error;
		if (child.status !== 0) {
			process.exitCode = child.status ?? 1;
			break;
		}
	}
} finally {
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
