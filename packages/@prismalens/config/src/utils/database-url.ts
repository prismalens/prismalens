// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Build the SQLite connection URL from configuration.
 * Database path is stored in the app data directory (~/.prismalens by default).
 * Can be customized via PRISMALENS_HOME environment variable.
 */

import { join } from "node:path";
import type { DatabaseConfig } from "../env/database.js";
import { ensureAppDataDir } from "./app-data.js";

export function buildDatabaseUrl(_config: DatabaseConfig): string {
	// The database is created inside the home, so the home is opened (home.json) first.
	const appDataDir = ensureAppDataDir();
	const dbPath = join(appDataDir, "prismalens.db");
	return `file:${dbPath}`;
}
