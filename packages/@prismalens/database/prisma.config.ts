// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "dotenv/config";
import { getConfig } from "@prismalens/config";
import { defineConfig } from "prisma/config";

// `prisma generate` reads no database: no home is opened, and getConfig() would create its secrets.
const url = process.argv.includes("generate")
	? "file:./generate-only.db"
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
