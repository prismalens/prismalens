// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStartSubject } from "@prismalens/contracts";

/** Per browser, like recent project sources: a convenience, never a default (#1101). */
const KEY = "pl.lastSubject";

export function rememberSubject(subject: ThreadStartSubject): void {
	if (subject.kind !== "project") return;
	try {
		localStorage.setItem(KEY, `project:${subject.repositoryId}`);
	} catch {}
}

export function lastSubject(): string | null {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
}

interface Named {
	id: string;
	name: string;
}

/** The subject menu's order: the last-used project first, so picking it again is one click. A stale value is ignored. */
export function subjectMenu(
	projects: Named[],
	last: string | null,
): {
	first: { value: string; name: string } | null;
	projects: Named[];
} {
	const hit = projects.find((p) => `project:${p.id}` === last);
	if (!hit) return { first: null, projects };
	return {
		first: { value: `project:${hit.id}`, name: hit.name },
		projects: projects.filter((p) => p !== hit),
	};
}

/** With one project and no subject chosen, that project: nothing else could be meant. */
export function onlyProject<T extends { id: string }>(
	projects: T[],
	chosen: {
		project?: string;
		none?: boolean;
		incident?: boolean;
	},
): T | undefined {
	return projects.length === 1 &&
		!chosen.project &&
		!chosen.none &&
		!chosen.incident
		? projects[0]
		: undefined;
}

/** A project's name without its owner, so a long one never outweighs the question; whole when two share it. */
export function shortName(name: string, projects: Named[]): string {
	const last = (n: string) => n.slice(n.lastIndexOf("/") + 1);
	const same = projects.filter((p) => last(p.name) === last(name));
	return same.length > 1 ? name : last(name);
}
