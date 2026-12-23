// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";

/** What a screen part shows and why: `registry inspect` answers from these, each held by its own guard. */
export const FACT_FIELDS = ["data", "words", "why", "tests"] as const;
export type FactField = (typeof FACT_FIELDS)[number];

/** Entries that predate the fact fields, by the fingerprint of everything else they declare. */
export const OWED_FILE = "registry.owed.tsv";

export interface OwedRow {
	kind: string;
	id: string;
	print: string;
	fields: ReadonlySet<string>;
}

type Json =
	| string
	| number
	| boolean
	| null
	| readonly Json[]
	| { readonly [k: string]: Json };

const stable = (v: Json): string =>
	Array.isArray(v)
		? `[${v.map(stable).join(",")}]`
		: v && typeof v === "object"
			? `{${Object.keys(v)
					.sort()
					.map(
						(k) =>
							`${JSON.stringify(k)}:${stable((v as Record<string, Json>)[k] as Json)}`,
					)
					.join(",")}}`
			: JSON.stringify(v);

/** An entry's literal fields without the facts: a row owes only while this is unchanged. */
export function fingerprint(fields: { readonly [k: string]: Json }): string {
	const rest = Object.fromEntries(
		Object.entries(fields).filter(
			([k]) => !(FACT_FIELDS as readonly string[]).includes(k),
		),
	);
	return createHash("sha256").update(stable(rest)).digest("hex").slice(0, 12);
}

/** `kind<TAB>id<TAB>fingerprint<TAB>field,field`; `#` starts a comment. */
export function parseOwed(text: string): OwedRow[] {
	return text
		.split(/\r?\n/)
		.filter((l) => l.trim() && !l.startsWith("#"))
		.map((l) => {
			const [kind = "", id = "", print = "", fields = ""] = l.split("\t");
			return {
				kind,
				id,
				print,
				fields: new Set(fields.split(",").filter(Boolean)),
			};
		});
}

/** The kinds that carry fact fields, and so the only kinds a row may owe for. */
export const SCREEN_KINDS = ["surface", "area", "block"] as const;

/** Rows the fact guards would skip: an unknown kind, no fingerprint, or no fact field owed. */
export function owedRowProblems(rows: readonly OwedRow[]): string[] {
	return rows.flatMap((r) => {
		const at = `${OWED_FILE} row "${r.kind} ${r.id}"`;
		if (!(SCREEN_KINDS as readonly string[]).includes(r.kind))
			return [
				`${at} names kind "${r.kind}"; owed rows are for ${SCREEN_KINDS.slice(0, -1).join(", ")} or ${SCREEN_KINDS.at(-1)}`,
			];
		if (!/^[0-9a-f]{12}$/.test(r.print)) return [`${at} has no fingerprint`];
		if (!r.fields.size) return [`${at} owes no fields; remove the row`];
		return [...r.fields]
			.filter((f) => !(FACT_FIELDS as readonly string[]).includes(f))
			.map(
				(f) =>
					`${at} owes "${f}", which is no fact field (${FACT_FIELDS.join(", ")})`,
			);
	});
}
