#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A 0.5.x home, laid out as 0.5.x writes it (fs-audit "Current ~/.prismalens tree"): a migrated
// prismalens.db whose ledger names every shipped migration, instance.json, the secret files, a
// stale lock, a backup, update caches, logs and a run. `inventory` hashes it so a test can show
// a refused run left it byte for byte. `node legacy-home.mjs <dir>` writes one.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(
	new URL(
		"../../packages/@prismalens/database/prisma/sqlite/schema/",
		import.meta.url,
	),
);

export function makeLegacyHome(dir) {
	mkdirSync(join(dir, "logs"), { recursive: true });
	const run = join(dir, "runs", randomUUID());
	mkdirSync(run, { recursive: true });
	const db = new DatabaseSync(join(dir, "prismalens.db"));
	db.exec(
		'CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY NOT NULL, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT current_timestamp, "applied_steps_count" INTEGER UNSIGNED NOT NULL DEFAULT 0)',
	);
	const insert = db.prepare(
		'INSERT INTO "_prisma_migrations" VALUES (?, ?, CURRENT_TIMESTAMP, ?, NULL, NULL, CURRENT_TIMESTAMP, 1)',
	);
	for (const name of readdirSync(MIGRATIONS, { withFileTypes: true })
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.sort())
		insert.run(randomUUID(), "0".repeat(64), name);
	db.close();
	const instanceId = randomUUID();
	writeFileSync(
		join(dir, "instance.json"),
		`${JSON.stringify({ instanceId, port: 6480 })}\n`,
	);
	for (const name of [
		"PRISMALENS_AUTH_SECRET_FILE",
		"PRISMALENS_ENCRYPTION_KEY_FILE",
		"PRISMALENS_WEBHOOK_SECRET_FILE",
	])
		writeFileSync(join(dir, name), randomBytes(32).toString("hex"));
	writeFileSync(
		join(dir, "prismalens.lock"),
		JSON.stringify({
			pid: 2147483646,
			port: 6480,
			startedAt: "2026-11-15T00:00:00.000Z",
		}),
	);
	writeFileSync(
		join(dir, "prismalens.db.bak-1763164800000"),
		readFileSync(join(dir, "prismalens.db")),
	);
	writeFileSync(join(dir, "update-check.json"), '{"checkedAt":0}\n');
	writeFileSync(join(dir, "release-notes.json"), "{}\n");
	writeFileSync(join(dir, "logs", "prismalens.1.log"), "0.5.x log line\n");
	writeFileSync(join(run, "transcript.jsonl"), '{"kind":"turn"}\n');
	return { instanceId };
}

/** Every file under `dir`, `/`-separated, to its sha256. */
export function inventory(dir) {
	const out = {};
	const walk = (abs) => {
		for (const name of readdirSync(abs).sort()) {
			const child = join(abs, name);
			if (statSync(child).isDirectory()) walk(child);
			else
				out[relative(dir, child).split(sep).join("/")] = createHash("sha256")
					.update(readFileSync(child))
					.digest("hex");
		}
	};
	walk(dir);
	return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [dir] = process.argv.slice(2);
	if (!dir) {
		console.error("usage: legacy-home.mjs <dir>");
		process.exit(2);
	}
	makeLegacyHome(dir);
	console.log(JSON.stringify(inventory(dir)));
}
