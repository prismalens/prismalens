// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * An agent's history reader (#1239): the folders the user worked in, read from the agent's
 * own local store. Types only, so the browser's agent registry carries none of the readers.
 */

/** A file's facts, or null when it is missing. */
export interface HistoryStat {
	mtimeMs: number;
	isFile: boolean;
	isDirectory: boolean;
}

/** Synchronous file reads; every call counts against the scan's file-operation cap. */
export interface HistoryFs {
	/** Entry names, or null when the folder is missing or not a folder. */
	readdir(path: string): string[] | null;
	stat(path: string): HistoryStat | null;
	/** At most `maxBytes` from the start of the file, as UTF-8 text; `truncated` when the file is longer. */
	readHead(
		path: string,
		maxBytes: number,
	): { text: string; truncated: boolean };
	/** The first line of a zstd-compressed file, decompressing at most `maxBytes`; null when none fits. */
	firstLineZst(path: string, maxBytes: number): string | null;
}

export interface HistorySqlite {
	/** Opens `path` read-only and runs `sql`. */
	query(path: string, sql: string): Record<string, unknown>[];
}

export interface HistoryDeps {
	env: Readonly<Record<string, string | undefined>>;
	home: string;
	platform: string;
	fs: HistoryFs;
	sqlite: HistorySqlite;
	/** `path.join` for the host's platform. */
	join: (...parts: string[]) => string;
}

/** One folder the agent worked in; `lastUsed` is epoch ms or null when the store keeps no time. */
export interface HistoryRow {
	path: string;
	lastUsed: number | null;
	sessions: number;
}

export type HistoryStatus =
	| { state: "found" }
	| { state: "none" }
	| { state: "not-installed" }
	| { state: "partial"; reason: string }
	| { state: "unreadable"; reason: string }
	| { state: "unknown-format" };

export interface HistoryResult {
	status: HistoryStatus;
	rows: HistoryRow[];
}

export type HistoryReader = (deps: HistoryDeps) => HistoryResult;

/** A row's reader: the env vars that move its root; the reader is `history/<id>.ts`. */
export interface HistorySpec {
	env: readonly string[];
}
