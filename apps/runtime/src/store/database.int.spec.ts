// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, layer } from "@effect/vitest";
import Database_ from "better-sqlite3";
import { Cause, Effect, Exit, Fiber, Layer, Schema } from "effect";
import type { LiveChange } from "@prismalens/wire";
import { vi } from "vitest";
import type { LiveChanges } from "../transport/live/live-changes.js";
import { Database } from "./database.js";
import { DatabaseClients } from "./internal/clients.js";
import { read, write, writeMany } from "./query.js";
import * as Work from "./work.js";

// Each block migrates a database of its own first, which a loaded machine takes a while over.
const SETUP = { timeout: "120 seconds" } as const;
vi.setConfig({ testTimeout: 20_000 });

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()("Refused", {
	why: Schema.String,
}) {}
class ThreadMissing extends Schema.TaggedError<ThreadMissing, { readonly brand: unique symbol }>()(
	"ThreadMissing",
	{},
) {}
class KeyTaken extends Schema.TaggedError<KeyTaken, { readonly brand: unique symbol }>()("KeyTaken", {}) {}

const thread = (title: string) => ({ status: "running", harness: "opencode", title });

/** The statements these tests need, written as a store writes them. */
const Threads = {
	add: (title: string) => write((db) => db.thread.create({ data: thread(title) })).pipe(Work.map((row) => row.id)),
	titles: read((db) => db.thread.findMany({ select: { title: true }, orderBy: { title: "asc" } })).pipe(
		Work.map((rows) => rows.map((r) => r.title)),
	),
	titleOf: (id: string) =>
		read((db) => db.thread.findUnique({ where: { id }, select: { title: true } })).pipe(
			Work.map((row) => row?.title ?? null),
		),
	rename: (id: string, title: string) =>
		write((db) => db.thread.update({ where: { id }, data: { title } })).pipe(Work.asVoid),
	input: (threadId: string, id: string) =>
		write((db) => db.turnInput.create({ data: { id, threadId, seq: 1, attempt: 1, parts: "[]", chars: 0 } })).pipe(
			Work.asVoid,
		),
	event: (threadId: string, id: string, seq: number) =>
		write((db) => db.threadEvent.create({ data: { id, threadId, seq, branchId: "main", event: "{}" } })).pipe(
			Work.whenViolated("unique", () => new KeyTaken(), ["threadId", "branchId", "seq"]),
			Work.asVoid,
		),
};

/** The next frame a live change stream sends, asked for before the writes it should carry. */
function nextChange(changes: LiveChanges): Promise<LiveChange> {
	const stop = new AbortController();
	const frames = changes.subscribe(stop.signal);
	return frames.next().then(({ value }) => {
		stop.abort();
		return value as LiveChange;
	});
}

/** What the effect died of, or undefined when it did not die. */
const defectOf = (exit: Exit.Exit<unknown, unknown>): unknown =>
	Exit.isFailure(exit) && Cause.hasDies(exit.cause) ? Cause.squash(exit.cause) : undefined;

/** A promise and the function that settles it. */
function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

/** Uses a client a statement kept after it ended; what that threw, or "ran". */
function useLate(kept: { thread: { count(): unknown } } | undefined): unknown {
	try {
		kept?.thread.count();
		return "ran";
	} catch (error) {
		return error;
	}
}

// Work whose body catches: written here, where it is plain code and not Effect code.
const caught = Work.gen(function* () {
	const trail: string[] = [];
	try {
		yield* Threads.input("no-such-thread", "caught").pipe(
			Work.whenViolated("foreignKey", () => new ThreadMissing()),
		);
	} catch (error) {
		trail.push(error instanceof ThreadMissing ? "caught ThreadMissing" : "caught something else");
	} finally {
		trail.push("finally");
	}
	yield* Threads.add("after a caught failure");
	return trail;
});

layer(Database.layerTest, SETUP)("Database live updates", (it) => {
	it.effect("sends a live update for a committed write and none for one that rolled back", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { changes } = yield* DatabaseClients;
			const change = nextChange(changes);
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

layer(Database.layerTest, SETUP)("Database live updates for raw SQL", (it) => {
	it.effect("sends a live update for the model a raw write names, once it is committed", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { changes } = yield* DatabaseClients;
			const id = yield* db.transaction(Threads.add("before a raw write"));
			// The window the stream gathers writes in: the insert's frame is sent before the raw write's is asked for.
			yield* Effect.promise(() => nextChange(changes));
			const change = nextChange(changes);

			const written = yield* db.transaction(
				writeMany("Thread", (raw) => raw.$executeRaw`UPDATE threads SET title = 'after a raw write' WHERE id = ${id}`),
			);

			const { topics } = yield* Effect.promise(() => change);
			expect(written).toBe(1);
			expect(topics).toEqual(["threadRuns"]);
			expect(yield* db.read(Threads.titleOf(id))).toBe("after a raw write");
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

	it.effect("rolls back a single write whose mapper throws", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const broken = write((inside) => inside.thread.create({ data: thread("mapper threw") })).pipe(
				Work.map(() => {
					throw new Error("mapper failed");
				}),
			);

			const exit = yield* Effect.exit(db.transaction(broken));

			expect(defectOf(exit)).toEqual(new Error("mapper failed"));
			expect(yield* db.read(Threads.titles)).not.toContain("mapper threw");
		}),
	);

	it.effect("completes a read while a write transaction is open, showing only what is committed", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { writer } = yield* DatabaseClients;
			const before = yield* db.read(Threads.titles);
			const held = gate();
			let open = Promise.resolve();
			yield* Effect.promise(
				() =>
					new Promise<void>((opened) => {
						open = writer.$transaction(async (tx) => {
							await tx.thread.create({ data: thread("uncommitted") });
							opened();
							await held.opened;
						});
					}),
			);

			const during = yield* db.read(Threads.titles);

			held.open();
			yield* Effect.promise(() => open);
			expect(during).toEqual(before);
			expect(yield* db.read(Threads.titles)).toEqual([...before, "uncommitted"].sort());
		}),
	);

	it.effect("reads several statements as one state of the database, whatever commits between them", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const order: string[] = [];
			const first = gate();
			// Long enough for the write to commit before the second read is sent.
			const pause = read(
				(inside) =>
					inside.$queryRaw`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT count(*) AS n FROM c`,
			);
			const twice = Work.gen(function* () {
				const before = yield* Threads.titles;
				order.push("first read");
				first.open();
				yield* pause;
				order.push("second read");
				const after = yield* Threads.titles;
				return { before, after };
			});
			const between = Effect.promise(() => first.opened).pipe(
				Effect.andThen(db.transaction(Threads.add("lands between two reads"))),
				Effect.andThen(Effect.sync(() => void order.push("commit"))),
			);

			const [{ before, after }] = yield* Effect.all([db.read(twice), between], { concurrency: 2 });

			expect(order).toEqual(["first read", "commit", "second read"]);
			expect(after).toEqual(before);
			expect(yield* db.read(Threads.titles)).toContain("lands between two reads");
		}),
	);

	it.effect("refuses a write made through a read, by its words or by the read-only connection, and changes nothing", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* db.transaction(Threads.add("kept title"));

			const byWords = yield* Effect.exit(
				db.read(read((inside) => inside.$queryRaw`UPDATE threads SET title = 'changed' WHERE id = ${id} RETURNING id`)),
			);
			const byConnection = yield* Effect.exit(
				db.read(
					read(
						(inside) =>
							inside.$queryRaw`WITH one AS (SELECT 1) UPDATE threads SET title = 'changed' WHERE id = ${id} RETURNING id`,
					),
				),
			);

			expect(defectOf(byWords)).toEqual(new Work.StatementRefused("Raw SQL in a read starts with SELECT or WITH"));
			expect(String((defectOf(byConnection) as Error | undefined)?.message)).toContain("readonly database");
			expect(yield* db.read(Threads.titleOf(id))).toBe("kept title");
		}),
	);

	it.effect("refuses at once, with a named defect, an Effect put inside a transaction, and rolls it back", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			let made = "";
			// @ts-expect-error An Effect is not database work: only a store's Read or Write can be yielded in it.
			const nested = Work.gen(function* () {
				made = yield* Threads.add("nested");
				yield* db.read(Threads.titles);
			});

			const exit = yield* Effect.exit(db.transaction(nested as Work.Write<void>));

			expect(defectOf(exit)).toEqual(new Work.NotDatabaseWork());
			expect(yield* db.read(Threads.titleOf(made))).toBe(null);
		}),
	);

	it.effect("refuses a promise from a mapper, from a body or as a value, and rolls each transaction back", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			// @ts-expect-error An async mapper returns a promise, and waiting for it would hold the transaction open.
			const mapper = Threads.add("async mapper").pipe(Work.map(async (id) => id));
			// @ts-expect-error A body returns a plain value, not a promise.
			const body = Work.gen(function* () {
				yield* Threads.add("async body");
				return Promise.resolve("later");
			});
			// @ts-expect-error A promise is not a plain value.
			const later = Work.succeed(Promise.resolve("later"));
			const value = Work.gen(function* () {
				yield* Threads.add("async value");
				yield* later;
			});

			const exits = yield* Effect.all(
				[mapper, body, value].map((work) => Effect.exit(db.transaction(work as Work.Write<unknown>))),
			);

			expect(exits.map(defectOf)).toEqual([
				new Work.NotDatabaseWork(),
				new Work.NotDatabaseWork(),
				new Work.NotDatabaseWork(),
			]);
			const titles = yield* db.read(Threads.titles);
			expect(titles.filter((title) => title?.startsWith("async "))).toEqual([]);
		}),
	);

	it.effect("refuses a statement that makes a second Prisma call, and runs neither", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const two = write((inside) => {
				void inside.thread.create({ data: thread("not returned") });
				return inside.thread.create({ data: thread("returned") });
			});

			const exit = yield* Effect.exit(db.transaction(two));

			expect(defectOf(exit)).toEqual(new Work.StatementRefused("A statement makes one Prisma call and returns it as it is"));
			const titles = yield* db.read(Threads.titles);
			expect(titles.filter((title) => title?.endsWith("returned"))).toEqual([]);
		}),
	);

	it.effect("refuses a statement that reads a relation off its write, and does not run the write", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const chained = write((inside) => inside.thread.create({ data: thread("chained") }).events());

			const exit = yield* Effect.exit(db.transaction(chained));

			expect(defectOf(exit)).toEqual(new Work.StatementRefused("A statement makes one Prisma call and returns it as it is"));
			expect(yield* db.read(Threads.titles)).not.toContain("chained");
		}),
	);

	it.effect("refuses a statement's client once the statement has ended, alone or in a transaction", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const kept: Array<{ thread: { count(): unknown } }> = [];
			const keeping = read((inside) => {
				kept.push(inside);
				return inside.thread.count();
			});

			yield* db.read(keeping);
			yield* db.transaction(
				Work.gen(function* () {
					yield* Threads.add("ended");
					yield* keeping;
				}),
			);

			expect(kept.map(useLate)).toEqual([
				new Work.StatementRefused("A statement's client was used after the statement ended"),
				new Work.StatementRefused("A statement's client was used after the statement ended"),
			]);
		}),
	);

	it.effect("refuses raw SQL that ends the transaction, and rolls the transaction back", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const exit = yield* Effect.exit(
				db.transaction(
					Work.gen(function* () {
						yield* Threads.add("before a raw commit");
						yield* writeMany("Thread", (raw) => raw.$executeRaw`COMMIT`);
						return yield* Work.fail(new Refused({ why: "never reached" }));
					}),
				),
			);

			expect(defectOf(exit)).toEqual(new Work.StatementRefused("A statement cannot begin or end a transaction"));
			expect(yield* db.read(Threads.titles)).not.toContain("before a raw commit");
		}),
	);

	it.effect("throws a failed piece of work where it is yielded: a body that catches it goes on and commits", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const trail = yield* db.transaction(caught);

			expect(trail).toEqual(["caught ThreadMissing", "finally"]);
			expect(yield* db.read(Threads.titles)).toContain("after a caught failure");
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

	it.effect("runs one transaction's after-commit actions before those of the next to commit, however long they take", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const order: string[] = [];
			const slow = new Promise<void>((resolve) => setTimeout(resolve, 100));
			const first = db.transaction(
				Work.gen(function* () {
					yield* Threads.add("commits first");
					yield* Work.afterCommit(
						Effect.promise(() => slow).pipe(Effect.andThen(Effect.sync(() => void order.push("first")))),
					);
				}),
			);
			const second = db.transaction(
				Work.gen(function* () {
					yield* Threads.add("commits second");
					yield* Work.afterCommit(Effect.sync(() => void order.push("second")));
				}),
			);

			yield* Effect.all([first, second], { concurrency: 2 });

			expect(order).toEqual(["first", "second"]);
		}),
	);

	it.effect("keeps the write and runs the next action when an after-commit action fails", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const ran: string[] = [];

			const id = yield* db.transaction(
				Work.gen(function* () {
					const made = yield* Threads.add("its action failed");
					yield* Work.afterCommit(Effect.die(new Error("action broke")));
					yield* Work.afterCommit(Effect.sync(() => void ran.push("next")));
					return made;
				}),
			);

			expect(ran).toEqual(["next"]);
			expect(yield* db.read(Threads.titleOf(id))).toBe("its action failed");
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

	it.effect("makes an interrupt wait for a transaction that has started, which then commits whole", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const { writer } = yield* DatabaseClients;
			const order: string[] = [];
			const held = gate();
			let open = Promise.resolve();
			yield* Effect.promise(
				() =>
					new Promise<void>((opened) => {
						open = writer.$transaction(async (tx) => {
							await tx.thread.count();
							opened();
							await held.opened;
						});
					}),
			);
			const waiting = yield* Effect.forkChild(db.transaction(Threads.add("its caller was interrupted")));
			// A turn of the loop: the transaction is now waiting for the writing connection.
			yield* Effect.promise(() => new Promise((turn) => setImmediate(turn)));
			const interrupt = yield* Effect.forkChild(
				Fiber.interrupt(waiting).pipe(Effect.andThen(Effect.sync(() => void order.push("interrupt returned")))),
			);
			yield* Effect.promise(() => new Promise((turn) => setImmediate(turn)));

			order.push("writer freed");
			held.open();
			yield* Effect.promise(() => open);
			yield* Fiber.join(interrupt);

			expect(order).toEqual(["writer freed", "interrupt returned"]);
			expect(yield* db.read(Threads.titles)).toContain("its caller was interrupted");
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

	it.effect("names a broken constraint only when it is the one on the columns given", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const threadId = yield* db.transaction(Threads.add("holds two events"));
			yield* db.transaction(Threads.event(threadId, "event-one", 1));

			const sameKey = yield* Effect.exit(db.transaction(Threads.event(threadId, "event-two", 1)));
			const sameId = yield* Effect.exit(db.transaction(Threads.event(threadId, "event-one", 2)));

			expect(Exit.isFailure(sameKey) && Cause.squash(sameKey.cause)).toEqual(new KeyTaken());
			expect((defectOf(sameId) as { code?: string } | undefined)?.code).toBe("P2002");
		}),
	);

	it.effect("treats a broken constraint no store named as a defect carrying Prisma's own error", () =>
		Effect.gen(function* () {
			const db = yield* Database;

			const exit = yield* Effect.exit(db.transaction(Threads.input("no-such-thread", "input-unnamed")));

			expect((defectOf(exit) as { code?: string } | undefined)?.code).toBe("P2003");
		}),
	);

	it.effect("refuses, where it is written, a constraint named for more than one statement", () =>
		Effect.gen(function* () {
			const several = Work.gen(function* () {
				yield* Threads.add("one");
				yield* Threads.add("two");
			});

			const exit = yield* Effect.exit(
				Effect.sync(() => several.pipe(Work.whenViolated("unique", () => new KeyTaken()))),
			);

			expect(defectOf(exit)).toEqual(new Work.StatementRefused("whenViolated names the constraint of one statement"));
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
					const made = yield* write((inside) =>
						inside.thread.create({
							data: { status: "completed", harness: "opencode", title: "of a removed project", repositoryId: repository.id },
						}),
					);
					return made.id;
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
			const { writer } = yield* DatabaseClients;
			const [{ file }] = (yield* Effect.promise(() => writer.$queryRaw`PRAGMA database_list`)) as [{ file: string }];
			const other = new Database_(file, { timeout: 0 });
			const one = write((inside) => inside.thread.create({ data: thread("behind a lock, alone") }));
			const two = Work.gen(function* () {
				const id = yield* Threads.add("behind a lock");
				yield* Threads.rename(id, "behind a lock, renamed");
				return id;
			});
			other.exec("BEGIN IMMEDIATE");

			const lone = yield* db.transaction(one).pipe(Effect.flip);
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
