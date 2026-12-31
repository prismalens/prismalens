// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { HOME_FILE, openHome } from "./home-marker.js";
import { homePaths } from "./home-paths.js";

/** The home `H` (see `homePaths`), inspected but not created. */
export function getAppDataDir(): string {
	return homePaths().home;
}

/**
 * Open the home before writing into it: a fresh one gets `home.json` first (fslayout1 §2.4),
 * one this version doesn't open throws untouched. Opened once per process while its marker
 * stays; tightened to 0700 then, unless this user cannot chmod it (a mounted volume).
 */
const opened = new Set<string>();
export function ensureAppDataDir(): string {
	const home = getAppDataDir();
	if (opened.has(home) && existsSync(join(home, HOME_FILE))) return home;
	openHome(home);
	opened.add(home);
	try {
		chmodSync(home, 0o700);
	} catch {}
	return home;
}
