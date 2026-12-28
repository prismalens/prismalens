// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	fieldAt,
	type Literal,
	type Manifest,
	type ManifestEntry,
	stringsIn,
} from "../../../../packages/wire/src/registry/manifest.ts";

/** One word an entry shows: a member of the set its `words.<field>` refers to. */
export interface InspectedWord {
	readonly field: string;
	readonly set: string;
	readonly id: string;
	/** The member's `word`, else its `label`; null when the set gives neither. */
	readonly word: string | null;
}

export interface InspectedState {
	readonly name: string;
	readonly gallery: string;
	/** The state's ARIA snapshot, repo-relative, and whether the snapshot spec has written it. */
	readonly aria: string;
	readonly ariaExists: boolean;
}

/** What `registry inspect` answers about one entry: enough to say what it shows, from where, and why. */
export interface Inspection {
	readonly kind: string;
	readonly id: string;
	readonly file: string;
	readonly label: string | null;
	readonly states: readonly InspectedState[];
	readonly data: readonly string[];
	readonly words: readonly InspectedWord[];
	readonly why: { readonly line: string; readonly issue: number } | null;
	readonly tests: readonly string[];
	/** Each part of a surface: why it is there, the case that draws each state, what each way in does. */
	readonly parts?: readonly InspectedPart[];
}

export interface InspectedPart {
	readonly name: string;
	readonly why: string | null;
	readonly states: readonly (readonly [name: string, gallery: string])[];
	readonly reach: readonly (readonly [way: string, does: string])[];
}

export interface InspectOptions {
	readonly state?: string;
	/** A gallery id's snapshot path, repo-relative, under the host that declares `kind`. */
	readonly aria: (gallery: string, kind: string) => string;
	readonly exists: (path: string) => boolean;
}

const asText = (v: Literal | undefined) => (typeof v === "string" ? v : null);

function wordsOf(m: Manifest, kind: string, e: ManifestEntry): InspectedWord[] {
	const refs = m.kinds[kind]?.refs ?? {};
	const words = e.fields.words;
	if (!words || typeof words !== "object" || Array.isArray(words)) return [];
	return Object.keys(words).flatMap((field) => {
		const set = refs[`words.${field}`] ?? field;
		const members = m.closed?.[set]?.members;
		const entries = m.entries[set];
		return stringsIn(fieldAt(e.fields, `words.${field}`)).map((id) => {
			const view = members?.[id];
			const word = view
				? (asText(view.word) ?? asText(view.label))
				: asText(entries?.find((x) => x.id === id)?.fields.label);
			return { field, set, id, word };
		});
	});
}

function whyOf(e: ManifestEntry): Inspection["why"] {
	const line = asText(fieldAt(e.fields, "why.line"));
	const issue = fieldAt(e.fields, "why.issue");
	return line && typeof issue === "number" ? { line, issue } : null;
}

const textsIn = (v: Literal | undefined): [string, string][] =>
	v && typeof v === "object" && !Array.isArray(v)
		? Object.entries(v).flatMap(([k, x]): [string, string][] =>
				typeof x === "string" ? [[k, x]] : [],
			)
		: [];

function partsOf(e: ManifestEntry): InspectedPart[] {
	const parts = e.fields.parts;
	if (!parts || typeof parts !== "object" || Array.isArray(parts)) return [];
	return Object.keys(parts).map((name) => ({
		name,
		why: asText(fieldAt(e.fields, `parts.${name}.why`)),
		states: textsIn(fieldAt(e.fields, `parts.${name}.states`)),
		reach: textsIn(fieldAt(e.fields, `parts.${name}.reach`)),
	}));
}

/** Every entry with this id, in any kind; `state` keeps one of its gallery states. */
export function inspect(
	m: Manifest,
	id: string,
	opts: InspectOptions,
): { found: Inspection[]; problems: string[] } {
	const problems: string[] = [];
	const found = Object.entries(m.entries).flatMap(([kind, entries]) =>
		entries
			.filter((e) => e.id === id)
			.map((e): Inspection => {
				const raw = e.fields.states;
				const all =
					raw && typeof raw === "object" && !Array.isArray(raw)
						? Object.entries(raw).flatMap(([name, g]) =>
								typeof g === "string" ? [{ name, gallery: g }] : [],
							)
						: [];
				const states = opts.state
					? all.filter((s) => s.name === opts.state)
					: all;
				if (opts.state && !states.length)
					problems.push(
						`${kind} "${id}" has no state "${opts.state}"; it has ${all.map((s) => s.name).join(", ") || "none"}`,
					);
				const parts = partsOf(e);
				return {
					kind,
					id,
					file: e.file,
					label: asText(e.fields.label),
					states: states.map((s) => {
						const aria = opts.aria(s.gallery, kind);
						return { ...s, aria, ariaExists: opts.exists(aria) };
					}),
					data: stringsIn(e.fields.data),
					words: wordsOf(m, kind, e),
					why: whyOf(e),
					tests: stringsIn(e.fields.tests),
					...(parts.length ? { parts } : {}),
				};
			}),
	);
	if (!found.length)
		problems.push(`no entry "${id}"; \`registry ls\` lists them`);
	return { found, problems };
}

const none = "(none)";

/** The plain-text answer: why, data, words and tests, then each state with its snapshot. */
export function inspectText(found: readonly Inspection[]): string {
	return found
		.map((f) =>
			[
				`${f.kind} ${f.id}: ${f.label ?? "(no label)"} (${f.file})`,
				`  why: ${f.why ? `${f.why.line} (#${f.why.issue})` : none}`,
				`  data: ${f.data.join(", ") || none}`,
				`  words: ${f.words.map((w) => (w.word ? `${w.field} ${w.word} (${w.id})` : `${w.field} ${w.id}`)).join(", ") || none}`,
				`  tests: ${f.tests.join(", ") || none}`,
				...f.states.map(
					(s) =>
						`  state ${s.name}: gallery ${s.gallery}, aria ${s.ariaExists ? s.aria : `${s.aria} (not recorded)`}`,
				),
				...(f.parts ?? []).flatMap((p) => [
					`  part ${p.name}: ${p.why ?? none}`,
					`    states: ${p.states.map(([s, g]) => `${s} (${g})`).join(", ") || none}`,
					...p.reach.map(([way, does]) => `    ${way}: ${does}`),
				]),
			].join("\n"),
		)
		.join("\n\n");
}
