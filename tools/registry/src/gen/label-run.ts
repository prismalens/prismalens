// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { posix } from "node:path";
import { labelProblems } from "../../../../packages/wire/src/registry/label.ts";
import { ledgerDiff } from "../ledger.ts";
import { repoPaths, git as runGit } from "./git.ts";
import { PACKAGES_FILE, packageGlobs } from "./guard.ts";
import type { Config } from "./index.ts";
import type { Workspace } from "./workspace.ts";

const git = (cwd: string, args: string[]) =>
	runGit(args, {
		cwd,
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "ignore"],
	});

export type LabelHost = Pick<
	Config,
	| "root"
	| "ratchet"
	| "protected"
	| "label"
	| "budgets"
	| "ledger"
	| "owed"
	| "movedFrom"
>;

const labelList = (labels: string) =>
	labels
		.split(",")
		.map((l) => l.trim())
		.filter(Boolean);

/** The files `range` (from, to) renames, old to new, as paths under `prefix` (a host's repo-relative root). */
function renames(
	cwd: string,
	range: readonly [string, string],
	prefix: string,
): Map<string, string> {
	const parts = git(cwd, [
		"diff",
		"--name-status",
		"--find-renames",
		"-l0",
		"--diff-filter=R",
		"-z",
		...range,
	]).split("\0");
	const under = (p: string) =>
		prefix ? (p.startsWith(`${prefix}/`) ? p.slice(prefix.length + 1) : "") : p;
	const out = new Map<string, string>();
	for (let i = 0; i + 2 < parts.length; i += 3) {
		const from = under(parts[i + 1] ?? "");
		const to = under(parts[i + 2] ?? "");
		if (from && to) out.set(from, to);
	}
	return out;
}

/** Diffs `base...head` and the ratchet at both ends, without checking the head out, then asks whether the PR needs the label. */
export function labelCheck(
	cfg: LabelHost,
	base: string,
	head: string,
	labels: string,
): string[] {
	if (!base) return ["label-check needs --base <sha>"];
	const { prefix } = repoPaths(cfg.root);
	// A host may keep no ratchet; reading "" would `git show` the host's own folder.
	const ratchet = cfg.ratchet ? posix.join(prefix, cfg.ratchet) : "";
	const showAt = (ref: string, path: string) => {
		try {
			return git(cfg.root, ["show", `${ref}:${path}`]);
		} catch {
			return "";
		}
	};
	// Every read compares against the fork point: what the base branch did since is not the PR's.
	const from = git(cfg.root, ["merge-base", base, head]).trim();
	// A moved host's base file is its old one, only once the old one is gone, so no counts are copied.
	const showFrom = (path: string) => {
		const at = showAt(from, path);
		if (at || !cfg.movedFrom || !path.startsWith(`${prefix}/`)) return at;
		const old = posix.join(cfg.movedFrom, path.slice(prefix.length + 1));
		return showAt(head, old) ? "" : showAt(from, old);
	};
	const named = labelList(labels);
	const label = cfg.label ?? "registry-approved";
	const ledgerFile = cfg.ledger ? posix.join(prefix, cfg.ledger.file) : "";
	const ledger =
		ledgerFile && !named.includes(label)
			? ledgerDiff(showFrom(ledgerFile), showAt(head, ledgerFile)).map(
					(p) =>
						`${p}. Fix: undo it, or ask the operator to add the "${label}" label.`,
				)
			: [];
	return [
		...ledger,
		...labelProblems({
			// Without rename detection, a protected path renamed away is listed too.
			// `-z`: a quoted non-ASCII path would match no protected prefix.
			changed: git(cfg.root, [
				"diff",
				"--name-only",
				"--no-renames",
				"-z",
				from,
				head,
			])
				.split("\0")
				.filter(Boolean),
			protectedPaths: cfg.protected ?? [],
			ratchet,
			baseTsv: ratchet ? showFrom(ratchet) : "",
			headTsv: ratchet ? showAt(head, ratchet) : "",
			labels: named,
			renames: renames(cfg.root, [from, head], prefix),
			label,
			...(cfg.owed
				? {
						owed: {
							path: posix.join(prefix, cfg.owed),
							base: showFrom(posix.join(prefix, cfg.owed)),
							head: showAt(head, posix.join(prefix, cfg.owed)),
						},
					}
				: {}),
			budgets: (cfg.budgets ?? []).map((path) => ({
				path,
				base: showFrom(path),
				head: showAt(head, path),
			})),
		}),
	];
}

/** Two hosts naming one old folder would each count its rows: a split, refused. */
export function sharedOrigins(hosts: readonly LabelHost[]): string[] {
	const from = hosts.flatMap((h) => h.movedFrom ?? []);
	return [...new Set(from.filter((f, i) => from.indexOf(f) !== i))].map(
		(f) =>
			`two registry hosts say they moved from ${f}. Fix: one host per old folder.`,
	);
}

/** The workspace guard's label check: its ratchet and protected paths, and the package list it scans. */
export function guardLabelCheck(
	ws: Workspace,
	base: string,
	head: string,
	labels: string,
): string[] {
	const guard = ws.guard;
	if (!guard) return [];
	const label = guard.label ?? "registry-approved";
	const out = labelCheck(
		{
			root: ws.root,
			ratchet: guard.ratchet,
			protected: guard.protected,
			label,
		},
		base,
		head,
		labels,
	);
	if (!base || labelList(labels).includes(label)) return out;
	const globs = (ref: string) => {
		try {
			return JSON.stringify(
				packageGlobs(git(ws.root, ["show", `${ref}:./${PACKAGES_FILE}`])),
			);
		} catch {
			return "";
		}
	};
	const from = git(ws.root, ["merge-base", base, head]).trim();
	if (globs(from) !== globs(head))
		out.push(
			`${PACKAGES_FILE} changes the packages the guard scans. Fix: undo it, or ask the operator to add the "${label}" label.`,
		);
	return out;
}
