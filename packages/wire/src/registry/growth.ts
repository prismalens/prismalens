// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { held, KERNEL, parseTsv } from "./ratchet.ts";

export interface GrowthInput {
	/** The ratchet TSV's repo-relative path, and its text at the base and the head. */
	readonly ratchet: string;
	readonly baseTsv: string;
	readonly headTsv: string;
	/** Files the PR renames, old to new, as the ratchet's rows name them: a row follows its file. */
	readonly renames?: ReadonlyMap<string, string>;
	/** JSON budget files whose numbers may only fall, at the base and the head. */
	readonly budgets?: readonly { path: string; base: string; head: string }[];
	/** A shrink-only ledger (`kind<TAB>id<TAB>print<TAB>field,field`), at the base and the head. */
	readonly owed?: { path: string; base: string; head: string };
}

const owedRows = (text: string) =>
	new Map(
		text
			.split(/\r?\n/)
			.filter((l) => l.trim() && !l.startsWith("#"))
			.map((l) => {
				const [kind = "", id = "", print = "", fields = ""] = l.split("\t");
				return [
					`${kind} ${id}`,
					{ print, fields: fields.split(",").filter(Boolean) },
				] as const;
			}),
	);

/** Each head row must be a base row, same fingerprint, owing no field it did not owe. */
function owedGrowth(o: NonNullable<GrowthInput["owed"]>): string[] {
	const was = owedRows(o.base);
	return [...owedRows(o.head)].flatMap(([key, row]) => {
		const before = was.get(key);
		if (!before) return [`${key} is a new row in ${o.path}`];
		if (row.print !== before.print)
			return [`${key} changed its fingerprint in ${o.path}`];
		return row.fields
			.filter((f) => !before.fields.includes(f))
			.map(
				(f) => `${key} owes ${f}, which it did not owe before, in ${o.path}`,
			);
	});
}

/**
 * A budget file's numbers by key path; unreadable reads as none. The key is the path as JSON,
 * so a nested `bytes` and a literal `"linux-x64.bytes"` key stay two budgets.
 */
function numbers(json: string): Map<string, number> {
	const out = new Map<string, number>();
	const walk = (v: unknown, at: string[]) => {
		if (typeof v === "number") out.set(JSON.stringify(at), v);
		else if (v && typeof v === "object" && !Array.isArray(v))
			for (const [k, c] of Object.entries(v)) walk(c, [...at, k]);
	};
	try {
		walk(JSON.parse(json), []);
	} catch {
		return new Map();
	}
	return out;
}

/** The dotted form a message names a budget by (`linux-x64.bytes`). */
const dotted = (key: string) => (JSON.parse(key) as string[]).join(".");

/**
 * What a PR may never grow: a ratchet count, a budget or the owed ledger. The kernel's own rows
 * may rise: they record how many kinds there are, and a PR may add one.
 */
export function growthProblems(i: GrowthInput): string[] {
	const fix = (p: string) => `${p}. Fix it in the code; the count only falls.`;
	const undo = (p: string) => `${p}. Fix: undo it.`;
	const failed: string[] = [];
	const broken: string[] = [];
	const budgets = i.budgets ?? [];
	const base = new Map<string, number>(
		Array.from(parseTsv(i.baseTsv).facts, ([k, n]) => {
			const [file = "", rule] = k.split("\t");
			return [`${i.renames?.get(file) ?? file}\t${rule}`, n] as const;
		}),
	);
	const head = parseTsv(i.headTsv);
	// A ratchet renamed or deleted would read as an empty one, which never rises.
	if (i.baseTsv && !i.headTsv) broken.push(`${i.ratchet} was removed`);
	// A duplicate record keeps only its last count, which can hide a raise.
	for (const p of head.problems) broken.push(`${i.ratchet}: ${p}`);
	for (const [k, n] of held(head.facts)) {
		const was = base.get(k) ?? 0;
		if (n <= was || k.startsWith(`${KERNEL}\t`)) continue;
		failed.push(
			`${k.replace("\t", " ")} rose from ${was} to ${n} in ${i.ratchet}`,
		);
	}
	for (const b of budgets) {
		const was = numbers(b.base);
		const now = numbers(b.head);
		for (const [k, n] of now) {
			const w = was.get(k);
			if (w === undefined)
				broken.push(`${dotted(k)} is a new budget in ${b.path}`);
			else if (n > w)
				failed.push(`${dotted(k)} rose from ${w} to ${n} in ${b.path}`);
		}
		for (const k of was.keys())
			if (!now.has(k)) broken.push(`${dotted(k)} was removed from ${b.path}`);
	}
	const grown = (i.owed ? owedGrowth(i.owed) : []).map(
		(p) => `${p}. Fix: fill the entry's facts; rows only leave the ledger.`,
	);
	return [...broken.map(undo), ...failed.map(fix), ...grown];
}
