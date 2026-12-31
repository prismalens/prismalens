// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";
import { acquireBrowserLock, openHome } from "prismalens/host/config";

const scratch = mkdtempSync(join(tmpdir(), "pl-browser-"));
const script = fileURLToPath(
	new URL("./browser-isolation.mjs", import.meta.url),
);
const agentScript = fileURLToPath(
	new URL("./browser-agent.mjs", import.meta.url),
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const configEntry = import.meta.resolve("prismalens/host/config");
// A Node process that takes the home's browser lock and exits without releasing it (#1520).
const crashedHolder = `const { acquireBrowserLock } = await import(process.argv[1]);
if (!acquireBrowserLock(process.argv[2])) throw new Error("the lock was already held");
console.log("held");`;
let release = null;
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
	const home = env.PRISMALENS_HOME;
	openHome(home);
	// One Electron at a time, each phase a full start of the app.
	const run = (phase, userData, file = script) => {
		const child = spawnSync(
			electron,
			[
				...process.argv.slice(2),
				`--user-data-dir=${join(scratch, userData)}`,
				file,
				phase,
			],
			// The fixtures show and focus their window; hiding the start hides that too.
			{ env, stdio: "inherit", windowsHide: false },
		);
		if (child.error) throw child.error;
		if (child.status !== 0) process.exitCode = child.status ?? 1;
		return child.status === 0;
	};
	const locked = () => {
		// Another app holds the home's lock: this one starts on its own userData.
		release = acquireBrowserLock(home);
		if (!release)
			throw new Error("the launcher could not take the home's lock");
		const ok = run("locked", "profile-locked");
		release();
		release = null;
		return ok;
	};
	const crashed = () => {
		const holder = spawnSync(
			process.execPath,
			["--input-type=module", "-e", crashedHolder, configEntry, home],
			{ env, encoding: "utf8", windowsHide: true },
		);
		if (holder.status !== 0 || holder.stdout.trim() !== "held")
			throw new Error(`the crashed holder did not hold: ${holder.stderr}`);
		return run("rewrite", "profile") && run("reread", "profile");
	};
	run("write", "profile") &&
		run("read", "profile") &&
		locked() &&
		crashed() &&
		run("agent", "profile-agent", agentScript);
} finally {
	release?.();
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
