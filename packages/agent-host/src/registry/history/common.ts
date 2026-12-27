// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HistoryDeps,
	HistoryReader,
	HistoryResult,
	HistoryRoots,
	HistoryRow,
} from "../history.js";

/** The reader of an agent whose row has `history`: `history/<id>.ts`. */
export const loadHistoryReader = (id: string): Promise<HistoryReader> =>
	import(/* @vite-ignore */ `./${id}.js`).then(
		(m: { read: HistoryReader }) => m.read,
	);

/** That agent's own data folders, from the same file, so its reader and its exclusions agree. */
export const loadHistoryRoots = (id: string): Promise<HistoryRoots> =>
	import(/* @vite-ignore */ `./${id}.js`).then(
		(m: { roots: HistoryRoots }) => m.roots,
	);

/** Thrown by `HistorySqlite.query` when the table or column it names is missing. */
export class HistoryFormatError extends Error {}

/** Merges rows that name the same path: max `lastUsed`, summed sessions. */
export function mergeHistoryRows(rows: readonly HistoryRow[]): HistoryRow[] {
	const by = new Map<string, HistoryRow>();
	for (const r of rows) {
		const had = by.get(r.path);
		if (!had) {
			by.set(r.path, { ...r });
			continue;
		}
		had.sessions += r.sessions;
		if (
			r.lastUsed !== null &&
			(had.lastUsed === null || r.lastUsed > had.lastUsed)
		)
			had.lastUsed = r.lastUsed;
	}
	return [...by.values()];
}

/** The result for a set of rows found under an existing root. */
export const historyOf = (rows: HistoryRow[]): HistoryResult => {
	const merged = mergeHistoryRows(rows);
	return {
		status: merged.length ? { state: "found" } : { state: "none" },
		rows: merged,
	};
};

/** A time column as epoch ms: a number (ms), or an ISO or SQLite UTC text; null when unreadable. */
export function epochMs(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "bigint") return Number(value);
	if (typeof value !== "string" || !value.trim()) return null;
	const text = value.trim();
	// SQLite's `YYYY-MM-DD HH:MM:SS[.fff][+00:00]` is UTC when it carries no zone.
	const iso = /^\d{4}-\d{2}-\d{2} \d/.test(text)
		? text.replace(" ", "T")
		: text;
	const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
	const ms = Date.parse(zoned.replace(/(\.\d{3})\d+/, "$1"));
	return Number.isFinite(ms) ? ms : null;
}

/** An error's `code` for a status reason, never its message: Node puts the path there. */
export function codeOf(err: unknown): string {
	if (err instanceof HistoryFormatError) return "format";
	const code =
		err && typeof err === "object" && "code" in err ? err.code : undefined;
	return typeof code === "string" && code ? code : "error";
}

/** An absolute path on any platform: `/x`, `C:\x`, `C:/x` or `\\host\x`. */
export const isAbsolutePath = (p: string): boolean =>
	p.startsWith("/") || p.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(p);

/** A set env var, trimmed; undefined when unset or blank. */
export const envOf = (
	deps: Pick<HistoryDeps, "env">,
	key: string,
): string | undefined => deps.env[key]?.trim() || undefined;

/** A `file:` URI as a path: `file:///E:/x` is `E:/x`, `file://host/x` is `//host/x`; null otherwise. */
export function fileUriToPath(uri: string): string | null {
	if (!/^file:\/\//i.test(uri)) return null;
	let rest = uri.slice("file://".length);
	try {
		rest = decodeURIComponent(rest);
	} catch {
		return null;
	}
	if (!rest.startsWith("/")) return `//${rest}`;
	return /^\/[A-Za-z]:[\\/]/.test(rest) ? rest.slice(1) : rest;
}

/**
 * Reads one entry of many. One that can't be read (no access, gone meanwhile) is left out, and
 * `skipped` keeps its code: it never costs the agent its other folders.
 */
export function readable<T>(skipped: string[], read: () => T): T | null {
	try {
		return read();
	} catch (err) {
		skipped.push(codeOf(err));
		return null;
	}
}

/** The result of rows read one by one: an agent is unreadable only when nothing of it could be read. */
export const resultOf = (
	rows: HistoryRow[],
	skipped: readonly string[],
): HistoryRow[] | HistoryResult => {
	const reason = skipped[0];
	if (rows.length || !reason) return rows;
	return {
		status:
			reason === "format"
				? { state: "unknown-format" }
				: { state: "unreadable", reason },
		rows,
	};
};

/** Runs a read under an existing root: a missing root is not installed, a throw is unreadable. */
export function underRoot(
	deps: HistoryDeps,
	roots: readonly string[],
	read: (root: string) => HistoryRow[] | HistoryResult,
): HistoryResult {
	const present = roots.filter((r) => deps.fs.stat(r)?.isDirectory);
	if (present.length === 0)
		return { status: { state: "not-installed" }, rows: [] };
	const rows: HistoryRow[] = [];
	let odd: HistoryResult["status"] | null = null;
	for (const root of present) {
		try {
			const got = read(root);
			if (Array.isArray(got)) rows.push(...got);
			else {
				rows.push(...got.rows);
				if (got.status.state !== "found" && got.status.state !== "none")
					odd = got.status;
			}
		} catch (err) {
			odd =
				err instanceof HistoryFormatError
					? { state: "unknown-format" }
					: { state: "unreadable", reason: codeOf(err) };
		}
	}
	const result = historyOf(rows);
	return odd ? { status: odd, rows: result.rows } : result;
}

/** The JSON value of a text, or undefined when it is not JSON. */
export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** Complete lines of a head read: a last line cut at the cap is not one. */
export function headLines(head: {
	text: string;
	truncated: boolean;
}): string[] {
	const lines = head.text.split(/\r?\n/);
	if (head.truncated) lines.pop();
	return lines.filter((l) => l.trim().length > 0);
}

/** A string field, or undefined. */
export const str = (v: unknown): string | undefined =>
	typeof v === "string" && v.length > 0 ? v : undefined;
