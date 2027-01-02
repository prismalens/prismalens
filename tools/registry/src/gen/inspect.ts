// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	Literal,
	Manifest,
} from "../../../../packages/wire/src/registry/manifest.ts";

export interface InspectedState {
	readonly name: string;
	readonly gallery: string;
}

/** What `registry inspect` answers about one entry: where it is defined and the gallery states that draw it. */
export interface Inspection {
	readonly kind: string;
	readonly id: string;
	readonly file: string;
	readonly label: string | null;
	readonly states: readonly InspectedState[];
}

export interface InspectOptions {
	readonly state?: string;
}

const asText = (v: Literal | undefined) => (typeof v === "string" ? v : null);

/** Every entry with this id, in any kind; `state` keeps one of its gallery states. */
export function inspect(
	m: Manifest,
	id: string,
	opts: InspectOptions = {},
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
				return {
					kind,
					id,
					file: e.file,
					label: asText(e.fields.label),
					states,
				};
			}),
	);
	if (!found.length)
		problems.push(`no entry "${id}"; \`registry ls\` lists them`);
	return { found, problems };
}

/** The plain-text answer: the entry, then each state. */
export function inspectText(found: readonly Inspection[]): string {
	return found
		.map((f) =>
			[
				`${f.kind} ${f.id}: ${f.label ?? "(no label)"} (${f.file})`,
				...f.states.map((s) => `  state ${s.name}: gallery ${s.gallery}`),
			].join("\n"),
		)
		.join("\n\n");
}
