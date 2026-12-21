// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	FIRST_ROOTS_MAX,
	type MemberBranches,
	type ProjectSettings,
} from "@prismalens/contracts";
import { shortPaths } from "./WorkspacePicker";

/** One repository a new thread can open, in the project's order. */
export interface RepoRow {
	id: string;
	name: string;
	path: string;
	missing: boolean;
}

/** The repositories a thread can open: the project's, less those it ignores. */
export function repoRows(
	settings: Pick<ProjectSettings, "members">,
): RepoRow[] {
	const usable = settings.members.filter((m) => !m.ignored);
	const names = shortPaths(usable.map((m) => m.path));
	return usable.map((m) => ({
		id: m.id,
		name: names.get(m.path) ?? m.path,
		path: m.path,
		missing: m.missing,
	}));
}

/**
 * What a new thread selects before the person touches it: the last selection here, else every
 * repository on this computer while there are few. A repository found later never joins by itself.
 */
export function firstRoots(
	settings: Pick<ProjectSettings, "members" | "lastRoots">,
): string[] {
	const rows = repoRows(settings);
	if (settings.lastRoots?.length) {
		const last = new Set(settings.lastRoots);
		const kept = rows.filter((r) => last.has(r.id)).map((r) => r.id);
		if (kept.length) return kept;
	}
	const here = rows.filter((r) => !r.missing);
	return here.length > FIRST_ROOTS_MAX ? [] : here.map((r) => r.id);
}

/** A checkout's branch and its uncommitted work, as My checkout will find it. */
export function checkoutLine(state: MemberBranches): string {
	const { staged, unstaged, untracked } = state.changes;
	const parts = [
		staged && `${staged} staged`,
		unstaged && `${unstaged} unstaged`,
		untracked && `${untracked} untracked`,
	].filter(Boolean);
	return `${state.current ?? "Detached"} · ${parts.length ? parts.join(", ") : "no changes"}`;
}

/** One or two names, else a count. */
export function repoSummary(
	rows: readonly RepoRow[],
	chosen: readonly string[],
	bases: Readonly<Record<string, string>> = {},
): string {
	const names = rows
		.filter((r) => chosen.includes(r.id))
		.map((r) => (bases[r.id] ? `${r.name} from ${bases[r.id]}` : r.name));
	if (!names.length) return "No repositories";
	if (names.length <= 2) return names.join(", ");
	const refs = [...new Set(chosen.flatMap((id) => bases[id] ?? []))];
	const from = !refs.length
		? ""
		: refs.length === 1
			? `, some from ${refs[0]}`
			: ", from several branches";
	return `${names.length} repositories${from}`;
}
