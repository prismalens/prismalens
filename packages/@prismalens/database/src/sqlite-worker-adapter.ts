// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import {
	type ConnectionInfo,
	DriverAdapterError,
	type SqlDriverAdapter,
	type SqlDriverAdapterFactory,
	type SqlQuery,
	type SqlResultSet,
	type Transaction,
} from "@prisma/driver-adapter-utils";
import type {
	Command,
	Reply,
	SqliteOptions,
} from "./sqlite-worker-protocol.js";

/** One worker round trip: its command, the wall time it waited (queue included) and the calls ahead of it. */
export type SqliteCallObserver = (
	kind: Command["kind"],
	waitedMs: number,
	ahead: number,
) => void;
let observer: SqliteCallObserver | undefined;

/** Reports every round trip to the runtime worker, so a stalled request can name its database wait. */
export function observeSqliteCalls(next: SqliteCallObserver | undefined): void {
	observer = next;
}

class SqliteConnection {
	private readonly worker: Worker;
	private readonly pending = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
	>();
	private requestId = 0;
	private failure: Error | undefined;

	constructor(options: SqliteOptions) {
		const file = import.meta.url.endsWith(".ts")
			? "./sqlite-worker.ts"
			: "./sqlite-worker.js";
		this.worker = new Worker(new URL(file, import.meta.url), {
			workerData: options,
		});
		this.worker.on("message", (reply: Reply) => {
			const request = this.pending.get(reply.id);
			if (!request) return;
			this.pending.delete(reply.id);
			if (!this.pending.size) this.worker.unref();
			if ("error" in reply) {
				request.reject(
					reply.error.driver
						? new DriverAdapterError(reply.error.driver)
						: new Error(reply.error.message),
				);
			} else request.resolve(reply.value);
		});
		this.worker.on("error", (error) =>
			this.fail(error instanceof Error ? error : new Error(String(error))),
		);
		this.worker.on("exit", (code) =>
			this.fail(new Error(`SQLite worker exited (${code})`)),
		);
	}

	private fail(error: Error): void {
		this.failure ??= error;
		for (const request of this.pending.values()) request.reject(error);
		this.pending.clear();
	}

	async call<T>(command: Command): Promise<T> {
		if (this.failure) throw this.failure;
		const id = ++this.requestId;
		const ahead = this.pending.size;
		const started = performance.now();
		const settled = () =>
			observer?.(command.kind, performance.now() - started, ahead);
		const value = await new Promise<unknown>((resolve, reject) => {
			this.worker.ref();
			this.pending.set(id, { resolve, reject });
			try {
				this.worker.postMessage({ id, ...command });
			} catch (error) {
				this.pending.delete(id);
				if (!this.pending.size) this.worker.unref();
				reject(error);
			}
		}).finally(settled);
		return value as T;
	}

	async terminate(): Promise<void> {
		await this.worker.terminate();
	}
}

export class SqliteWorkerAdapter implements SqlDriverAdapterFactory {
	readonly provider = "sqlite";
	readonly adapterName = "@prisma/adapter-better-sqlite3";

	constructor(private readonly options: SqliteOptions) {}

	async connect(): Promise<SqlDriverAdapter> {
		const connection = new SqliteConnection(this.options);
		let info: ConnectionInfo | undefined;
		try {
			info = await connection.call({ kind: "connect" });
		} catch (error) {
			await connection.terminate();
			throw error;
		}
		const queryable = (transaction?: number) => ({
			provider: "sqlite" as const,
			adapterName: this.adapterName,
			queryRaw: (query: SqlQuery) =>
				connection.call<SqlResultSet>({ kind: "queryRaw", query, transaction }),
			executeRaw: (query: SqlQuery) =>
				connection.call<number>({ kind: "executeRaw", query, transaction }),
		});
		return {
			...queryable(),
			...(info ? { getConnectionInfo: () => info } : {}),
			executeScript: (script) =>
				connection.call({ kind: "executeScript", script }),
			startTransaction: async (isolationLevel) => {
				const { id: transaction, options } = await connection.call<{
					id: number;
					options: Transaction["options"];
				}>({ kind: "startTransaction", isolationLevel });
				return {
					...queryable(transaction),
					options,
					commit: () => connection.call({ kind: "commit", transaction }),
					rollback: () => connection.call({ kind: "rollback", transaction }),
					createSavepoint: (name) =>
						connection.call({ kind: "createSavepoint", transaction, name }),
					rollbackToSavepoint: (name) =>
						connection.call({ kind: "rollbackToSavepoint", transaction, name }),
					releaseSavepoint: (name) =>
						connection.call({ kind: "releaseSavepoint", transaction, name }),
				};
			},
			dispose: async () => {
				try {
					await connection.call({ kind: "dispose" });
				} finally {
					await connection.terminate();
				}
			},
		};
	}
}
