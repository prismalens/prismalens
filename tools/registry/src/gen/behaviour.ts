// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	fieldAt,
	type Manifest,
	type ManifestEntry,
	stringsIn,
} from "../../../../packages/wire/src/registry/manifest.ts";

/** The kind whose entries index one owner per UI behaviour class (#1335). */
export const BEHAVIOUR = "behaviour";

const entriesOf = (m: Manifest): readonly ManifestEntry[] =>
	m.entries[BEHAVIOUR] ?? [];

export const behaviourIds = (m: Manifest): Set<string> =>
	new Set(entriesOf(m).map((e) => e.id));

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Each `<id>#<row>` an entry registers. */
export function behaviourRows(m: Manifest): string[] {
	return entriesOf(m).flatMap((e) =>
		stringsIn(fieldAt(e.fields, "rows")).map((r) => `${e.id}#${r}`),
	);
}

/** Test files whose titles carry each `<id>#<row>` tag. */
export function taggedFiles(m: Manifest): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const c of m.cases ?? [])
		for (const t of c.behaviours ?? [])
			out.set(t, [...(out.get(t) ?? []), c.file]);
	return out;
}

/** `where`'s list of a behaviour kind's entries: id, label and owner. */
export function behaviourList(m: Manifest): string[] {
	return entriesOf(m).map(
		(e) =>
			`    ${e.id}\t${text(e.fields.label)}\t${text(fieldAt(e.fields, "owner.module"))}#${text(fieldAt(e.fields, "owner.export"))}`,
	);
}

/** `pnpm registry brief <behaviour id…>`: each entry's contract and its literal tests, with a hash. */
export function behaviourBrief(m: Manifest, ids: readonly string[]): string {
	const tagged = taggedFiles(m);
	const blocks = ids.map((id) => {
		const e = entriesOf(m).find((x) => x.id === id);
		if (!e) return `No behaviour "${id}".`;
		const rows = stringsIn(fieldAt(e.fields, "rows"));
		return [
			`behaviour ${id} (${text(e.fields.class)}): ${text(e.fields.label)}`,
			`  owner:    ${text(fieldAt(e.fields, "owner.module"))}#${text(fieldAt(e.fields, "owner.export"))}`,
			`  standard: ${stringsIn(fieldAt(e.fields, "standard")).join(", ") || "none"}`,
			`  lint:     ${text(e.fields.lint) || "none"}`,
			"  rows:",
			...rows.map((r) => {
				const files = tagged.get(`${id}#${r}`) ?? [];
				return `    ${r}\t${files.length ? files.join(", ") : "NO TEST"}`;
			}),
		].join("\n");
	});
	const body = blocks.join("\n\n");
	return `${body}\nbrief-hash: ${createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
}

/** One test's title path and whether it passed, from a Playwright or a Vitest JSON report. */
export interface ReportedTest {
	readonly title: string;
	readonly passed: boolean;
}

interface PwTest {
	expectedStatus?: string;
	status?: string;
}
interface PwSpec {
	title?: string;
	tests?: PwTest[];
}
interface PwSuite {
	specs?: PwSpec[];
	suites?: PwSuite[];
}

/**
 * Leaf titles only, so a tag on a `describe` never counts: Playwright's `spec.title`, passed when
 * every project's test expected a pass and got it first time ("expected", not "flaky"); Vitest's
 * assertion `title` with `status: "passed"`.
 */
export function readReport(json: unknown): ReportedTest[] {
	const r = json as {
		suites?: PwSuite[];
		testResults?: {
			assertionResults?: { title?: string; status?: string }[];
		}[];
	};
	if (Array.isArray(r.testResults))
		return r.testResults.flatMap((f) =>
			(f.assertionResults ?? []).map((a) => ({
				title: a.title ?? "",
				passed: a.status === "passed",
			})),
		);
	const out: ReportedTest[] = [];
	const walk = (s: PwSuite) => {
		for (const spec of s.specs ?? []) {
			const tests = spec.tests ?? [];
			out.push({
				title: spec.title ?? "",
				passed:
					tests.length > 0 &&
					tests.every(
						(t) => t.expectedStatus === "passed" && t.status === "expected",
					),
			});
		}
		for (const child of s.suites ?? []) walk(child);
	};
	for (const s of r.suites ?? []) walk(s);
	return out;
}

const TAG = /@behaviour:([a-z0-9][a-z0-9-]*)#([a-z0-9][a-z0-9-]*)/g;

/** `pnpm registry coverage --report <json>…`: every registered row needs a passed test carrying its tag. */
export function coverage(
	m: Manifest,
	reports: readonly unknown[],
): { problems: string[]; covered: number; total: number } {
	const passed = new Set<string>();
	for (const t of reports.flatMap(readReport))
		if (t.passed)
			for (const x of t.title.matchAll(TAG)) passed.add(`${x[1]}#${x[2]}`);
	const rows = behaviourRows(m);
	const problems = rows
		.filter((r) => !passed.has(r))
		.map((r) => `behaviour row ${r} has no passed test in the reports`);
	return {
		problems,
		covered: rows.length - problems.length,
		total: rows.length,
	};
}
