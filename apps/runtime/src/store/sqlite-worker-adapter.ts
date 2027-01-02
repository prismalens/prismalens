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

/** What a round trip did beyond waiting: the statement's own run time, or a transaction's hold. */
export interface SqliteCallDetail {
	/** A statement's own run time, after it got the connection. */
	ranMs?: number;
	sql?: string;
	/** On commit or rollback: how long the transaction held the connection, and what it ran. */
	heldMs?: number;
	statements?: number;
	firstSql?: string;
}
/** One worker round trip: its command, the wall time it waited (queue included) and the calls ahead of it. */
export type SqliteCallObserver = (
	kind: Command["kind"],
	waitedMs: number,
	ahead: number,
	detail: SqliteCallDetail,
) => void;
const observers = new Set<SqliteCallObserver>();

/** Reports every round trip to the runtime worker, so a stalled request can name its database wait. */
export function observeSqliteCalls(observer: SqliteCallObserver): () => void {
	observers.add(observer);
	return () => observers.delete(observer);
}

class SqliteConnection {
	private readonly worker: Worker;
	private readonly pending = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
	>();
	private requestId = 0;
	/** A statement's run time from its reply, read once by the call that sent it. */
	readonly ran = new Map<number, number | undefined>();
	private failure: Error | undefined;
	/** Set once the worker says its connection is closed for good. */
	lost: Error | undefined;

	constructor(options: SqliteOptions) {
		const file = import.meta.url.endsWith(".ts")
			? "./sqlite-worker.ts"
			: "./sqlite-worker.js";
		this.worker = new Worker(new URL(file, import.meta.url), {
			workerData: options,
		});
		this.worker.on("message", (reply: Reply) => {
			if ("ran" in reply) this.ran.set(reply.id, reply.ran);
			const request = this.pending.get(reply.id);
			if (!request) return;
			this.pending.delete(reply.id);
			if (!this.pending.size) this.worker.unref();
			if ("error" in reply) {
				if (reply.error.lost) this.lost ??= new Error(reply.error.lost);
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

	/** Calls sent and not yet answered. */
	get waiting(): number {
		return this.pending.size;
	}

	/** `observed` false keeps a reader's connect and dispose out of what observers count. */
	async call<T>(
		command: Command,
		extra: SqliteCallDetail = {},
		observed = true,
	): Promise<T> {
		if (this.failure) throw this.failure;
		const id = ++this.requestId;
		const ahead = this.pending.size;
		const started = performance.now();
		const detail: SqliteCallDetail = { ...extra };
		if ("query" in command) detail.sql = command.query.sql;
		const settled = () => {
			const waited = performance.now() - started;
			if (this.ran.has(id)) {
				detail.ranMs = this.ran.get(id);
				this.ran.delete(id);
			}
			if (observed)
				for (const observer of observers)
					observer(command.kind, waited, ahead, detail);
		};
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

/** What Prisma writes for a read. Anything else outside a transaction stays on the writing connection. */
const READ = /^\s*SELECT\b/i;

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
		// After the writer: it creates the file and puts it in WAL mode, which lets a reader read beside a write.
		const readers = Array.from(
			{ length: this.options.readonly ? 0 : (this.options.readers ?? 0) },
			() =>
				new SqliteConnection({
					...this.options,
					readonly: true,
					fileMustExist: true,
					readers: 0,
				}),
		);
		const closeReaders = () =>
			Promise.all(
				readers.map((reader) =>
					reader
						.call({ kind: "dispose" }, {}, false)
						.catch(() => {})
						.then(() => reader.terminate()),
				),
			);
		try {
			await Promise.all(
				readers.map((reader) => reader.call({ kind: "connect" }, {}, false)),
			);
		} catch (error) {
			await closeReaders();
			await connection.call({ kind: "dispose" }).catch(() => {});
			await connection.terminate();
			throw error;
		}
		/** The connection a statement outside a transaction runs on: the idlest reader for a read. */
		const free = (query: SqlQuery): SqliteConnection => {
			if (!readers.length || !READ.test(query.sql)) return connection;
			// A lost writer refuses every call until a reconnect; its readers refuse with it.
			if (connection.lost) throw connection.lost;
			return readers.reduce((idlest, reader) =>
				reader.waiting < idlest.waiting ? reader : idlest,
			);
		};
		const queryable = (
			transaction?: number,
			held?: { statements: number; firstSql?: string },
		) => {
			const seen = (query: SqlQuery) => {
				if (!held) return;
				held.statements++;
				held.firstSql ??= query.sql;
			};
			return {
				provider: "sqlite" as const,
				adapterName: this.adapterName,
				queryRaw: async (query: SqlQuery) => {
					seen(query);
					const on = transaction === undefined ? free(query) : connection;
					return on.call<SqlResultSet>({
						kind: "queryRaw",
						query,
						transaction,
					});
				},
				executeRaw: (query: SqlQuery) => {
					seen(query);
					return connection.call<number>({
						kind: "executeRaw",
						query,
						transaction,
					});
				},
			};
		};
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
				const began = performance.now();
				const held: { statements: number; firstSql?: string } = {
					statements: 0,
				};
				const end = (kind: "commit" | "rollback") =>
					connection.call<void>(
						{ kind, transaction },
						{
							heldMs: performance.now() - began,
							statements: held.statements,
							...(held.firstSql ? { firstSql: held.firstSql } : {}),
						},
					);
				return {
					...queryable(transaction, held),
					options,
					commit: () => end("commit"),
					rollback: () => end("rollback"),
					createSavepoint: (name) =>
						connection.call({ kind: "createSavepoint", transaction, name }),
					rollbackToSavepoint: (name) =>
						connection.call({ kind: "rollbackToSavepoint", transaction, name }),
					releaseSavepoint: (name) =>
						connection.call({ kind: "releaseSavepoint", transaction, name }),
				};
			},
			dispose: async () => {
				// Readers first: only a connection that can write removes the write-ahead log as the last to close.
				await closeReaders();
				try {
					await connection.call({ kind: "dispose" });
				} finally {
					await connection.terminate();
				}
			},
		};
	}
}
