// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "device-key-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Every migration before this one, or up to and with it. */
function lineage(which: "before" | "through"): string {
	const source = resolveMigrationsDir();
	const names = readdirSync(source).filter((n) => !n.includes("."));
	const own = names.find((n) => n.endsWith("_device_key"));
	if (!own) throw new Error("no device key migration");
	const dir = join(scratch, which);
	mkdirSync(dir);
	for (const name of names)
		if (name < own || (which === "through" && name === own))
			cpSync(join(source, name), join(dir, name), { recursive: true });
	return dir;
}

describe("the device key migration", () => {
	it("leaves every paired device as it was, still to be given its key", async () => {
		const databaseFile = join(scratch, "prismalens.db");
		await runMigrations({ databaseFile, migrationsDir: lineage("before") });
		const old = new Database(databaseFile);
		old.exec(`
			INSERT INTO pairing_link (id, tokenHash, label, scopes, expiresAt, usedAt) VALUES
				('l1', 'h1', 'phone', '["threads:read"]', 9, 1),
				('l2', 'h2', 'desk', '["admin:access"]', 9, 1);
			INSERT INTO device_session (id, tokenHash, name, scopes, pairingLinkId, lastSeenAt, revokedAt) VALUES
				('d1', 'h1', 'phone', '["threads:read"]', 'l1', 3, NULL),
				('d2', 'h2', 'desk', '["admin:access"]', 'l2', NULL, 5);
		`);
		const devices = (db: Database.Database) =>
			db.prepare("SELECT * FROM device_session ORDER BY id").all() as object[];
		const before = devices(old);
		old.close();

		await runMigrations({ databaseFile, migrationsDir: lineage("through") });
		const db = new Database(databaseFile);
		expect(before).toHaveLength(2);
		expect(devices(db)).toEqual(before.map((d) => ({ ...d, keyedAt: null })));
		db.close();
	});
});
