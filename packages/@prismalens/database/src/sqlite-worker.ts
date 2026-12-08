// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { parentPort, workerData } from "node:worker_threads";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import {
	DriverAdapterError,
	type SqlDriverAdapter,
	type Transaction,
} from "@prisma/driver-adapter-utils";
import { Mutex } from "async-mutex";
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
const access = new Mutex();
const transactions = new Map<
	number,
	{ item: Transaction; release: () => void }
>();

function transaction(id: number) {
	const entry = transactions.get(id);
	if (!entry) throw new Error("SQLite transaction has already ended");
	return entry;
}

async function execute(command: Command): Promise<unknown> {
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
				await adapter.executeRaw({
					sql: "PRAGMA synchronous = FULL",
					args: [],
					argTypes: [],
				});
			}
			return adapter.getConnectionInfo?.();
		}
		case "dispose":
			return access.runExclusive(() => adapter.dispose());
		case "executeScript":
			return access.runExclusive(() => adapter.executeScript(command.script));
		case "queryRaw":
		case "executeRaw": {
			const method = command.kind;
			if (command.transaction === undefined)
				return access.runExclusive<unknown>(() =>
					adapter[method](command.query),
				);
			return transaction(command.transaction).item[method](command.query);
		}
		case "startTransaction": {
			const release = await access.acquire();
			try {
				const item = await adapter.startTransaction(command.isolationLevel);
				const id = ++nextTransaction;
				transactions.set(id, { item, release });
				return { id, options: item.options };
			} catch (error) {
				release();
				throw error;
			}
		}
		case "commit":
		case "rollback": {
			const { item, release } = transaction(command.transaction);
			try {
				return await item[command.kind]();
			} finally {
				transactions.delete(command.transaction);
				release();
			}
		}
		case "createSavepoint":
		case "rollbackToSavepoint":
		case "releaseSavepoint":
			return transaction(command.transaction).item[command.kind]?.(
				command.name,
			);
	}
}

port.on("message", async (request: Request) => {
	let reply: Reply;
	try {
		reply = { id: request.id, value: await execute(request) };
	} catch (error) {
		reply = {
			id: request.id,
			error: {
				message: error instanceof Error ? error.message : String(error),
				...(error instanceof DriverAdapterError ? { driver: error.cause } : {}),
			},
		};
	}
	port.postMessage(reply);
});
