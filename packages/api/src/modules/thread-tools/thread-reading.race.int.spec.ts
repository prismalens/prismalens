// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reading a linked thread while something else is writing, on a real database: a message that
 * reopens it mid-read, and another connection that holds the write lock.
 */
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig } from "@prismalens/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 36 ms; 3x, rounded up to the second, at least 5 s (#1154)

await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-race-")),
	);
	process.env.PRISMALENS_HOME = path.join(root, "d");
});

import { isFailure } from "@prismalens/integrations/harness";

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { ThreadStatusService } = await import(
	"../threads/thread-status.service.js"
);
const { InsideCallers } = await import("./inside-callers.service.js");
const { ThreadFacts } = await import("./thread-facts.service.js");
const { ThreadReading } = await import("./thread-reading.service.js");

const ANSWER = "The pool config caps at ten";

let prisma: InstanceType<typeof PrismaService>;
let caller: string;
let target: string;

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import(
		"@prismalens/database/migrator"
	);
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
}, 60_000);

afterAll(async () => {
	await prisma.$disconnect();
});

/** A running thread and the finished chat it started, with the chat's answer stored. */
beforeEach(async () => {
	const data = { kind: "chat", harness: "claude-code" };
	caller = (
		await prisma.investigation.create({ data: { ...data, status: "running" } })
	).id;
	target = (
		await prisma.investigation.create({
			data: { ...data, status: "completed", parentId: caller },
		})
	).id;
	await prisma.investigationEvent.create({
		data: {
			investigationId: target,
			seq: 0,
			branchId: "run",
			event: JSON.stringify({
				kind: "agent_step",
				runId: target,
				branchId: "run",
				path: [],
				seq: 0,
				text: ANSWER,
				toolCalls: [],
			}),
		},
	});
});

/**
 * `client`, except that the first read to return the target's row is followed at once
 * by the row turning `running`, as when a message wakes the thread.
 */
function reopening<T extends object>(client: T, seen: string[]): T {
	return new Proxy(client, {
		get(real, key) {
			const value = Reflect.get(real, key, real) as unknown;
			if (key === "$transaction")
				return (work: (tx: object) => unknown, options?: object) =>
					(value as (w: unknown, o?: object) => unknown)(
						(tx: object) => work(reopening(tx, seen)),
						options,
					);
			if (key !== "investigation")
				return typeof value === "function" ? value.bind(real) : value;
			const rows = value as typeof prisma.investigation;
			return new Proxy(rows, {
				get(delegate, method) {
					const run = Reflect.get(delegate, method) as (
						args: unknown,
					) => Promise<unknown>;
					if (!String(method).startsWith("find")) return run;
					return async (args: unknown) => {
						const result = await run(args);
						const row = [result]
							.flat()
							.find((r) => (r as { id?: string } | null)?.id === target);
						if (row && !seen.length) {
							seen.push((row as { status: string }).status);
							await rows.update({
								where: { id: target },
								data: { status: "running" },
							});
						}
						return result;
					};
				},
			});
		},
	});
}

const callers = (db: unknown) =>
	new InsideCallers(db as never, {} as never, {} as never);

/** What the caller's `pl_thread_read` of the target answers. */
async function read(db: unknown): Promise<string> {
	const facts = new ThreadFacts(
		db as never,
		new ThreadStatusService(db as never, {} as never),
		{ settledOf: async () => new Set() } as never,
	);
	const out = await new ThreadReading(
		db as never,
		facts,
		{} as never,
		{} as never,
	).read(callers(db).of(caller), {
		thread: target,
		view: "result",
		maxChars: 8_000,
	});
	if (isFailure(out)) throw new Error(out.failure.message);
	return String(out.value);
}

const NO_ANSWER =
	"No answer yet. `messages` and `activity` show what it did so far.";
/** The status a read says, with what follows its head. */
const told = (text: string) => ({
	status: text.split("\n")[0]?.match(/ · (\w+) since /)?.[1],
	answer: text.slice(text.indexOf("\n\n") + 2),
});

const statusNow = async () =>
	(await prisma.investigation.findUniqueOrThrow({ where: { id: target } }))
		.status;

describe("reading a linked thread that is reopened during the read", () => {
	it("reads the finished thread with its answer when nothing reopens it", async () => {
		expect(told(await read(prisma))).toEqual({
			status: "done",
			answer: ANSWER,
		});
	});

	it("reads it as working with no answer, never an answer under a running status", async () => {
		const seen: string[] = [];

		const out = await read(reopening(prisma, seen));

		expect(seen).toEqual(["completed"]);
		expect(await statusNow()).toBe("running");
		expect(told(out)).toEqual({ status: "working", answer: NO_ANSWER });
	});
});

/** The database package's own SQLite driver, for a connection apart from the app's. */
function connect(): {
	exec: (sql: string) => void;
	pragma: (sql: string) => unknown;
	close: () => void;
} {
	const fromDatabase = createRequire(
		join(
			realpathSync(
				fileURLToPath(
					new URL(
						"../../../node_modules/@prismalens/database",
						import.meta.url,
					),
				),
			),
			"package.json",
		),
	);
	const Database = createRequire(
		fromDatabase.resolve("@prisma/adapter-better-sqlite3"),
	)("better-sqlite3");
	return new Database(getConfig().PRISMALENS_DB_URL.replace(/^file:/, ""));
}

/** Runs `work` while another connection holds the database's write lock. */
async function whileLocked<T>(work: () => Promise<T>): Promise<T> {
	const holder = connect();
	try {
		holder.exec("BEGIN IMMEDIATE");
		const second = connect();
		try {
			second.pragma("busy_timeout = 0");
			expect(() => second.exec("BEGIN IMMEDIATE")).toThrow(
				expect.objectContaining({ code: "SQLITE_BUSY" }),
			);
		} finally {
			second.close();
		}
		return await work();
	} finally {
		// Closing rolls the open transaction back and frees the lock.
		holder.close();
	}
}

const setStatus = (status: string) =>
	prisma.investigation.update({ where: { id: target }, data: { status } });

// A transaction that waits for the lock gives up only after the whole busy timeout.
describe(
	"reading a linked thread while another connection holds the write lock",
	{ timeout: 90_000 },
	() => {
		it.each(["running", "completed"])(
			"canRead is true for a %s thread",
			async (status) => {
				await setStatus(status);

				const allowed = await whileLocked(() =>
					callers(prisma).canRead(caller, target),
				);

				expect(allowed).toBe(true);
			},
		);

		it("a running thread is read, with its status and no answer", async () => {
			await setStatus("running");

			const out = await whileLocked(() => read(prisma));

			expect(told(out)).toEqual({ status: "working", answer: NO_ANSWER });
		});
	},
);
