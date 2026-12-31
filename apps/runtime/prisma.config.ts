// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "dotenv/config";
import { defineConfig } from "prisma/config";
import { getConfig } from "./src/host/config/index.js";

// `prisma generate` reads no database: no home is opened, and getConfig() would create its secrets.
// The command is the first bare word, so `migrate dev --name generate` still reaches the home.
const command = process.argv.slice(2).find((a) => !a.startsWith("-"));
const url =
	command === "generate"
		? "file:./generate-only.db"
		: getConfig().PRISMALENS_DB_URL;

export default defineConfig({
	schema: "../../packages/@prismalens/database/prisma/sqlite/schema",
	migrations: {
		path: "../../packages/@prismalens/database/prisma/sqlite/schema",
	},
	datasource: {
		url,
	},
});
