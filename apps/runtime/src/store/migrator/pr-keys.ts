// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type Database from "better-sqlite3";

// The SQL consolidation drops aliases. Decode fix reasons and retain live deliveries
// in the same transaction, before those ids disappear.
export function migratePrKeys(db: Database.Database, sql: string): void {
	const lookup = db.prepare<[string], { url: string }>(
		"SELECT lower(url) AS url FROM pull_requests WHERE id = ? AND host <> 'other'",
	);
	const save = db.prepare("UPDATE threads SET triggerReason = ? WHERE id = ?");
	const prefix = "action:fix:";
	const fixes = db
		.prepare<[], { id: string; triggerReason: string }>(
			"SELECT id, triggerReason FROM threads WHERE triggerReason GLOB 'action:fix:*'",
		)
		.all();
	for (const { id, triggerReason } of fixes) {
		let ref: unknown;
		try {
			ref = JSON.parse(
				Buffer.from(triggerReason.slice(prefix.length), "base64url").toString(),
			);
		} catch {
			continue;
		}
		if (
			!ref ||
			typeof ref !== "object" ||
			!("prId" in ref) ||
			typeof ref.prId !== "string" ||
			"prUrl" in ref
		)
			continue;
		const pr = lookup.get(ref.prId);
		if (!pr) continue;
		const encoded = Buffer.from(
			JSON.stringify({ ...ref, prUrl: pr.url }),
		).toString("base64url");
		save.run(prefix + encoded, id);
	}

	db.exec(`
		CREATE TEMP TABLE link_only AS
			SELECT id, url, repo FROM pull_requests
			WHERE host = 'other' AND lower(url) NOT LIKE 'https://bitbucket.org/%';
		UPDATE pull_requests SET url = 'link:' || hex(id) WHERE id IN (SELECT id FROM link_only);

		CREATE TEMP TABLE pending_alias AS
		SELECT id, keeper, state FROM (
			SELECT id, state, first_value(id) OVER (
				PARTITION BY "threadId", lower(url), dedupeKey
				ORDER BY deliveredAt IS NOT NULL DESC, state = 'bundled' DESC,
					state = 'queued' DESC, state = 'discarded', id
			) AS keeper FROM pr_deliveries
		) WHERE id <> keeper;
		CREATE UNIQUE INDEX pending_alias_id ON pending_alias(id);
		UPDATE pr_deliveries SET dedupeKey = 'legacy-bundle:' || id
			WHERE id IN (SELECT id FROM pending_alias WHERE state = 'bundled');
		DELETE FROM pending_alias WHERE state = 'bundled';
		UPDATE OR IGNORE pr_delivery_members SET deliveryId =
			(SELECT keeper FROM pending_alias WHERE id = deliveryId)
			WHERE deliveryId IN (SELECT id FROM pending_alias);
		DELETE FROM pr_deliveries WHERE id IN (SELECT id FROM pending_alias);
		DROP TABLE pending_alias;
	`);
	db.exec(sql);
	db.exec(`
		UPDATE pull_requests SET url = original.url, repo = original.repo
			FROM link_only AS original WHERE pull_requests.id = original.id;
		DROP TABLE link_only;
	`);
}
