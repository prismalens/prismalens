// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { parentPort, workerData } from "node:worker_threads";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import {
	DriverAdapterError,
	type SqlDriverAdapter,
	type Transaction,
} from "@prisma/driver-adapter-utils";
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
const transactions = new Map<number, Transaction>();

function transaction(id: number): Transaction {
	const item = transactions.get(id);
	if (!item) throw new Error("SQLite transaction has already ended");
	return item;
}

async function execute(command: Command): Promise<unknown> {
	switch (command.kind) {
		case "connect":
			adapter = await new PrismaBetterSqlite3(
				workerData as SqliteOptions,
			).connect();
			return adapter.getConnectionInfo?.();
		case "dispose":
			return adapter.dispose();
		case "executeScript":
			return adapter.executeScript(command.script);
		case "queryRaw":
		case "executeRaw": {
			const target =
				command.transaction === undefined
					? adapter
					: transaction(command.transaction);
			return target[command.kind](command.query);
		}
		case "startTransaction": {
			const item = await adapter.startTransaction(command.isolationLevel);
			const id = ++nextTransaction;
			transactions.set(id, item);
			return { id, options: item.options };
		}
		case "commit":
		case "rollback": {
			const item = transaction(command.transaction);
			try {
				return await item[command.kind]();
			} finally {
				transactions.delete(command.transaction);
			}
		}
		case "createSavepoint":
		case "rollbackToSavepoint":
		case "releaseSavepoint":
			return transaction(command.transaction)[command.kind]?.(command.name);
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
