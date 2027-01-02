# How the backend is built

The rules backend code in `apps/runtime` follows. The guide that ships with the library (`node_modules/effect/AGENTS.md`) says how Effect code is written; this page says how PrismaLens uses it.

## Stores and transactions

The database is reached one way: a **store** says what to run, and `Database` runs it.

| Thing | Where | What it is |
| --- | --- | --- |
| Database work | `apps/runtime/src/store/work.ts` | A value, `Read<A, E>` or `Write<A, E>`, that says which statements to run. It is not an Effect and not a promise: nothing happens until `Database` is handed it. |
| A store | `<area>/<rows>.store.ts` | One exported object named for its rows (`ThreadEvents`), each function returning database work. It holds every query its area makes on those rows, and the errors those queries can end in. It has no service, no layer and no stand-in. |
| `Database` | `apps/runtime/src/store/database.ts` | The service that runs database work: `read` and `transaction`. |
| `DatabaseError` | `apps/runtime/src/store/errors.ts` | The database could not take the work: `busy` (another writer held it past the timeout; send the same work again) or `unavailable` (PrismaLens is stopping, or the connection was closed). |

### Rules

**A query is written only in a store.** `read` and `write` from `apps/runtime/src/store/query.ts` each take one function from Prisma's typed client to the Prisma call itself, so a wrong column, a missing field or a wrong result type is a compile error, and the result is the type Prisma infers. Prisma's call is the only thing that function can return: an `async` function or a `.then` does not compile. Biome holds both sides: `store-queries-in-stores` (only a `*.store.ts` file imports that module) and `store-no-client` (a store imports only types from the Prisma client, and never `Database`, the bridge or `PrismaService`).

**A store function is named for what it means, and returns what its caller needs.** `ThreadEvents.lastSeq(threadId)`, not a `findMany` with options. Plain logic on the rows (`Work.map`) may sit in the store; a decision of the product does not.

**`db.read` runs a `Read` on a read connection.** It never waits behind a write, and sees every commit made before it started. Several statements in one read are not one snapshot.

**`db.transaction` runs work as one transaction on the one writing connection.** Every statement commits or none does. One lone statement runs without `BEGIN`. The writing connection is held from the first statement to the commit, so:

- **Inside a transaction there is only database work.** A transaction is one `Work.gen` whose `yield*` takes database work and nothing else. An Effect there is a type error (and, forced past the checker, ends the transaction with `NotDatabaseWork` before it runs). So a transaction cannot call `Database` again, cannot read a file, start a process or wait on the network, and no handle to it exists to be used after it ends.
- **Compute first, write second.** Whatever is slow happens before `db.transaction`, and its result goes in as a plain value.
- **A transaction crosses stores by joining their work.** The function that needs another store's rows written with its own yields that store's function. Nothing is passed from one to the other: there is no transaction handle to pass.

**After the commit.** The code that opens the transaction writes what follows after `yield* db.transaction(...)`. A piece of work that is joined into someone else's transaction registers `Work.afterCommit(effect)` instead: the effects run in the order registered once the commit is durable, and a transaction that rolls back drops them. A failure in one is logged and does not fail the caller, whose writes are already committed. A cache in memory that mirrors rows is changed only there.

**Live updates need no code.** Every write made through a store is noted, and reaches the UI's change stream after its transaction commits. A rolled-back write sends nothing. A write in raw SQL (`$executeRaw`) is not noted.

**A batch is one statement and one transaction.** Many rows go in one `createMany`. When a batch fails nothing of it is stored and the caller gets one error; it sends the same batch again. A store function that takes a batch therefore asks first which rows are already held.

**Errors.** A failure a caller can act on is a `Schema.TaggedError` class in the store module, named for what happened (`ThreadGone`). A store names what a broken constraint means with `Work.whenViolated("unique" | "foreignKey" | "missing", () => new TheError(...))`. `Database` adds `DatabaseError`. Anything else, including a constraint no store named, is a defect: a bug in a query is not an error to handle.

**A removed project's rows stay out of lists.** A list read through a store leaves them out and a lookup by id finds them; `Work.withRemoved(work)` lists them too.

**Tests use the real database.** `Database.layerTest` is a real SQLite file of its own, migrated, in a temp folder, with the same worker, write-ahead log and read connection as the running app; a database in memory has none of them. No store is faked. A store is tested through its functions, run by `Database`, with assertions on the rows.

### Worked example

From the write path of a run's events (`apps/runtime/src/threads/runs/`).

A read and a write, in `thread-events.store.ts` and `turn-inputs.store.ts`:

```ts
lastSeq: (threadId: string): Work.Read<number> =>
	read((db) =>
		db.threadEvent.aggregate({ where: { threadId }, _max: { seq: true } }),
	).pipe(Work.map(({ _max }) => _max.seq ?? -1)),

record: (threadId: string, input: { id: string; seq: number; /* ... */ }): Work.Write<void, ThreadGone> =>
	write((db) => db.turnInput.create({ data: { ...input, threadId } })).pipe(
		Work.map(() => undefined),
		Work.whenViolated("foreignKey", () => new ThreadGone({ threadId })),
	),
```

One transaction across three stores, in `event-append.ts` (shortened): the events, the pushes they owe and the sub-agent rows they change commit together.

```ts
export const appendBatch = (threadId: string, events: readonly CanonicalEvent[], at: Date) =>
	Work.gen(function* () {
		const held = new Set(yield* ThreadEvents.held(threadId, rows));
		// ... plain code: which rows are new, which pushes they owe
		yield* ThreadEvents.insert(threadId, fresh, at);
		for (const event of events) yield* sessions.record(event, flush);
		if (owed.length) yield* PushOutbox.owe(owed);
		return { stored, duplicates: events.length - stored.length };
	});
```

An after-commit action, in `subagent-sessions.store.ts`: the row is remembered in memory only once it is durable, so a rolled-back batch makes it again.

```ts
yield* Work.afterCommit(Effect.sync(() => remember(threadId, head)));
```

Running it, from an Effect service and from Promise code:

```ts
const db = yield* Database;
const { stored } = yield* db.transaction(appendBatch(threadId, events, at));
// the commit is durable here: tell the streams

const { stored } = await fromStore.transaction(appendBatch(threadId, events, at));
```

### Converting an area

1. List the area's queries (`prisma.` and `tx.` calls) and group them by the rows they touch.
2. For each group make `<rows>.store.ts`. Move each query into a function named for what it means: `read` for a read, `write` for a write, `Work.map` for a change of shape.
3. Turn each `$transaction(async (tx) => ...)` into one `Work.gen`. Each `tx.model.operation(...)` becomes `yield* Store.function(...)`; plain code between them stays; anything else that was awaited moves before the transaction, its result passed in, or after it.
4. A function that took `tx` as a parameter returns database work instead, and its caller yields it. A transaction converts whole: the function that opens it and every function it handed `tx` to, in one change.
5. A `catch` that tested a Prisma error code becomes `Work.whenViolated` with a named error. A hook that ran after the commit becomes code after `db.transaction`, or `Work.afterCommit`.
6. Run the work: `Database` in an Effect service, `fromStore` in Promise code. Replace the tests that faked Prisma for the moved queries with medium tests of the store on `Database.layerTest`.

### The bridge

`fromStore.read` and `fromStore.transaction` (`apps/runtime/src/store/bridge.ts`) run database work for code that is still Promise code. They reject with the store's own error, or with what Prisma threw. A service that becomes an Effect service swaps them for `Database`; the file is deleted with its last caller. `PrismaService` and its `$transaction`, which holds live updates in an `AsyncLocalStorage` until the commit, are deleted when no file outside `apps/runtime/src/store` imports them. New code uses neither.

### Measuring

`apps/runtime/scripts/store-load.ts` streams events for many threads at once while a reader pages one thread, and prints events per second, how many commits SQLite made and how long reads waited. Run it before and after a change to the write path.
