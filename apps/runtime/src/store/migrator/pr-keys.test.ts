// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMigrationsDir } from "./migration-source.js";
import { runMigrations } from "./runner.js";

const PR_KEYS = "20261218120000_pr_keys";
const SCRATCH_ROOT = join(tmpdir(), "migrator-tests");
const MIXED_URL = "https://GitHub.com/Acme/Repo/pull/7";
const LOWER_URL = MIXED_URL.toLowerCase();
const HEAD_SHA = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const ITEMS = [{ kind: "check", ident: "build" }];

let scratch: string;

beforeEach(() => {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "pr-keys-"));
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const fixReason = (ref: object) =>
	`action:fix:${Buffer.from(JSON.stringify(ref)).toString("base64url")}`;

// Every migration strictly earlier than pr_keys, so it runs against data the old code wrote.
function lineageBefore(): string {
	const source = resolveMigrationsDir();
	const dir = join(scratch, "migrations");
	mkdirSync(dir);
	for (const name of readdirSync(source)) {
		if (name >= PR_KEYS || name.includes(".")) continue;
		cpSync(join(source, name), join(dir, name), { recursive: true });
	}
	return dir;
}

interface Seeded {
	file: string;
	queuedId: number;
}

// Seeds mixed-case alias rows and a legacy fix reason (prId only) on one thread, then applies pr_keys.
async function migrateAliases(): Promise<Seeded> {
	const file = join(scratch, "prismalens.db");
	const migrationsDir = lineageBefore();
	await runMigrations({ databaseFile: file, migrationsDir });

	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	const reason = fixReason({
		prId: "pr-old",
		headSha: HEAD_SHA,
		items: ITEMS,
	});
	db.prepare(
		`INSERT INTO threads (id, updatedAt, triggerReason) VALUES ('t1', 1, ?)`,
	).run(reason);
	const pr = db.prepare(
		`INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, fetchedAt, updatedAt)
			 VALUES (?, 't1', 'github', 'Acme/Repo', ?, 7, 'user', ?, 1)`,
	);
	pr.run("pr-old", MIXED_URL, 1000);
	pr.run("pr-new", LOWER_URL, 2000);
	const sub = db.prepare(
		`INSERT INTO pr_subscriptions (id, threadId, prId, url, createdBy, spec, updatedAt)
			 VALUES (?, 't1', ?, ?, 'agent', '{}', 1)`,
	);
	sub.run("sub-old", "pr-old", MIXED_URL);
	sub.run("sub-new", "pr-new", LOWER_URL);
	const delivery = db.prepare(
		`INSERT INTO pr_deliveries (threadId, url, dedupeKey, kind, payload, occurredAt, state, discardReason)
			 VALUES ('t1', ?, 'k1', 'check', '{}', 1, ?, ?)`,
	);
	const discarded = delivery.run(MIXED_URL, "discarded", "superseded");
	const queued = delivery.run(LOWER_URL, "queued", null);
	const member = db.prepare(
		`INSERT INTO pr_delivery_members (deliveryId, subscriptionId) VALUES (?, ?)`,
	);
	member.run(discarded.lastInsertRowid, "sub-old");
	member.run(queued.lastInsertRowid, "sub-new");
	db.close();

	cpSync(join(resolveMigrationsDir(), PR_KEYS), join(migrationsDir, PR_KEYS), {
		recursive: true,
	});
	const result = await runMigrations({ databaseFile: file, migrationsDir });
	expect(result.applied).toEqual([PR_KEYS]);
	return { file, queuedId: Number(queued.lastInsertRowid) };
}

describe("20261218120000_pr_keys on mixed-case aliases", () => {
	it("adds the lowercased prUrl to a legacy fix triggerReason and keeps the rest of it", async () => {
		const { file } = await migrateAliases();
		const after = new Database(file, { readonly: true });
		try {
			const stored = after
				.prepare(`SELECT triggerReason FROM threads WHERE id = 't1'`)
				.get() as { triggerReason: string };
			const decoded = JSON.parse(
				Buffer.from(
					stored.triggerReason.slice("action:fix:".length),
					"base64url",
				).toString("utf8"),
			);
			expect(stored.triggerReason.startsWith("action:fix:")).toBe(true);
			expect(decoded).toMatchObject({
				prUrl: LOWER_URL,
				headSha: HEAD_SHA,
				items: ITEMS,
			});
		} finally {
			after.close();
		}
	});

	it("keeps the queued alias delivery over an older discarded one, with both members", async () => {
		const { file, queuedId } = await migrateAliases();
		const after = new Database(file, { readonly: true });
		try {
			const deliveries = after
				.prepare(`SELECT id, url, dedupeKey, state FROM pr_deliveries`)
				.all();
			expect(deliveries).toEqual([
				{
					id: queuedId,
					url: LOWER_URL,
					dedupeKey: "k1",
					state: "queued",
				},
			]);
			const members = after
				.prepare(
					`SELECT deliveryId, subscriptionId, state FROM pr_delivery_members ORDER BY subscriptionId`,
				)
				.all();
			expect(members).toEqual([
				{ deliveryId: queuedId, subscriptionId: "sub-new", state: "member" },
				{ deliveryId: queuedId, subscriptionId: "sub-old", state: "member" },
			]);
		} finally {
			after.close();
		}
	});
});

// Seeds rows with the old lineage, then applies pr_keys.
async function migrateWith(seed: (db: Database.Database) => void) {
	const file = join(scratch, "prismalens.db");
	const migrationsDir = lineageBefore();
	await runMigrations({ databaseFile: file, migrationsDir });
	const db = new Database(file);
	db.pragma("foreign_keys = ON");
	db.prepare(
		`INSERT INTO threads (id, updatedAt, triggerReason) VALUES ('t1', 1, NULL)`,
	).run();
	seed(db);
	db.close();
	cpSync(join(resolveMigrationsDir(), PR_KEYS), join(migrationsDir, PR_KEYS), {
		recursive: true,
	});
	await runMigrations({ databaseFile: file, migrationsDir });
	return new Database(file, { readonly: true });
}

describe("20261218120000_pr_keys delivery and link-only hosts", () => {
	it("keeps the bundled delivery, with its wakeId, over an older queued alias", async () => {
		const after = await migrateWith((db) => {
			const insert = db.prepare(
				`INSERT INTO pr_deliveries (threadId, url, dedupeKey, kind, payload, occurredAt, state, wakeId, deliveredAt)
				 VALUES ('t1', ?, 'k1', 'check', '{}', 1, ?, ?, ?)`,
			);
			insert.run(MIXED_URL, "queued", null, null);
			insert.run(LOWER_URL, "bundled", "wake-1", null);
		});
		try {
			expect(
				after
					.prepare(`SELECT url, state, wakeId, deliveredAt FROM pr_deliveries`)
					.all(),
			).toEqual([
				{ url: LOWER_URL, state: "bundled", wakeId: "wake-1", deliveredAt: null },
			]);
		} finally {
			after.close();
		}
	});

	it("keeps two link-only host pull requests whose paths differ only in case", async () => {
		const upper = "https://forge.example/Team/Repo/pull-requests/7";
		const lower = "https://forge.example/team/repo/pull-requests/7";
		const after = await migrateWith((db) => {
			const pr = db.prepare(
				`INSERT INTO pull_requests (id, threadId, host, repo, url, number, source, fetchedAt, updatedAt)
				 VALUES (?, 't1', 'other', ?, ?, 7, 'user', 1, 1)`,
			);
			pr.run("pr-upper", "Team/Repo", upper);
			pr.run("pr-lower", "team/repo", lower);
		});
		try {
			expect(
				after.prepare(`SELECT id, url FROM pull_requests ORDER BY id`).all(),
			).toEqual([
				{ id: "pr-lower", url: lower },
				{ id: "pr-upper", url: upper },
			]);
		} finally {
			after.close();
		}
	});
});

describe("20261218120000_pr_keys on fix reasons it cannot complete", () => {
	it("leaves an unreadable one, one with a prUrl and one naming no pull request as they were", async () => {
		const reasons = [
			"action:fix:not-json",
			fixReason({ prId: "pr-1", prUrl: LOWER_URL, headSha: HEAD_SHA }),
			fixReason({ prId: "pr-gone", headSha: HEAD_SHA }),
		];
		const after = await migrateWith((db) => {
			const thread = db.prepare(
				`INSERT INTO threads (id, updatedAt, triggerReason) VALUES (?, 1, ?)`,
			);
			reasons.forEach((reason, i) => thread.run(`fix-${i}`, reason));
		});
		try {
			expect(
				after
					.prepare(
						`SELECT triggerReason FROM threads WHERE id LIKE 'fix-%' ORDER BY id`,
					)
					.pluck()
					.all(),
			).toEqual(reasons);
		} finally {
			after.close();
		}
	});
});
