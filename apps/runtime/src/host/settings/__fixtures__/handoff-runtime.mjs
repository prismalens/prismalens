// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Stands in for an installed runtime: takes the workspace lock, migrates, opens the database.
 * usage: node handoff-runtime.mjs <crash|hold|old> <home> <migrations dir> <record file>
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../../../store/migrator/index.js";
import {
	acquireWorkspaceLock,
	releaseWorkspaceLock,
} from "../../config/index.js";

const [role, home, migrationsDir, record] = process.argv.slice(2);
const databaseFile = join(home, "data", "prismalens.db");

if (role === "old") {
	const pid = existsSync(record) ? Number(readFileSync(record, "utf8")) : 0;
	const seen = { newRuntimeAlive: pid > 0 && alive(pid) };
	try {
		acquireWorkspaceLock(home, { port: 0 });
		await runMigrations({ databaseFile, migrationsDir });
		const db = new DatabaseSync(databaseFile);
		seen.check = db.prepare("PRAGMA integrity_check").get().integrity_check;
		seen.items = db.prepare("SELECT count(*) n FROM item").get().n;
		seen.noteTable = db
			.prepare("SELECT count(*) n FROM sqlite_master WHERE name = 'note'")
			.get().n;
		db.close();
	} catch (error) {
		seen.error = error.message;
	}
	// Named only once whole: the test reads it as soon as it appears.
	writeFileSync(`${record}.tmp`, JSON.stringify(seen));
	renameSync(`${record}.tmp`, `${record}.old`);
	process.exit(0);
}

acquireWorkspaceLock(home, { port: 0 });
await runMigrations({ databaseFile, migrationsDir });
const db = new DatabaseSync(databaseFile);
db.exec("PRAGMA journal_mode = WAL");
const write = () =>
	db.exec("INSERT INTO note (body) VALUES ('written by the new version')");
for (let i = 0; i < 50; i++) write();
writeFileSync(record, String(process.pid));
// A crash leaves the lock file and the newest writes in the -wal.
if (role === "crash") process.kill(process.pid, "SIGKILL");
setInterval(write, 20);
process.on("SIGTERM", () => {
	// An ordinary shutdown takes a while and writes until it is over.
	setTimeout(() => {
		db.close();
		releaseWorkspaceLock();
		process.exit(143);
	}, 1_500);
});

function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
