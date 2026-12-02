// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Pure helpers of the release journey (docs/contributing/release-journey.md): no process, no network.

/** The installer's receipt: `key=value` lines. */
export function parseReceipt(text) {
	const out = {};
	for (const line of text.split(/\r?\n/)) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

/** The worktrees `git worktree list --porcelain` names, as `{ path, head, branch }`; branch is "" when detached. */
export function parseWorktrees(porcelain) {
	return porcelain
		.split(/\r?\n\r?\n/)
		.map((block) => block.trim())
		.filter(Boolean)
		.map((block) => {
			const field = (key) =>
				block.match(new RegExp(`^${key} (.*)$`, "m"))?.[1] ?? "";
			return {
				path: field("worktree"),
				head: field("HEAD"),
				branch: field("branch"),
			};
		});
}

const SNAPSHOT_LINE = /^\s*-\s+(\S+)\s+"((?:[^"\\]|\\.)*)"\s*\[([^\]]*)\]/;

/**
 * The `@eN` ref of the first enabled line of an `agent-browser snapshot` that has this role and a
 * name matching `name`; null when none does.
 */
export function refOf(snapshot, role, name) {
	const pattern =
		name instanceof RegExp ? name : new RegExp(`^${escapeRegExp(name)}$`);
	for (const line of snapshot.split(/\r?\n/)) {
		const m = line.match(SNAPSHOT_LINE);
		if (!m || m[1] !== role || !pattern.test(m[2])) continue;
		const attrs = m[3].split(/,\s*/);
		const ref = attrs.find((a) => /^ref=e\d+$/.test(a));
		if (ref && !attrs.includes("disabled")) return `@${ref.slice(4)}`;
	}
	return null;
}

/** Every `tab` line of an `agent-browser snapshot`, in order, as `{ name, selected, ref }` (`ref` is `@eN`). */
export function tabsOf(snapshot) {
	const tabs = [];
	for (const line of snapshot.split(/\r?\n/)) {
		const m = line.match(SNAPSHOT_LINE);
		if (m?.[1] !== "tab") continue;
		const attrs = m[3].split(/,\s*/);
		const ref = attrs.find((a) => /^ref=e\d+$/.test(a));
		if (ref)
			tabs.push({
				name: m[2],
				selected: attrs.includes("selected"),
				ref: `@${ref.slice(4)}`,
			});
	}
	return tabs;
}

/** Every `Worked for` button of a thread snapshot: one per finished agent turn. */
export function finishedTurns(snapshot) {
	return (snapshot.match(/button "Worked for [^"]*"/g) ?? []).length;
}

/** The first problem with the checkout the journey must leave alone, or "" when it is untouched. */
export function checkoutProblem(before, after, file) {
	if (after.head !== before.head)
		return `HEAD moved from ${before.head} to ${after.head}`;
	if (after.status !== "")
		return `git status is not clean: ${JSON.stringify(after.status)}`;
	if (after.hasFile) return `${file} exists in the original checkout`;
	if (after.worktrees.length !== before.worktrees.length + 1)
		return `expected ${before.worktrees.length + 1} worktrees, found ${after.worktrees.length}`;
	return "";
}

/** The markdown report of a run: one row per step, then the notes. */
export function renderReport({ version, startedAt, steps, notes }) {
	const mark = { pass: "PASS", fail: "FAIL", skip: "SKIP" };
	const rows = steps.map(
		(s) =>
			`| ${mark[s.status]} | ${s.name} | ${(s.ms / 1000).toFixed(1)}s | ${s.detail.replaceAll("|", "\\|").replace(/\s*\r?\n\s*/g, " ")} |`,
	);
	return [
		`# Release journey on Windows: PrismaLens ${version}`,
		"",
		`Started ${startedAt}.`,
		"",
		"| Result | Step | Time | Detail |",
		"| --- | --- | --- | --- |",
		...rows,
		"",
		...notes,
		"",
	].join("\n");
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
