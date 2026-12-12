// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Every path a writer uses inside the home `H` (fslayout1 §4). Each opens `H` first, so
 * `home.json` is always the first file in it; `scripts/check-home-joins.mjs` keeps writers here.
 */

import { type Dirent, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureAppDataDir } from "./app-data.js";
import { openHome } from "./home-marker.js";

const at = (...parts: string[]): string => join(ensureAppDataDir(), ...parts);
const browser = (kind: "web" | "desktop"): string => {
	const home = ensureAppDataDir();
	return join(home, "data", "browser", kind, openHome(home).instanceId);
};

/** Relative to a home given by path, for code that reads a home it doesn't open. */
export const DATABASE_FILE = join("data", "prismalens.db");
export const BACKUPS_DIR = join("data", "backups");
/** Rows 9-10 of fslayout1 §4, relative to a home: the update code is handed the home's path. */
export const UPDATE_PATHS = {
	channel: join("config", "channel.json"),
	check: join("cache", "update", "check.json"),
	checkNightlyPackage: join("cache", "update", "check-nightly-package.json"),
	releaseNotes: join("cache", "update", "release-notes.json"),
	handoff: join("state", "update", "handoff.json"),
	result: join("state", "update", "result.json"),
	outcome: join("state", "update", "outcome.json"),
	trial: join("state", "update", "trial"),
} as const;

/** `home/rel` for a writer handed the home's path: opens the home first, then creates `rel`'s folder. */
export function homeFile(home: string, rel: string): string {
	openHome(home);
	const file = join(home, rel);
	mkdirSync(dirname(file), { recursive: true });
	return file;
}

export const homeTree = {
	/** `H/data/prismalens.db`, with its `-wal` and `-shm` beside it; `H/data` is created, as SQLite won't. */
	database: (): string => {
		mkdirSync(at("data"), { recursive: true });
		return at(DATABASE_FILE);
	},
	/** `H/data/backups`: one copy per migration run, `prismalens.<from>-<to>.<ms>.db`. */
	backups: (): string => at(BACKUPS_DIR),
	/** `H/data/attachments`: uploaded files, by attachment id. */
	attachments: (): string => at("data", "attachments"),
	/** `H/data/runs[/<id>]`: what a run leaves for the user: transcript, attachment copies. */
	dataRuns: (id?: string): string =>
		id === undefined ? at("data", "runs") : at("data", "runs", id),
	/** `H/state/runs[/<id>]`: the run's agent config, home, gh and harness receipts. */
	stateRuns: (id?: string): string =>
		id === undefined ? at("state", "runs") : at("state", "runs", id),
	/** `H/data/snapshots`: git snapshot stores, one folder per run. */
	snapshots: (): string => at("data", "snapshots"),
	/** `H/data/browser/web/<instanceId>`: the built-in browser's Playwright profile. */
	browserWeb: (): string => browser("web"),
	/** `H/data/browser/desktop/<instanceId>`: reserved for the desktop's guest session. */
	browserDesktop: (): string => browser("desktop"),
	/** `H/tmp`: git probes run in it and ACP probes make their scratch in it; created unless `create` is false. */
	tmp: (create = true): string => {
		const dir = at("tmp");
		if (create) mkdirSync(dir, { recursive: true });
		return dir;
	},
	/** `H/repos`: bare mirrors of URL sources. */
	repos: (): string => at("repos"),
	/** `H/worktrees`: the default root of run checkouts. */
	worktrees: (): string => at("worktrees"),
	/** `H/cache/images`. */
	imageCache: (): string => at("cache", "images"),
};

/** The backup files in `dir`, newest first by the `<ms>` in `prismalens.<from>-<to>.<ms>.db`. */
export function backupsNewestFirst(
	dir: string,
): { name: string; at: number }[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	// Migration names hold neither "." nor "-", so each side of the pair is one run of other characters.
	return entries
		.filter((e) => e.isFile())
		.map((e) => ({
			name: e.name,
			at: Number(/^prismalens\.[^.-]+-[^.-]+\.(\d+)\.db$/.exec(e.name)?.[1]),
		}))
		.filter((b) => Number.isFinite(b.at))
		.sort((a, b) => b.at - a.at);
}
