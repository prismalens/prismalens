// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One agent's history reader, in its own thread: `node:sqlite` is synchronous, so a slow
 * reader can hold neither another reader nor the scan's deadline timer (#1239 (e)).
 */
import {
	closeSync,
	fstatSync,
	openSync,
	readdirSync,
	readSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { constants, zstdDecompressSync } from "node:zlib";
import {
	codeOf,
	HistoryFormatError,
	loadHistoryReader,
} from "@prismalens/agent-host/history";
import {
	AGENT_REGISTRY,
	type AgentId,
	type HistoryDeps,
	type HistoryResult,
} from "@prismalens/agent-host/registry";
import { OpGate } from "./gate.js";

export interface ReaderInput {
	agent: AgentId;
	env: Record<string, string | undefined>;
	home: string;
	platform: string;
	gate: SharedArrayBuffer;
	/** From the worker's start; past it every read answers "missing" and the result is partial. */
	budgetMs: number;
}

export type ReaderMessage = { ok: true; result: HistoryResult };

/** The reader's time: once spent, every read answers as if the file were missing (IMPORT1). */
class Budget {
	private readonly stopAt: number;
	cut = false;
	constructor(ms: number) {
		this.stopAt = performance.now() + ms;
	}
	spent(): boolean {
		if (!this.cut && performance.now() >= this.stopAt) this.cut = true;
		return this.cut;
	}
}

function readerDeps(input: ReaderInput, budget: Budget): HistoryDeps {
	const gate = new OpGate(input.gate);
	const op = <T>(fn: () => T): T => {
		gate.acquireSync();
		try {
			return fn();
		} finally {
			gate.release();
		}
	};
	const readBytes = (path: string, max: number): Buffer => {
		const fd = op(() => openSync(path, "r"));
		try {
			const size = op(() => fstatSync(fd).size);
			const buf = Buffer.alloc(Math.min(size, max));
			let got = 0;
			while (got < buf.length) {
				const n = op(() => readSync(fd, buf, got, buf.length - got, got));
				if (n === 0) break;
				got += n;
			}
			return buf.subarray(0, got);
		} finally {
			op(() => closeSync(fd));
		}
	};
	return {
		env: input.env,
		home: input.home,
		platform: input.platform,
		join,
		fs: {
			readdir: (path) => {
				if (budget.spent()) return null;
				try {
					return op(() => readdirSync(path));
				} catch {
					return null;
				}
			},
			stat: (path) => {
				if (budget.spent()) return null;
				const s = op(() => statSync(path, { throwIfNoEntry: false }));
				return s
					? {
							mtimeMs: s.mtimeMs,
							isFile: s.isFile(),
							isDirectory: s.isDirectory(),
						}
					: null;
			},
			readHead: (path, max) => {
				if (budget.spent()) return { text: "", truncated: false };
				const size = op(() => statSync(path).size);
				return {
					text: readBytes(path, max).toString("utf8"),
					truncated: size > max,
				};
			},
			firstLineZst: (path, max) =>
				budget.spent() ? null : firstLineZst(readBytes(path, max), max),
		},
		sqlite: {
			query: (path, sql) =>
				budget.spent()
					? []
					: op(() => {
							const db = new DatabaseSync(path, { readOnly: true });
							try {
								return db.prepare(sql).all() as Record<string, unknown>[];
							} catch (err) {
								if (/no such (table|column)/i.test(String(err)))
									throw new HistoryFormatError("schema");
								throw err;
							} finally {
								db.close();
							}
						}),
		},
	};
}

/**
 * The first line of a zstd stream, growing the compressed prefix until a newline shows or
 * `max` bytes come out; a truncated frame decodes as far as it goes under ZSTD_e_continue.
 */
export function firstLineZst(compressed: Buffer, max: number): string | null {
	const decode = (n: number): Buffer | null => {
		try {
			return zstdDecompressSync(compressed.subarray(0, n), {
				finishFlush: constants.ZSTD_e_continue,
				maxOutputLength: max,
			});
		} catch {
			return null;
		}
	};
	for (let n = 256; ; n *= 2) {
		const size = Math.min(n, compressed.length);
		const out = decode(size);
		// Past `max` out: no newline came in the smaller prefix, so none fits.
		if (!out) return null;
		const end = out.indexOf(0x0a);
		if (end >= 0) return out.subarray(0, end).toString("utf8");
		if (size >= compressed.length) return null;
	}
}

async function main(): Promise<void> {
	const input = workerData as ReaderInput;
	const row = AGENT_REGISTRY[input.agent];
	const budget = new Budget(input.budgetMs);
	let result: HistoryResult;
	try {
		const read = row.history ? await loadHistoryReader(row.id) : undefined;
		result = read
			? read(readerDeps(input, budget))
			: { status: { state: "none" }, rows: [] };
		// What it read before the budget ran out stands; the line says it was cut.
		if (budget.cut)
			result = {
				status: { state: "partial", reason: "deadline" },
				rows: result.rows,
			};
	} catch (err) {
		result = {
			status:
				err instanceof HistoryFormatError
					? { state: "unknown-format" }
					: { state: "unreadable", reason: codeOf(err) },
			rows: [],
		};
	}
	parentPort?.postMessage({ ok: true, result } satisfies ReaderMessage);
}

if (parentPort) void main();
