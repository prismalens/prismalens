// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Runs before each test file: a home, an install root and an OS user home of its own under the
// run root, so code reading os.homedir(), AppData or XDG dirs never reaches the real profile.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { holdRunRoot } from "./scripts/lib/run-root.mjs";

const root = process.env.PRISMALENS_TEST_ROOT;
if (!root)
	throw new Error(
		"PRISMALENS_TEST_ROOT is unset: vitest.home.global.mts must be this project's globalSetup",
	);
holdRunRoot(root);
process.env.PRISMALENS_HOME = mkdtempSync(join(root, "home-"));
process.env.PRISMALENS_INSTALL_DIR = mkdtempSync(join(root, "install-"));

const osHome = mkdtempSync(join(root, "os-home-"));
const dirs = {
	HOME: osHome,
	USERPROFILE: osHome,
	APPDATA: join(osHome, "AppData", "Roaming"),
	LOCALAPPDATA: join(osHome, "AppData", "Local"),
	XDG_CONFIG_HOME: join(osHome, ".config"),
	XDG_DATA_HOME: join(osHome, ".local", "share"),
	XDG_STATE_HOME: join(osHome, ".local", "state"),
	XDG_CACHE_HOME: join(osHome, ".cache"),
};
for (const [key, dir] of Object.entries(dirs)) {
	mkdirSync(dir, { recursive: true });
	process.env[key] = dir;
}

// A test's project may name a real repository, and a new thread fetches its base: git reaches
// only this machine, or that test gets the real repository's files.
writeFileSync(
	join(osHome, ".gitconfig"),
	["https", "ssh", "git"]
		.map((p) => `[protocol "${p}"]\n\tallow = never\n`)
		.join(""),
);
