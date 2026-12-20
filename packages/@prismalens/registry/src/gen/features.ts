// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import {
	fieldAt,
	type Literal,
	type Manifest,
	type ManifestEntry,
	stringsIn,
} from "../manifest.ts";
import { fieldsOf, literal, parse, scopeOf } from "./extract.ts";

/**
 * Things declared outside any kind, read where they already are so no second list exists: a keyed
 * record in one file, or each file's default-exported `call({ meta: { name } })`. Repo-relative.
 */
export type Declared = { readonly kind: string } & (
	| { readonly file: string; readonly record: string }
	| { readonly dir: string; readonly call: string }
);

/** The closed set that lists the places, the kind that holds features, and the field entries name one in. */
const PLACES = "featurePlace";
const FEATURE = "feature";

const isObject = (
	v: Literal | undefined,
): v is { readonly [key: string]: Literal } =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** Entries read from a `declared` source; one that reads nothing is a problem, never an empty place. */
export function readDeclared(
	root: string,
	from: Declared,
): { entries: ManifestEntry[]; problems: string[] } {
	const where = "file" in from ? from.file : from.dir;
	const nothing = (what: string) => ({
		entries: [],
		problems: [
			`[workspace/declared] ${where} ${what}. Fix: point "declared" in registry.workspace.json at where each ${from.kind} is declared.`,
		],
	});
	if (!existsSync(join(root, where))) return nothing("does not exist");
	const read = (f: string) => parse(f, readFileSync(join(root, f), "utf8"));
	if ("file" in from) {
		const scope = scopeOf(read(from.file));
		const record = scope.get(from.record);
		const fields = record && literal(record, scope);
		if (!isObject(fields) || Object.keys(fields).length === 0)
			return nothing(`has no literal record ${from.record}`);
		return {
			entries: Object.entries(fields).map(([id, v]) => ({
				id,
				file: from.file,
				export: from.record,
				fields: isObject(v) ? v : {},
			})),
			problems: [],
		};
	}
	const entries = readdirSync(join(root, from.dir))
		.filter((f) => /\.ts$/.test(f) && !/\.(?:test|spec|d)\.ts$/.test(f))
		.sort()
		.flatMap((f): ManifestEntry[] => {
			const file = posix.join(from.dir, f);
			const sf = read(file);
			for (const st of sf.statements) {
				if (!ts.isExportAssignment(st) || !ts.isCallExpression(st.expression))
					continue;
				const { expression: callee, arguments: args } = st.expression;
				const def = args[0];
				if (
					callee.getText(sf) !== from.call ||
					!def ||
					!ts.isObjectLiteralExpression(def)
				)
					continue;
				const fields = fieldsOf(def, scopeOf(sf));
				const id = fieldAt(fields, "meta.name");
				if (typeof id === "string")
					return [{ id, file, export: "default", fields }];
			}
			return [];
		});
	return entries.length
		? { entries, problems: [] }
		: nothing(`has no default-exported ${from.call}({ meta: { name } })`);
}

interface Place {
	readonly id: string;
	readonly kind: string;
}

const placesOf = (m: Manifest): Place[] =>
	Object.entries(m.closed?.[PLACES]?.members ?? {}).map(([id, v]) => ({
		id,
		kind: String(v.kind),
	}));

const featuresOf = (e: ManifestEntry) => stringsIn(e.fields[FEATURE]);

/** The entries of `place` that name `feature`. */
const inPlace = (m: Manifest, feature: string, place: Place) =>
	(m.entries[place.kind] ?? []).filter((e) => featuresOf(e).includes(feature));

const reasonFor = (feature: ManifestEntry, place: string) => {
	const reason = fieldAt(feature.fields, `none.${place}`);
	return typeof reason === "string" ? reason.trim() : undefined;
};

/** Every place of every feature has an entry or a reason, never both, and every name resolves. */
export function featureProblems(m: Manifest): string[] {
	const features = m.entries[FEATURE];
	if (!features) return [];
	const places = placesOf(m);
	const out: string[] = [];
	const say = (problem: string, fix: string) =>
		out.push(`[feature/map] ${problem}. Fix: ${fix}.`);
	if (!places.length)
		say(`there is no closed set "${PLACES}"`, "define it with defineClosed");
	for (const p of places)
		if (!m.entries[p.kind])
			say(
				`place "${p.id}" reads kind "${p.kind}", which nothing declares`,
				"name a kind, or a `declared` source in registry.workspace.json",
			);
	for (const f of features) {
		for (const p of places) {
			const found = inPlace(m, f.id, p);
			const reason = reasonFor(f, p.id);
			if (!found.length && !reason)
				say(
					`feature "${f.id}" has nothing in ${p.id} and no reason`,
					`set \`feature: "${f.id}"\` on its ${p.kind}, add the missing ${p.kind}, or say why not in none.${p.id}`,
				);
			if (found.length && reason !== undefined)
				say(
					`feature "${f.id}" says why ${p.id} has nothing, but ${p.kind} "${found[0]?.id}" names it`,
					`delete none.${p.id}`,
				);
		}
		for (const id of Object.keys(isObject(f.fields.none) ? f.fields.none : {}))
			if (!places.some((p) => p.id === id))
				say(`feature "${f.id}" none.${id} is no place`, "use a listed place");
		const removal = f.fields.removal;
		if (typeof removal !== "string" || !removal.trim())
			say(
				`feature "${f.id}" does not say what removing it does`,
				"fill removal",
			);
	}
	const known = new Set(features.map((f) => f.id));
	for (const [kind, entries] of Object.entries(m.entries))
		for (const e of entries)
			for (const id of featuresOf(e))
				if (!known.has(id))
					say(
						`${kind} "${e.id}" names feature "${id}", which does not exist`,
						"use an id from `pnpm registry ls feature`",
					);
	return out;
}

/** The surfaces whose menus list an action, so its line says where a person meets it. */
const menusWith = (m: Manifest, action: string) =>
	(m.entries.surface ?? [])
		.filter((s) =>
			["menus.context", "menus.more"].some((p) =>
				stringsIn(fieldAt(s.fields, p)).includes(action),
			),
		)
		.map((s) => s.id);

/** `pnpm registry feature <id>`: every place, what is there or why nothing is, and the removal. */
export function featureMap(m: Manifest, id: string): string | undefined {
	const f = (m.entries[FEATURE] ?? []).find((e) => e.id === id);
	if (!f) return undefined;
	const places = placesOf(m);
	const width = Math.max(...places.map((p) => p.id.length), "removal".length);
	const line = (name: string, text: string) =>
		`  ${name.padEnd(width)}  ${text}`;
	return [
		`${f.id}: ${String(f.fields.label ?? "")}`,
		...places.flatMap((p) => {
			const found = inPlace(m, id, p);
			if (!found.length)
				return [line(p.id, `none: ${reasonFor(f, p.id) ?? "NO REASON GIVEN"}`)];
			return found.map((e, i) => {
				const menus = p.kind === "action" ? menusWith(m, e.id) : [];
				return line(
					i === 0 ? p.id : "",
					`${e.id}${menus.length ? ` (in ${menus.join(", ")})` : ""}`,
				);
			});
		}),
		line("removal", String(f.fields.removal ?? "")),
	].join("\n");
}

/** What `scripts/lib/areas.mjs` answers: the areas some paths reach, or the first path that reaches every area. */
export interface Reach {
	readonly areas: readonly string[];
	readonly all: string | null;
}

/**
 * `pnpm registry touches`: a feature is touched by a changed file that declares one of its entries, or by
 * a reached area that holds one. `areasOf` and `prefix` place a kind's files in the repo.
 */
export function touches(
	m: Manifest,
	paths: readonly string[],
	reach: Reach,
	areasOf: (path: string) => readonly string[],
	prefix: (kind: string) => string,
): string {
	const places = placesOf(m);
	const out = [
		reach.all
			? `areas: all (${reach.all})`
			: `areas: ${reach.areas.join(", ") || "none"}`,
	];
	const maybe: string[] = [];
	for (const f of m.entries[FEATURE] ?? []) {
		const entries = places.flatMap((p) =>
			inPlace(m, f.id, p).map((e) => ({
				place: p.id,
				id: e.id,
				path: posix.join(prefix(p.kind), e.file),
			})),
		);
		const own = posix.join(prefix(FEATURE), f.file);
		const declared = [...new Set([own, ...entries.map((e) => e.path)])].filter(
			(p) => paths.includes(p),
		);
		const areas = [...new Set(entries.flatMap((e) => areasOf(e.path)))].filter(
			(a) => reach.areas.includes(a),
		);
		if (!declared.length && !areas.length) {
			if (reach.all) maybe.push(f.id);
			continue;
		}
		const why = [...declared, ...areas.map((a) => `area ${a}`)];
		out.push(
			`${f.id}, by ${why.join(", ")}`,
			...places.flatMap((p) => {
				const ids = entries.filter((e) => e.place === p.id).map((e) => e.id);
				return ids.length ? [`  re-check ${p.id}: ${ids.join(", ")}`] : [];
			}),
			`  re-check removal: ${String(f.fields.removal ?? "")}`,
		);
	}
	if (maybe.length)
		out.push(`could reach, through every area: ${maybe.join(", ")}`);
	if (out.length === 1) out.push("no feature to re-check");
	return out.join("\n");
}
