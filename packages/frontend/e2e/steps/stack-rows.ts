// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Settings sit behind the API's own cache, and the auth tables hold this stack's pairing.
const KEPT = new Set([
	"settings",
	"user",
	"session",
	"account",
	"verification",
	"pairing_link",
	"device_session",
	"push_subscription",
]);

/** Each table's highest rowid when a test started: SQLite numbers a new row above it. */
export type RowMarks = Map<string, { rowid: number }>;

function open(): DatabaseSync {
	const workspace = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!workspace) throw new Error("PRISMALENS_E2E_WORKSPACE_DIR is not set");
	const db = new DatabaseSync(join(workspace, "data", "prismalens.db"));
	db.exec("PRAGMA busy_timeout = 15000; PRAGMA foreign_keys = ON;");
	return db;
}

export function attachStoredEvent(
	incidentId: string,
	serviceId: string,
	event: {
		title: string;
		description: string;
		source: string;
		severity: string;
		labels: Record<string, string>;
	},
) {
	const db = open();
	try {
		const id = randomUUID();
		db.exec("BEGIN IMMEDIATE");
		db.prepare(
			"INSERT INTO alerts (id, dedupKey, title, description, source, labels, severity, incidentId, serviceId, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		).run(
			id,
			id,
			event.title,
			event.description,
			event.source,
			JSON.stringify(event.labels),
			event.severity,
			incidentId,
			serviceId,
			new Date().toISOString(),
		);
		db.prepare(
			"UPDATE incidents SET alertCount = alertCount + 1 WHERE id = ?",
		).run(incidentId);
		db.exec("COMMIT");
	} finally {
		db.close();
	}
}

export function resolveStoredAlert(id: string) {
	const db = open();
	try {
		const now = new Date().toISOString();
		const result = db
			.prepare(
				"UPDATE alerts SET status = 'resolved', resolvedAt = ?, updatedAt = ? WHERE id = ?",
			)
			.run(now, now, id);
		if (result.changes !== 1) throw new Error("Expected one stored alert");
	} finally {
		db.close();
	}
}

function marks(db: DatabaseSync): RowMarks {
	const tables = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND substr(name, 1, 1) <> '_'",
		)
		.all() as { name: string }[];
	return new Map(
		tables
			.filter(({ name }) => !KEPT.has(name))
			.map(({ name }) => {
				const row = db
					.prepare(`SELECT coalesce(max(rowid), 0) AS rowid FROM "${name}"`)
					.get() as { rowid: number };
				return [name, { rowid: row.rowid }];
			}),
	);
}

export function markRows(): RowMarks {
	const db = open();
	try {
		return marks(db);
	} finally {
		db.close();
	}
}

function older(db: DatabaseSync, before: RowMarks): Map<string, number> {
	return new Map(
		[...before].map(([table, mark]) => [
			table,
			(
				db
					.prepare(`SELECT count(*) AS n FROM "${table}" WHERE rowid <= ?`)
					.get(mark.rowid) as { n: number }
			).n,
		]),
	);
}

/**
 * Deletes every row added since `before`, so the next test on this stack starts from the rows
 * this one found. Rolls back and fails, naming the tables, if the delete would cascade to those.
 */
export function removeRowsSince(before: RowMarks, title: string): void {
	const db = open();
	try {
		db.exec("BEGIN IMMEDIATE");
		const kept = older(db, before);
		for (const [table, mark] of before)
			db.prepare(`DELETE FROM "${table}" WHERE rowid > ?`).run(mark.rowid);
		const lost = [...older(db, before)]
			.filter(([table, n]) => n < (kept.get(table) ?? 0))
			.map(([table, n]) => `${table} (${(kept.get(table) ?? 0) - n})`);
		if (lost.length > 0)
			throw new Error(
				`"${title}" left rows the next test would see: removing them would also remove earlier rows of ${lost.join(", ")}`,
			);
		db.exec("COMMIT");
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	} finally {
		db.close();
	}
}
