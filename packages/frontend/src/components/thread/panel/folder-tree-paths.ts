// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { OWN_FOLDER } from "@prismalens/contracts";

/** A file or folder of one of the thread's roots; `path` is empty for the root itself. */
export interface Place {
	root: string;
	path: string;
}

/** Names on disk: folders the tree has listed, each by its row's path (`""` is the top). */
export type Listed = ReadonlyMap<
	string,
	{ folders: readonly string[]; files: readonly string[] }
>;

/** Where a file sits in the tree: under its root's row when the thread has several. */
export function rowOf(roots: readonly string[], { root, path }: Place): string {
	return roots.length > 1 && root !== OWN_FOLDER ? `${root}/${path}` : path;
}

/** What a row of the tree is on disk. */
export function placeOfRow(roots: readonly string[], row: string): Place {
	const path = row.replace(/\/$/, "");
	if (roots.length === 1) return { root: roots[0] as string, path };
	const cut = path.indexOf("/");
	const first = cut < 0 ? path : path.slice(0, cut);
	return first !== OWN_FOLDER && roots.includes(first)
		? { root: first, path: cut < 0 ? "" : path.slice(cut + 1) }
		: { root: OWN_FOLDER, path };
}

/** The folder rows above a row, outermost first. */
export function foldersAbove(row: string): string[] {
	const out: string[] = [];
	for (let i = row.indexOf("/"); i >= 0; i = row.indexOf("/", i + 1))
		if (i < row.length - 1) out.push(row.slice(0, i + 1));
	return out;
}

/** Every row the listed folders give, a folder before what it holds. */
export function rowsOf(roots: readonly string[], listed: Listed): string[] {
	const rows: string[] = [];
	const add = (at: string) => {
		const here = listed.get(at);
		if (!here) return;
		for (const f of here.folders) {
			rows.push(`${at}${f}/`);
			add(`${at}${f}/`);
		}
		for (const f of here.files) rows.push(at + f);
	};
	if (roots.length > 1)
		for (const root of roots)
			if (root !== OWN_FOLDER) {
				rows.push(`${root}/`);
				add(`${root}/`);
			}
	add("");
	return rows;
}

export type RowChange =
	| { type: "remove"; path: string; recursive?: true }
	| { type: "add"; path: string };

/** What turns the rows shown into the rows on disk, so untouched rows keep their state. */
export function changesTo(
	shown: ReadonlySet<string>,
	rows: readonly string[],
): RowChange[] {
	const next = new Set(rows);
	const out: RowChange[] = [];
	const gone = new Set<string>();
	for (const row of shown) {
		if (next.has(row)) continue;
		gone.add(row);
		// Its folder's removal takes it along.
		if (foldersAbove(row).some((f) => gone.has(f) || !next.has(f))) continue;
		out.push(
			row.endsWith("/")
				? { type: "remove", path: row, recursive: true }
				: { type: "remove", path: row },
		);
	}
	for (const row of rows)
		if (!shown.has(row)) out.push({ type: "add", path: row });
	return out;
}
