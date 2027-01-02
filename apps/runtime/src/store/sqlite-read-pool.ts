// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	SqlDriverAdapter,
	SqlDriverAdapterFactory,
	Transaction,
} from "@prisma/driver-adapter-utils";
import { SqliteWorkerAdapter } from "./sqlite-worker-adapter.js";
import type { SqliteOptions } from "./sqlite-worker-protocol.js";

interface Reader {
	readonly adapter: Promise<SqlDriverAdapter>;
	/** Statements and transactions it holds now. */
	busy: number;
}

const CLOSED = /The SQLite connection was closed because/;
const refused = (error: unknown) =>
	CLOSED.test(error instanceof Error ? error.message : String(error));

/** Opens a read-only connection on the database these options write. */
export const readOnly = (options: SqliteOptions) => () =>
	new SqliteWorkerAdapter(
		{ ...options, readonly: true, fileMustExist: true },
		false,
	).connect();

/**
 * Connections opened read-only on the database another connection writes: a read here never
 * waits for a write, and SQLite refuses a write. Each statement goes to the connection doing
 * least, a transaction keeps the one it began on, and one that stops is opened again.
 */
export class SqliteReadPool implements SqlDriverAdapterFactory {
	readonly provider = "sqlite";
	readonly adapterName = "@prisma/adapter-better-sqlite3";

	/** `open` opens one read connection; `readOnly` makes it from the writer's options. */
	constructor(
		private readonly open: () => Promise<SqlDriverAdapter>,
		private readonly size: number,
	) {}

	async connect(): Promise<SqlDriverAdapter> {
		const open = (): Reader => ({ adapter: this.open(), busy: 0 });
		const readers = Array.from({ length: this.size }, open);
		const close = (reader: Reader) =>
			reader.adapter.then((adapter) => adapter.dispose()).catch(() => {});
		try {
			await Promise.all(readers.map((reader) => reader.adapter));
		} catch (error) {
			await Promise.all(readers.map(close));
			throw error;
		}
		/** A reader whose connection is gone gives its place to a new one: the next statement finds it. */
		const replace = (reader: Reader) => {
			const at = readers.indexOf(reader);
			if (at < 0) return;
			readers[at] = open();
			void close(reader);
		};
		const take = async (): Promise<[Reader, SqlDriverAdapter]> => {
			const reader = readers.reduce((idlest, next) =>
				next.busy < idlest.busy ? next : idlest,
			);
			reader.busy++;
			try {
				return [reader, await reader.adapter];
			} catch (error) {
				reader.busy--;
				replace(reader);
				throw error;
			}
		};
		const on = async <T>(
			run: (adapter: SqlDriverAdapter) => Promise<T>,
		): Promise<T> => {
			const [reader, adapter] = await take();
			try {
				return await run(adapter);
			} catch (error) {
				if (refused(error)) replace(reader);
				throw error;
			} finally {
				reader.busy--;
			}
		};
		return {
			provider: this.provider,
			adapterName: this.adapterName,
			queryRaw: (query) => on((adapter) => adapter.queryRaw(query)),
			executeRaw: (query) => on((adapter) => adapter.executeRaw(query)),
			executeScript: () =>
				Promise.reject(new Error("A read connection runs no script")),
			startTransaction: async (isolationLevel): Promise<Transaction> => {
				const [reader, adapter] = await take();
				let held = true;
				const free = () => {
					if (held) reader.busy--;
					held = false;
				};
				try {
					const transaction = await adapter.startTransaction(isolationLevel);
					return {
						...transaction,
						commit: () => transaction.commit().finally(free),
						rollback: () => transaction.rollback().finally(free),
					};
				} catch (error) {
					free();
					if (refused(error)) replace(reader);
					throw error;
				}
			},
			dispose: async () => {
				await Promise.all(readers.map(close));
			},
		};
	}
}
