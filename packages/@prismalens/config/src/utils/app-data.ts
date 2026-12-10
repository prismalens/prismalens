// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdirSync } from "node:fs";
import { homePaths } from "./home-paths.js";

/** The home `H` (see `homePaths`): today's writers keep their 0.5 names inside it. */
export function getAppDataDir(): string {
	return homePaths().home;
}

/**
 * Ensure the workspace exists and only its owner can read it (0700). It holds
 * the database, the encryption key and attachments. An existing workspace is
 * tightened on the first call in each process, so an upgrade fixes an older
 * 0755 one; a workspace this user cannot chmod (a mounted volume) is left as is.
 */
const tightened = new Set<string>();
export function ensureAppDataDir(): string {
	const appDataDir = getAppDataDir();
	mkdirSync(appDataDir, { recursive: true, mode: 0o700 });
	if (!tightened.has(appDataDir)) {
		tightened.add(appDataDir);
		try {
			chmodSync(appDataDir, 0o700);
		} catch {}
	}
	return appDataDir;
}
