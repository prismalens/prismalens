// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Every path a writer uses inside the home `H` (fslayout1 §4). Each opens `H` first, so
 * `home.json` is always the first file in it; `scripts/check-home-joins.mjs` keeps writers here.
 */

import { execFile } from "node:child_process";
import { type Dirent, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unlink } from "../held-files.js";
import { ensureAppDataDir } from "./app-data.js";
import {
	type CleanMode,
	cleanHomeCaches,
	cleanRunFiles,
	type RunClass,
	removeEntry,
} from "./home-clean.js";
import { openHome, readHomeMarker } from "./home-marker.js";

export {
	cleanHomeCaches,
	cleanRunFiles,
	deleteRunData,
	type RunClass,
} from "./home-clean.js";

const at = (...parts: string[]): string => join(ensureAppDataDir(), ...parts);
const browser = (kind: "web" | "desktop"): string => {
	const home = ensureAppDataDir();
	return join(home, "data", "browser", kind, openHome(home).instanceId);
};

/** Relative to a home given by path, for code that reads a home it doesn't open. */
export const DATABASE_FILE = join("data", "prismalens.db");
/** A whole database waiting to replace `DATABASE_FILE`: the next migration run finishes that restore. */
export const STAGED_RESTORE_FILE = `${DATABASE_FILE}.restore`;
export const BACKUPS_DIR = join("data", "backups");
export const SERVICE_LOG_CAP = 8 * 1024 * 1024;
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
	runWarnings: (home = ensureAppDataDir()): string =>
		join(home, "state", "leftover-warnings.count"),
	/** `H/data/prismalens.db`, with its `-wal` and `-shm` beside it; `H/data` is created, as SQLite won't. */
	database: (): string => {
		mkdirSync(at("data"), { recursive: true });
		return at(DATABASE_FILE);
	},
	/** `H/data/backups`: one copy per migration run, `prismalens.<from>-<to>.<ms>.db`. */
	backups: (): string => at(BACKUPS_DIR),
	/** `H/data/attachments`: uploaded files, by attachment id. */
	attachments: (): string => at("data", "attachments"),
	/** `H/data/ended-sign-ins.json`: tool-server sign-ins that ended, so a restored database brings none back. */
	endedSignIns: (): string => at("data", "ended-sign-ins.json"),
	/** `H/data/runs[/<id>]`: what a run leaves for the user: transcript, attachment copies. */
	dataRuns: (id?: string): string =>
		id === undefined ? at("data", "runs") : at("data", "runs", id),
	/** `H/state/runs[/<id>]`: the run's agent config, home, gh and harness receipts. */
	stateRuns: (id?: string, home = ensureAppDataDir()): string =>
		join(home, "state", "runs", id ?? ""),
	/** `H/state/ended-sign-ins.json`: connected apps' sign-ins that ended, apart from `H/data` so putting that back keeps it. */
	endedAppSignIns: (): string => {
		mkdirSync(at("state"), { recursive: true });
		return at("state", "ended-sign-ins.json");
	},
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
	worktrees: (home = ensureAppDataDir()): string => join(home, "worktrees"),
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

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function excludeTransientFiles(home: string): void {
	if (process.platform !== "darwin") return;
	const dirs = ["cache", "tmp", "run"]
		.map((name) => join(home, name))
		.filter((dir) => entry(dir)?.isDirectory());
	if (dirs.length)
		execFile(
			"/usr/bin/tmutil",
			["addexclusion", ...dirs],
			{ timeout: 5000, windowsHide: true },
			() => {},
		);
}

export async function capServiceLog(home: string): Promise<number> {
	const logs = join(home, "logs");
	if (!entry(logs)?.isDirectory()) return 0;
	const log = join(logs, "service.log");
	const current = entry(log);
	if (
		!current?.isFile() ||
		current.nlink !== 1 ||
		current.size <= SERVICE_LOG_CAP
	)
		return 0;
	const previous = `${log}.1`;
	const old = entry(previous);
	if (old && !old.isFile()) return 0;
	const file = await open(log, "r+");
	try {
		const opened = await file.stat();
		if (opened.dev !== current.dev || opened.ino !== current.ino) return 0;
		const tail = Buffer.alloc(SERVICE_LOG_CAP);
		const offset = opened.size - tail.length;
		if (offset <= 0) return 0;
		const { bytesRead } = await file.read(tail, 0, tail.length, offset);
		if (bytesRead !== tail.length) return 0;
		if (old) await unlink(previous);
		await writeFile(previous, tail, { flag: "wx", mode: 0o600 });
		await file.truncate(0);
		return offset + (old?.size ?? 0);
	} finally {
		await file.close();
	}
}

export async function cleanHome(
	home: string,
	mode: CleanMode,
	classify: (id: string) => Promise<RunClass>,
): Promise<number> {
	if (mode === "inspect") {
		if (!readHomeMarker(home)) return 0;
	} else openHome(home);
	if (mode === "automatic") excludeTransientFiles(home);
	const retained =
		mode === "automatic"
			? await retainHomeFiles(home)
			: await pruneBackups(home, mode);
	const now = Date.now();
	const caches = await cleanHomeCaches(home, mode, now, tmpdir());
	return retained + caches + (await cleanRunFiles(home, mode, now, classify));
}

export async function retainHomeFiles(home: string): Promise<number> {
	let backups: number;
	let log: number;
	try {
		backups = await pruneBackups(home, "automatic");
	} finally {
		log = await capServiceLog(home);
	}
	return backups + log;
}

async function pruneBackups(home: string, mode: CleanMode): Promise<number> {
	let freed = 0;
	const backups = join(home, BACKUPS_DIR);
	if (
		!entry(join(home, "data"))?.isDirectory() ||
		!entry(backups)?.isDirectory()
	)
		return freed;
	for (const { name } of backupsNewestFirst(backups).slice(3)) {
		const path = join(backups, name);
		const backup = entry(path);
		if (!backup?.isFile()) continue;
		if (mode !== "inspect" && !(await removeEntry(path))) continue;
		freed += backup.size;
	}
	return freed;
}
