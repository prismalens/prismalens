// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Build the SQLite connection URL from configuration.
 * Database path is stored in the app data directory (~/.prismalens by default).
 * Can be customized via PRISMALENS_HOME environment variable.
 */

import type { DatabaseConfig } from "../env/database.js";
import { homeTree } from "./home-tree.js";

export function buildDatabaseUrl(_config: DatabaseConfig): string {
	return `file:${homeTree.database()}`;
}
