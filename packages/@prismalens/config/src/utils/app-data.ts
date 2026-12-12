// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync } from "node:fs";
import { openHome } from "./home-marker.js";
import { homePaths } from "./home-paths.js";

/** The home `H` (see `homePaths`), inspected but not created. */
export function getAppDataDir(): string {
	return homePaths().home;
}

/**
 * Open the home before writing into it: a fresh one gets `home.json` first (fslayout1 §2.4),
 * one this version doesn't open throws untouched. An existing home is tightened to 0700 once
 * per process; one this user cannot chmod (a mounted volume) is left as is.
 */
const tightened = new Set<string>();
export function ensureAppDataDir(): string {
	const home = getAppDataDir();
	openHome(home);
	if (!tightened.has(home)) {
		tightened.add(home);
		try {
			chmodSync(home, 0o700);
		} catch {}
	}
	return home;
}
