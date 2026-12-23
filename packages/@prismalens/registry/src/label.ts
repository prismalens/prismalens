// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { held, KERNEL, parseTsv } from "./ratchet.ts";

export interface LabelInput {
	/** Repo-relative paths the PR changes. */
	readonly changed: readonly string[];
	/** Path prefixes only the operator's label may change: kernel, guards, plugins. */
	readonly protectedPaths: readonly string[];
	/** The ratchet TSV's repo-relative path, and its text at the base and the head. */
	readonly ratchet: string;
	readonly baseTsv: string;
	readonly headTsv: string;
	readonly labels: readonly string[];
	readonly label: string;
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
function owedGrowth(o: NonNullable<LabelInput["owed"]>): string[] {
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
 * What fails the PR. A guard path or a kernel count may change only with the operator's
 * label; a raised ratchet count or budget is fixed in the code, label or not.
 */
export function labelProblems(i: LabelInput): string[] {
	const labelled = i.labels.includes(i.label);
	const ask = (p: string) =>
		`${p}. Fix: undo it, or ask the operator to add the "${i.label}" label.`;
	const fix = (p: string) => `${p}. Fix it in the code; the count only falls.`;
	const undo = (p: string) => `${p}. Fix: undo it.`;
	const asked: string[] = [];
	const failed: string[] = [];
	const broken: string[] = [];
	const budgets = i.budgets ?? [];
	for (const f of i.changed)
		if (
			f !== i.ratchet &&
			f !== i.owed?.path &&
			!budgets.some((b) => b.path === f) &&
			i.protectedPaths.some(
				(p) => f === p || f.startsWith(p.endsWith("/") ? p : `${p}/`),
			)
		)
			asked.push(`${f} is a registry guard path`);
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
		if (n <= was) continue;
		const p = `${k.replace("\t", " ")} rose from ${was} to ${n} in ${i.ratchet}`;
		(k.startsWith(`${KERNEL}\t`) ? asked : failed).push(p);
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
	const seed = i.owed && !owedRows(i.owed.base).size;
	const seeded = seed && i.owed ? owedRows(i.owed.head).size : 0;
	if (seeded)
		asked.push(
			`${i.owed?.path} starts with ${seeded} row${seeded === 1 ? "" : "s"}`,
		);
	const shrink = (i.owed && !seed ? owedGrowth(i.owed) : []).map(
		(p) => `${p}. Fix: fill the entry's facts; rows only leave the ledger.`,
	);
	return [
		...(labelled ? [] : asked.map(ask)),
		...broken.map(undo),
		...failed.map(fix),
		...shrink,
	];
}
