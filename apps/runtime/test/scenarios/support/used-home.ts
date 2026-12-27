// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Made-up work in a home, written as SQL because the Prisma client knows only the newest columns. */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

type Row = Record<string, SQLInputValue>;

const AT = "2026-12-20T10:00:00.000Z";
const LATER = "2026-12-20T10:05:00.000Z";
const PARENT = "6f1b7a52-0c1e-4a63-9a0e-3d1f5b8c2a01";
const CHILD = "6f1b7a52-0c1e-4a63-9a0e-3d1f5b8c2a02";
const event = (runId: string, seq: number, body: object) =>
	JSON.stringify({ runId, branchId: "main", path: [], seq, ts: AT, ...body });

/** Two projects, a thread and its child, their transcript and messages, a waiting message, settings and a schedule. */
const usedHome = (folder: string): [table: string, row: Row][] => [
	[
		"settings",
		{
			id: "s1",
			key: "made-up.theme",
			value: '"dark"',
			type: "json",
			updatedAt: AT,
		},
	],
	[
		"settings",
		{
			id: "s2",
			key: "made-up.note",
			value: '"línea ✓ 日本"',
			type: "json",
			updatedAt: AT,
		},
	],
	[
		"repositories",
		{
			id: "shop",
			sourceKind: "folder",
			fullName: "shop",
			url: folder,
			plain: 1,
			updatedAt: AT,
		},
	],
	[
		"repositories",
		{
			id: "site",
			sourceKind: "folder",
			fullName: "site",
			url: folder,
			workIn: "checkout",
			removedAt: LATER,
			updatedAt: AT,
		},
	],
	[
		"project_members",
		{
			id: "shop-main",
			repositoryId: "shop",
			path: folder,
			gitDir: `${folder}/.git`,
			destination: "shop",
			position: 0,
			updatedAt: AT,
		},
	],
	[
		"schedules",
		{
			id: "yearly",
			name: "Yearly check",
			repositoryId: "shop",
			brief: "Check the shop",
			recurrence: JSON.stringify({
				type: "cron",
				expr: "0 9 1 6 *",
				timezone: "UTC",
			}),
			harness: "claude-code",
			bindingsHash: "",
			nextRunAt: "2099-06-01T09:00:00.000Z",
			updatedAt: AT,
		},
	],
	[
		"schedule_ticks",
		{
			id: "tick",
			scheduleId: "yearly",
			scheduledFor: AT,
			outcome: "started",
			threadId: PARENT,
			revision: 1,
		},
	],
	[
		"thread_groups",
		{
			id: "group",
			name: "Work",
			position: 1,
			updatedAt: AT,
		},
	],
	[
		"threads",
		{
			id: PARENT,
			repositoryId: "shop",
			groupId: "group",
			status: "completed",
			harness: "claude-code",
			title: "Fix the basket",
			titleSetBy: "user",
			pinnedAt: AT,
			completedAt: LATER,
			lastActivityAt: LATER,
			updatedAt: LATER,
		},
	],
	[
		"threads",
		{
			id: CHILD,
			parentId: PARENT,
			rootId: PARENT,
			depth: 1,
			status: "completed",
			harness: "codex",
			title: "Read the logs",
			completedAt: LATER,
			settledAt: LATER,
			lastActivityAt: LATER,
			updatedAt: LATER,
		},
	],
	[
		"thread_events",
		{
			id: "e1",
			threadId: PARENT,
			seq: 1,
			branchId: "main",
			event: event(PARENT, 1, {
				kind: "operator_message",
				text: "Why is the total wrong?",
				mode: "queue",
				delivered: true,
			}),
		},
	],
	[
		"thread_events",
		{
			id: "e2",
			threadId: PARENT,
			seq: 2,
			branchId: "main",
			event: event(PARENT, 2, {
				kind: "agent_step",
				text: "It adds the tax twice.",
				toolCalls: [],
			}),
		},
	],
	[
		"thread_events",
		{
			id: "e3",
			threadId: CHILD,
			seq: 1,
			branchId: "main",
			event: event(CHILD, 1, {
				kind: "agent_step",
				text: "The logs agree.",
				toolCalls: [],
			}),
		},
	],
	[
		"turn_inputs",
		{
			id: "turn",
			threadId: PARENT,
			seq: 1,
			attempt: 1,
			parts: "[]",
			chars: 23,
		},
	],
	[
		"thread_messages",
		{
			id: "m1",
			rootId: PARENT,
			fromId: CHILD,
			toId: PARENT,
			type: "result",
			text: "Tax is added twice",
			state: "delivered",
			requestId: "r1",
			deliveredAt: LATER,
		},
	],
	[
		"queue_items",
		{
			id: "sent",
			threadId: PARENT,
			senderKind: "person",
			text: "Then fix it",
			state: "read",
			endedAt: LATER,
		},
	],
];

export function fillHome(db: DatabaseSync, folder: string): void {
	for (const [table, row] of usedHome(folder)) {
		const columns = Object.keys(row);
		db.prepare(
			`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
		).run(...Object.values(row));
	}
}

export type Contents = Record<
	string,
	{ columns: string[]; rows: Record<string, unknown>[] }
>;

/** Every row of every table that holds one, or only the tables and columns `of` had. */
export function contents(db: DatabaseSync, of?: Contents): Contents {
	const tables = of
		? Object.keys(of)
		: db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations' ORDER BY name",
				)
				.all()
				.map(({ name }) => String(name));
	const out: Contents = {};
	for (const table of tables) {
		const columns =
			of?.[table]?.columns ??
			db
				.prepare(`PRAGMA table_info("${table}")`)
				.all()
				.map(({ name }) => String(name));
		const list = columns.map((c) => `"${c}"`).join(", ");
		const rows = db
			.prepare(`SELECT ${list} FROM "${table}" ORDER BY rowid`)
			.all();
		if (of || rows.length > 0) out[table] = { columns, rows };
	}
	return out;
}
