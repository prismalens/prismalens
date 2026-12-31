// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Preloaded into the SQLite worker: each statement listed in the `faults` file beside the
// database fails once, in order, before SQLite runs it. SQLite itself rarely fails a ROLLBACK.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);
const adapter = require.resolve("@prisma/adapter-better-sqlite3");
const Database = createRequire(adapter)("better-sqlite3");
const file = join(dirname(workerData.url.replace(/^file:/, "")), "faults");
const { prepare } = Database.prototype;
Database.prototype.prepare = function (sql) {
	const [next, ...rest] = existsSync(file)
		? readFileSync(file, "utf8").split("\n")
		: [];
	if (next !== sql) return prepare.call(this, sql);
	writeFileSync(file, rest.join("\n"));
	const nth = `${sql} failed with ${rest.length} to go`;
	throw new Database.SqliteError(nth, "SQLITE_IOERR");
};
