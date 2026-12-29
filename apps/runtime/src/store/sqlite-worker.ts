// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { performance } from "node:perf_hooks";
import { parentPort, workerData } from "node:worker_threads";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import {
	DriverAdapterError,
	type SqlDriverAdapter,
	type Transaction,
} from "@prisma/driver-adapter-utils";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type {
	Command,
	Reply,
	Request,
	SqliteOptions,
} from "./sqlite-worker-protocol.js";

const port = parentPort;
if (!port) throw new Error("SQLite worker requires a parent port");

let adapter: SqlDriverAdapter;
let nextTransaction = 0;
// A transaction owns the SQLite connection until its commit or rollback has finished.
const access = Semaphore.makeUnsafe(1);
const transactions = new Map<number, Transaction>();

const alone = <T>(work: () => Promise<T>): Promise<T> =>
	Effect.runPromise(access.withPermit(Effect.promise(work)));

function transaction(id: number): Transaction {
	const item = transactions.get(id);
	if (!item) throw new Error("SQLite transaction has already ended");
	return item;
}

/**
 * A deferred BEGIN that reads, then writes, gets SQLITE_BUSY at once when another process holds
 * the write lock: SQLite runs no busy handler on that upgrade. IMMEDIATE waits up to the timeout (#1417).
 */
async function begin(
	isolationLevel: Parameters<SqlDriverAdapter["startTransaction"]>[0],
): Promise<Transaction> {
	if ((workerData as SqliteOptions).readonly)
		return adapter.startTransaction(isolationLevel);
	if (isolationLevel && isolationLevel !== "SERIALIZABLE")
		throw new DriverAdapterError({
			kind: "InvalidIsolationLevel",
			level: isolationLevel,
		});
	const raw = (sql: string) =>
		adapter.executeRaw({ sql, args: [], argTypes: [] }).then(() => undefined);
	await raw("BEGIN IMMEDIATE");
	// Prisma sends COMMIT or ROLLBACK itself (usePhantomQuery false), as the adapter's own transaction expects.
	return {
		provider: adapter.provider,
		adapterName: adapter.adapterName,
		options: { usePhantomQuery: false },
		queryRaw: (query) => adapter.queryRaw(query),
		executeRaw: (query) => adapter.executeRaw(query),
		commit: async () => {},
		rollback: async () => {},
		createSavepoint: (name) => raw(`SAVEPOINT ${name}`),
		rollbackToSavepoint: (name) => raw(`ROLLBACK TO ${name}`),
		releaseSavepoint: (name) => raw(`RELEASE SAVEPOINT ${name}`),
	};
}

async function execute(
	command: Command,
	timing: { ran?: number },
): Promise<unknown> {
	switch (command.kind) {
		case "connect": {
			const options = workerData as SqliteOptions;
			adapter = await new PrismaBetterSqlite3(options).connect();
			if (!options.readonly) {
				await adapter.queryRaw({
					sql: "PRAGMA journal_mode = WAL",
					args: [],
					argTypes: [],
				});
				// WAL + NORMAL: a commit's fsync stalled every queued call on hosted Windows (#1444).
				await adapter.executeRaw({
					sql: "PRAGMA synchronous = NORMAL",
					args: [],
					argTypes: [],
				});
			}
			return adapter.getConnectionInfo?.();
		}
		case "dispose":
			return alone(() => adapter.dispose());
		case "executeScript":
			return alone(() => adapter.executeScript(command.script));
		case "queryRaw":
		case "executeRaw": {
			const method = command.kind;
			const run = async (item: Pick<SqlDriverAdapter, typeof method>) => {
				const started = performance.now();
				try {
					return await item[method](command.query);
				} finally {
					timing.ran = performance.now() - started;
				}
			};
			if (command.transaction === undefined)
				return alone<unknown>(() => run(adapter));
			return run(transaction(command.transaction));
		}
		case "startTransaction":
			return Effect.runPromise(
				access.take(1).pipe(
					Effect.andThen(Effect.promise(() => begin(command.isolationLevel))),
					Effect.map((item) => {
						const id = ++nextTransaction;
						transactions.set(id, item);
						return { id, options: item.options };
					}),
					Effect.onError(() => access.release(1)),
				),
			);
		case "commit":
		case "rollback": {
			const item = transaction(command.transaction);
			// Ended before it is awaited, so a second end cannot free the connection twice.
			transactions.delete(command.transaction);
			return Effect.runPromise(
				Effect.promise(() => item[command.kind]()).pipe(
					Effect.ensuring(access.release(1)),
				),
			);
		}
		case "createSavepoint":
		case "rollbackToSavepoint":
		case "releaseSavepoint":
			return transaction(command.transaction)[command.kind]?.(command.name);
	}
}

port.on("message", async (request: Request) => {
	let reply: Reply;
	const timing: { ran?: number } = {};
	try {
		const value = await execute(request, timing);
		reply = { id: request.id, value, ...timing };
	} catch (error) {
		reply = {
			id: request.id,
			error: {
				message: error instanceof Error ? error.message : String(error),
				...(error instanceof DriverAdapterError ? { driver: error.cause } : {}),
			},
			...timing,
		};
	}
	port.postMessage(reply);
});
