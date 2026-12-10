// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "dotenv/config";
import { join } from "node:path";
import { getAppDataDir, getConfig } from "@prismalens/config";
import { defineConfig } from "prisma/config";

// `prisma generate` reads no database: skip getConfig(), which creates the home's secret files.
const url = process.argv.includes("generate")
	? `file:${join(getAppDataDir(), "prismalens.db")}`
	: getConfig().PRISMALENS_DB_URL;

export default defineConfig({
	schema: "prisma/sqlite/schema",
	migrations: {
		path: "prisma/sqlite/schema",
		seed: "tsx ../../api/scripts/seed.ts",
	},
	datasource: {
		url,
	},
});
