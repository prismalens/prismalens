// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { posix } from "node:path";
import { growthProblems } from "../../../../packages/wire/src/registry/growth.ts";
import { ledgerDiff } from "../ledger.ts";
import { repoPaths, git as runGit } from "./git.ts";
import type { Config } from "./index.ts";
import type { Workspace } from "./workspace.ts";

const git = (cwd: string, args: string[]) =>
	runGit(args, {
		cwd,
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "ignore"],
	});

export type GrowthHost = Pick<
	Config,
	"root" | "ratchet" | "budgets" | "ledger" | "owed" | "movedFrom"
>;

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

/** Diffs `base...head` and the ratchet at both ends, without checking the head out, then names what the PR grew. */
export function growthCheck(
	cfg: GrowthHost,
	base: string,
	head: string,
): string[] {
	if (!base) return ["growth-check needs --base <sha>"];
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
	const ledgerFile = cfg.ledger ? posix.join(prefix, cfg.ledger.file) : "";
	const ledger = ledgerFile
		? ledgerDiff(showFrom(ledgerFile), showAt(head, ledgerFile)).map(
				(p) =>
					`${p}. Fix: undo it; saved data still holds the id, so rename through \`aliases\`.`,
			)
		: [];
	return [
		...ledger,
		...growthProblems({
			ratchet,
			baseTsv: ratchet ? showFrom(ratchet) : "",
			headTsv: ratchet ? showAt(head, ratchet) : "",
			renames: renames(cfg.root, [from, head], prefix),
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
export function sharedOrigins(hosts: readonly GrowthHost[]): string[] {
	const from = hosts.flatMap((h) => h.movedFrom ?? []);
	return [...new Set(from.filter((f, i) => from.indexOf(f) !== i))].map(
		(f) =>
			`two registry hosts say they moved from ${f}. Fix: one host per old folder.`,
	);
}

/** The workspace guard's growth check: its ratchet. */
export function guardGrowthCheck(
	ws: Workspace,
	base: string,
	head: string,
): string[] {
	return ws.guard
		? growthCheck({ root: ws.root, ratchet: ws.guard.ratchet }, base, head)
		: [];
}
