// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";

/** Every agent with a registry adapter, opted into the fake adapter the stack puts on PATH. */
export const OWN_ADAPTERS = Object.fromEntries(
	HARNESS_IDS.filter((id) => HARNESS_REGISTRY[id].adapterPackage).map((id) => [
		id,
		true,
	]),
);

/**
 * Writes the opt-in into a stack's HARNESS setting before any API starts, so the first
 * harness check pairs the fake adapter instead of waiting out the bundled one (#1510).
 * Other stored values stay; an absent row starts on the "auto" harness.
 */
export function seedOwnAdapters(workspaceDir: string): void {
	const db = new DatabaseSync(join(workspaceDir, "data", "prismalens.db"));
	try {
		db.exec("PRAGMA busy_timeout = 15000");
		const row = db
			.prepare("SELECT value FROM settings WHERE key = 'HARNESS'")
			.get() as { value: string } | undefined;
		const stored = row ? JSON.parse(row.value) : {};
		const value = JSON.stringify({
			harness: "auto",
			...stored,
			ownAdapter: { ...stored.ownAdapter, ...OWN_ADAPTERS },
		});
		const now = Date.now();
		if (row)
			db.prepare(
				"UPDATE settings SET value = ?, updatedAt = ? WHERE key = 'HARNESS'",
			).run(value, now);
		else
			db.prepare(
				"INSERT INTO settings (id, key, value, type, category, createdAt, updatedAt) VALUES (?, 'HARNESS', ?, 'json', 'ai', ?, ?)",
			).run(randomUUID(), value, now, now);
	} finally {
		db.close();
	}
}
