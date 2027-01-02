// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, layer } from "@effect/vitest";
import Database_ from "better-sqlite3";
import { Cause, Effect, Exit, Layer, Schema } from "effect";
import type { LiveChange } from "@prismalens/wire";
import { vi } from "vitest";
import { liveChanges } from "../transport/live/live-changes.js";
import { Database } from "./database.js";
import { DatabaseClients } from "./internal/clients.js";
import { read, write } from "./query.js";
import * as Work from "./work.js";

// Each block migrates a database of its own first, which a loaded machine takes a while over.
const SETUP = { timeout: "120 seconds" } as const;
vi.setConfig({ testTimeout: 20_000 });

class Refused extends Schema.TaggedError<Refused>()("Refused", {
	why: Schema.String,
}) {}
class ThreadMissing extends Schema.TaggedError<ThreadMissing>()("ThreadMissing", {}) {}

/** The statements these tests need, written as a store writes them. */
const Threads = {
	add: (title: string) =>
		write((db) => db.thread.create({ data: { status: "running", harness: "opencode", title } })).pipe(
			Work.map((row) => row.id),
		),
	titles: read((db) => db.thread.findMany({ select: { title: true }, orderBy: { title: "asc" } })).pipe(
		Work.map((rows) => rows.map((r) => r.title)),
	),
	titleOf: (id: string) =>
		read((db) => db.thread.findUnique({ where: { id }, select: { title: true } })).pipe(
			Work.map((row) => row?.title ?? null),
		),
	rename: (id: string, title: string) =>
		write((db) => db.thread.update({ where: { id }, data: { title } })).pipe(Work.map(() => undefined)),
	input: (threadId: string, id: string) =>
		write((db) => db.turnInput.create({ data: { id, threadId, seq: 1, attempt: 1, parts: "[]", chars: 0 } })).pipe(
			Work.map(() => undefined),
		),
};

/** The next frame the live change stream sends, asked for before the writes it should carry. */
function nextChange(): Promise<LiveChange> {
	const stop = new AbortController();
	const frames = liveChanges.subscribe(stop.signal);
	return frames.next().then(({ value }) => {
		stop.abort();
		return value as LiveChange;
	});
}

// First in the file: the change stream gathers writes for a moment, so an earlier test's write would share the frame.
layer(Database.layerTest, SETUP)("Database live updates", (it) => {
	it.effect("sends a live update for a committed write and none for one that rolled back", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const change = nextChange();
			let rolledBack = "";

			yield* db
				.transaction(
					Work.gen(function* () {
						rolledBack = yield* Threads.add("never sent");
						return yield* Work.fail(new Refused({ why: "roll back" }));
					}),
				)
				.pipe(Effect.flip);
			const committed = yield* db.transaction(Threads.add("sent"));

			const { topics, scope } = yield* Effect.promise(() => change);
			expect(rolledBack).not.toBe("");
			expect({ topics, scope }).toEqual({ topics: ["threadRuns"], scope: [committed] });
		}),
	);
});

layer(Database.layerTest, SETUP)("Database", (it) => {
	it.effect("commits every statement of a transaction, and a read then sees them", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const ids = yield* db.transaction(
				Work.gen(function* () {
					const first = yield* Threads.add("commit a");
					const second = yield* Threads.add("commit b");
					yield* Threads.rename(second, "commit c");
					return [first, second];
				}),
			);

			expect(yield* db.read(Threads.titleOf(ids[0] as string))).toBe("commit a");
			expect(yield* db.read(Threads.titleOf(ids[1] as string))).toBe("commit c");
		}),
	);

	it.effect("rolls back every statement of a transaction that fails, and fails with the work's own error", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			let made = "";

			const failure = yield* db
				.transaction(
					Work.gen(function* () {
						made = yield* Threads.add("rolled back");
						return yield* Work.fail(new Refused({ why: "after the write" }));
					}),
				)
				.pipe(Effect.flip);

			expect(failure).toEqual(new Refused({ why: "after the write" }));
			expect(yield* db.read(Threads.titleOf(made))).toBe(null);
		}),
	);

	it.effect("completes a read while a write transaction is open, showing only what is committed", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { client } = yield* DatabaseClients;
			const before = yield* db.read(Threads.titles);
			let release = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let open = Promise.resolve();
			yield* Effect.promise(
				() =>
					new Promise<void>((opened) => {
						open = client.$transaction(async (tx) => {
							await tx.thread.create({ data: { status: "running", harness: "opencode", title: "uncommitted" } });
							opened();
							await held;
						});
					}),
			);

			const during = yield* db.read(Threads.titles);

			release();
			yield* Effect.promise(() => open);
			expect(during).toEqual(before);
			expect(yield* db.read(Threads.titles)).toEqual([...before, "uncommitted"].sort());
		}),
	);

	it.effect("refuses at once, with a named defect, a call on the database put inside a transaction", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			let made = "";
			// @ts-expect-error An Effect is not database work: only a store's Read or Write can be yielded in it.
			const nested = Work.gen(function* () {
				made = yield* Threads.add("nested");
				yield* db.read(Threads.titles);
			});

			const exit = yield* Effect.exit(db.transaction(nested as Work.Write<void>));

			expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toEqual(new Work.NotDatabaseWork());
			expect(yield* db.read(Threads.titleOf(made))).toBe(null);
		}),
	);

	it.effect("refuses a query on a transaction that has ended", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			let kept: { thread: { count(): PromiseLike<number> } } | undefined;

			yield* db.transaction(
				Work.gen(function* () {
					yield* Threads.add("ended");
					yield* read((inside) => {
						kept = inside;
						return inside.thread.count();
					});
				}),
			);

			const late = yield* Effect.promise(() => Promise.resolve(kept?.thread.count()).then(String, (e: Error) => e.message));
			expect(late).toContain("Transaction already closed");
		}),
	);

	it.effect("runs after-commit actions in the order registered, once the writes are committed", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const seen: Array<[string, string | null]> = [];
			let id = "";
			const look = (label: string) =>
				Effect.suspend(() => db.read(Threads.titleOf(id))).pipe(
					Effect.map((title) => void seen.push([label, title])),
					Effect.orDie,
				);

			yield* db.transaction(
				Work.gen(function* () {
					yield* Work.afterCommit(look("first"));
					id = yield* Threads.add("after commit");
					yield* Work.afterCommit(look("second"));
				}),
			);

			expect(seen).toEqual([
				["first", "after commit"],
				["second", "after commit"],
			]);
		}),
	);

	it.effect("runs no after-commit action of a transaction that rolled back", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const ran: string[] = [];

			yield* db
				.transaction(
					Work.gen(function* () {
						yield* Threads.add("rolled back action");
						yield* Work.afterCommit(Effect.sync(() => void ran.push("ran")));
						return yield* Work.fail(new Refused({ why: "roll back" }));
					}),
				)
				.pipe(Effect.flip);

			expect(ran).toEqual([]);
		}),
	);

	it.effect("fails with the error a store names for a broken constraint, and stores nothing", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const failure = yield* db
				.transaction(
					Work.gen(function* () {
						yield* Threads.add("beside a broken constraint");
						yield* Threads.input("no-such-thread", "input-named").pipe(
							Work.whenViolated("foreignKey", () => new ThreadMissing()),
						);
					}),
				)
				.pipe(Effect.flip);

			expect(failure).toEqual(new ThreadMissing());
			expect(yield* db.read(Threads.titles)).not.toContain("beside a broken constraint");
		}),
	);

	it.effect("treats a broken constraint no store named as a defect carrying Prisma's own error", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const exit = yield* Effect.exit(db.transaction(Threads.input("no-such-thread", "input-unnamed")));

			const defect = Exit.isFailure(exit) && Cause.hasDies(exit.cause) ? Cause.squash(exit.cause) : undefined;
			expect((defect as { code?: string } | undefined)?.code).toBe("P2003");
		}),
	);

	it.effect("keeps a removed project's threads out of a list, finds one by id, and lists them when asked to", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* db.transaction(
				Work.gen(function* () {
					const repository = yield* write((inside) =>
						inside.repository.create({
							data: {
								fullName: "someone/removed",
								url: "https://example.com/someone/removed",
								removedAt: new Date(0),
							},
						}),
					);
					const thread = yield* write((inside) =>
						inside.thread.create({
							data: { status: "completed", harness: "opencode", title: "of a removed project", repositoryId: repository.id },
						}),
					);
					return thread.id;
				}),
			);

			expect(yield* db.read(Threads.titles)).not.toContain("of a removed project");
			expect(yield* db.read(Threads.titleOf(id))).toBe("of a removed project");
			expect(yield* db.read(Work.withRemoved(Threads.titles))).toContain("of a removed project");
		}),
	);
});

const impatient = Database.layerWithoutClients.pipe(Layer.provideMerge(DatabaseClients.layerTest(200)));

layer(impatient, SETUP)("Database beside another writer", (it) => {
	it.effect("fails busy when another connection holds the write lock past the timeout, and takes the same work once it is free", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { client } = yield* DatabaseClients;
			const [{ file }] = (yield* Effect.promise(() => client.$queryRaw`PRAGMA database_list`)) as [{ file: string }];
			const other = new Database_(file, { timeout: 0 });
			const two = Work.gen(function* () {
				const id = yield* Threads.add("behind a lock");
				yield* Threads.rename(id, "behind a lock, renamed");
				return id;
			});
			other.exec("BEGIN IMMEDIATE");

			const lone = yield* db.transaction(Threads.add("behind a lock")).pipe(Effect.flip);
			const several = yield* db.transaction(two).pipe(Effect.flip);
			other.exec("COMMIT");
			other.close();

			expect([lone._tag, lone.reason]).toEqual(["DatabaseError", "busy"]);
			expect([several._tag, several.reason]).toEqual(["DatabaseError", "busy"]);
			const id = yield* db.transaction(two);
			expect(yield* db.read(Threads.titleOf(id))).toBe("behind a lock, renamed");
		}),
	);
});
