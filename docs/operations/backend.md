# How the backend is built

The rules backend code in `apps/runtime` follows. The guide that ships with the library (`node_modules/effect/AGENTS.md`) says how Effect code is written; this page says how PrismaLens uses it.

## Stores and transactions

The database is reached one way: a **store** says what to run, and `Database` runs it.

| Thing | Where | What it is |
| --- | --- | --- |
| Database work | `apps/runtime/src/store/work.ts` | A value, `Read<A, E>` or `Write<A, E>`, that says which statements to run. It is not an Effect and not a promise: nothing happens until `Database` is handed it. |
| A store | `<area>/<table>.store.ts` | One exported object named for its table (`ThreadEvents`), each function returning database work. It holds every query on that table, and the errors those queries can end in. It has no service, no layer and no stand-in. |
| `Database` | `apps/runtime/src/store/database.ts` | The service that runs database work: `read` and `transaction`. |
| `DatabaseError` | `apps/runtime/src/store/errors.ts` | The database could not take the work: `busy` (another connection held the write lock past the timeout; send the same work again) or `unavailable` (PrismaLens is stopping, or the connection was closed). |

### Rules

**One store owns a table.** Every query on a table is in the one `*.store.ts` file named for it, whichever area calls it; work that spans tables is joined outside the stores (`event-append.ts`). `node scripts/check-store-access.mjs` fails when two stores query one table.

**A statement is one Prisma call.** `read`, `write` and `writeMany` from `apps/runtime/src/store/query.ts` each take a function from Prisma's typed client to the Prisma call itself, returned as it is. A wrong column, a missing field or a wrong result type is a compile error, and the result is the type Prisma infers. An `async` function or a `.then` does not compile; a second call, a relation read off the first (`.create(...).thread()`), or the client used after the function returned is refused with `StatementRefused` before anything runs. Name each column in `data`: a spread lets a key the table does not have through the types.

**Raw SQL is for what Prisma cannot say.** A read may use `$queryRaw` with a `SELECT` or `WITH`; it hides nothing on its own, so a list leaves a removed project's rows out in its SQL. A raw write goes through `writeMany(model, ...)`, which names the model its live update is sent for; `write` has no raw SQL. `sql` and `join` from the same module build a fragment with its values bound. No statement begins or ends a transaction.

**A store function is named for what it means, and returns what its caller needs.** `ThreadEvents.lastSeq(threadId)`, not a `findMany` with options. Plain logic on the rows (`Work.map`) may sit in the store; a decision of the product does not. A store imports nothing that runs work and nothing from `node:`.

**Work waits for nothing but the database.** `Work.gen` joins pieces of work with plain code between them: `yield*` takes database work and nothing else, and the body, a `Work.map` function and `Work.succeed` take and return plain values. A promise, an Effect or unyielded work there is a type error, and forced past the checker it ends the work with `NotDatabaseWork` and rolls it back. So nothing inside a transaction can wait for a file, a program or the network; `no-sync-calls` holds the calls that would block instead.

**`db.read` runs a `Read` on a read-only connection.** It never waits for a write, sees every commit made before it started, and cannot write: the connection refuses. Several statements in one read see one state of the database, whatever commits between them.

**`db.transaction` runs work as one transaction on the one writing connection.** Every statement commits or none does, and an interrupt waits for a transaction that has started. The connection is held from the first statement to the commit, so:

- **Compute first, write second.** Whatever is slow happens before `db.transaction` and goes in as a plain value: a file read, a request, and a slow search of the database too, run with `db.read` (`subagentFacts` before `appendBatch`). What was read outside is a guess by the time the transaction runs: the transaction reads again whatever its writes must not get wrong.
- **A value read in order to write is read through `db.transaction`.** The next `seq`, a row's current state: on a read connection it can miss a write still waiting for the writing connection, which `db.transaction` queues behind.
- **A transaction crosses stores by joining their work.** The function that needs another store's rows written with its own yields that store's function. Nothing is passed from one to the other: there is no transaction handle to pass.
- **Database work starts no database work.** `Database` or `fromStore` called from inside work, or inside an open `PrismaService.$transaction`, fails at once with `NestedDatabaseCall` instead of waiting for the connection its caller holds.

**Failing.** `yield* Work.fail(error)` ends the work with an error its caller handles; the transaction rolls back. A `throw` is a bug: it rolls back too, and the caller gets a defect. A failed `yield*` throws where it stands, so `try`, `catch` and `finally` work as they do around an `await`, and a body that catches goes on in the same transaction.

**One statement alone runs without `BEGIN`.** So does one under `Work.asVoid` or `Work.whenViolated`. A write under `Work.map` gets a transaction, since a function that threw after the write would leave it committed: drop a result with `Work.asVoid`, not with `map`.

**After the commit.** The code that opens the transaction writes what follows after `yield* db.transaction(...)`. Work that is joined into someone else's transaction registers `Work.afterCommit(effect)` instead. The effects run once the commit is durable, in the order registered, and one transaction's run before those of the next to commit; a rollback drops them. A failure in one is logged, and neither undoes the write nor stops the next. They are for what is in memory, a cache or a listener, and are lost if the process stops first: whatever must happen is a row written in the transaction, which a worker reads (`PushOutbox.owe`).

**Live updates need no code.** Every write made through a store is noted, and reaches the UI's change stream after its transaction commits, in commit order. A rolled-back write sends nothing.

**A batch is one statement and one transaction.** Many rows go in one `createMany`. When a batch fails nothing of it is stored and the caller gets one error; it sends the same batch again. A function that takes a batch therefore asks first which rows are already held, and changes other rows only for the ones it newly stores.

**Errors.** A failure a caller can act on is a `Schema.TaggedError` class in the store module, named for what happened (`ThreadGone`). A store names what one statement's broken constraint means with `Work.whenViolated("unique" | "foreignKey" | "missing", () => new TheError(...), fields?)`; `fields` are the constraint's columns, for a table with two of the kind. `Database` adds `DatabaseError`. Anything else, including a constraint no store named, is a defect: a bug in a query is not an error to handle.

**A removed project's rows stay out of lists.** A list read through a store leaves them out and a lookup by id finds them; `Work.withRemoved(work)` lists them too.

**Tests use the real database.** `Database.layerTest` is a real SQLite file of its own, migrated, in a temp folder, with the same worker, write-ahead log and read connections as the running app, and a live change stream of its own; a database in memory has none of them. No store is faked. A store is tested through its functions, run by `Database`, with assertions on the rows.

Biome holds who may import what: `store-queries-in-stores` (only a `*.store.ts` file reaches `store/query`, the store's internals or its connections) and `store-no-client` (a store takes only types from the Prisma client, and never `Database`, the bridge or `PrismaService`).

### Worked example

From the write path of a run's events (`apps/runtime/src/threads/runs/`).

A read, in `thread-events.store.ts`, and a write, in `turn-inputs.store.ts`:

```ts
lastSeq: (threadId: string): Work.Read<number> =>
	read((db) =>
		db.threadEvent.aggregate({ where: { threadId }, _max: { seq: true } }),
	).pipe(Work.map(({ _max }) => _max.seq ?? -1)),

record: (threadId: string, input: { id: string; seq: number; /* ... */ }): Work.Write<void, ThreadGone> =>
	write((db) =>
		db.turnInput.create({ data: { id: input.id, threadId, seq: input.seq /* ... */ } }),
	).pipe(
		Work.whenViolated("foreignKey", () => new ThreadGone({ threadId })),
		Work.asVoid,
	),
```

One transaction across four stores, in `event-append.ts` (shortened): the events, the thread's activity stamp, the sub-agent rows they change and the pushes they owe commit together.

```ts
export const appendBatch = (threadId: string, events: readonly CanonicalEvent[], at: Date, subagents?: SubagentFacts) => {
	const rows = events.map(rowOf); // serialised before the transaction opens
	return Work.gen(function* () {
		const held = new Set(yield* ThreadEvents.held(threadId, rows));
		// ... plain code: which rows are new
		if (!fresh.size) return { stored: [], duplicates: events.length };
		yield* Threads.touch(threadId, at); // fails with ThreadGone
		yield* ThreadEvents.insert(threadId, rows.filter((_, i) => fresh.has(i)), at);
		if (subagents) yield* subagentRows(threadId, events, fresh, subagents);
		if (owed.length) yield* PushOutbox.owe(owed);
		return { stored, duplicates: events.length - stored.length };
	});
};
```

An after-commit action, in `subagent-rows.ts`: the row is remembered in memory only once it is durable, so a rolled-back batch makes it again.

```ts
yield* Work.afterCommit(Effect.sync(() => remember(threadId, head)));
```

Running it, from an Effect service and from Promise code. The slow search is read first, on a read connection:

```ts
const db = yield* Database;
const subagents = yield* db.read(subagentFacts(threadId, events));
const { stored } = yield* db.transaction(appendBatch(threadId, events, at, subagents));
// the commit is durable here: tell the streams

const subagents = await fromStore.read(subagentFacts(threadId, events));
const { stored } = await fromStore.transaction(appendBatch(threadId, events, at, subagents));
```

### Converting an area

A transaction and everything that can run inside it convert in one change: the function that opens it and every function it hands `tx` to, in whatever area they live. Store work cannot start inside a transaction that is still on `PrismaService`, so a half-converted group fails its first test with `NestedDatabaseCall`.

1. List the area's queries (`prisma.` and `tx.` calls) and group them by table. For a table that has a store, add to it; for one that has none, make `<table>.store.ts` beside the code that owns the table.
2. Move each query into a function named for what it means: `read` for a read, `write` for a write, `writeMany` for a raw write, `Work.map` for a change of shape, `Work.asVoid` for a result nobody reads.
3. Turn each `$transaction(async (tx) => ...)` into one `Work.gen`. Each `tx.model.operation(...)` becomes `yield* Store.function(...)`; plain code between them stays; anything else that was awaited moves before the transaction, its result passed in, or after it. A check the writes depend on is made again inside.
4. A function that took `tx` as a parameter returns database work instead, and its caller yields it.
5. A `catch` that tested a Prisma error code becomes `Work.whenViolated` with a named error. A hook that ran after the commit becomes code after `db.transaction`, or `Work.afterCommit`.
6. Run the work: `Database` in an Effect service, `fromStore` in Promise code. Replace the tests that faked Prisma for the moved queries with medium tests of the store on `Database.layerTest`.
7. Delete from `tools/lint/store-prisma-callers.json` each file that no longer imports the Prisma client. The list only shrinks: `check-store-access.mjs` fails on a file added to it and on an entry that is no longer needed.

A query not yet converted runs on the writing connection in the order it was sent, as it always has: only a read through a store runs on a read connection.

### The bridge

`fromStore.read` and `fromStore.transaction` (`apps/runtime/src/store/bridge.ts`) run database work for code that is still Promise code. They reject with the store's own error, or with what Prisma threw, as code on Prisma saw it. A service that becomes an Effect service swaps them for `Database`; the file is deleted with its last caller. `PrismaService` and its `$transaction`, which holds live updates in an `AsyncLocalStorage` until the commit, are deleted when `tools/lint/store-prisma-callers.json` is empty. New code uses neither.

### Measuring

`apps/runtime/scripts/store-load.ts` writes events for many threads at once while a reader pages one thread, and prints events per second, how many commits SQLite made, how long a transaction held the writing connection and how long reads waited. `--stream` sends them through a run's own batcher, as an agent's output arrives; without it each batch is a call of its own. Run it before and after a change to the write path.
