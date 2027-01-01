// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where a git URL's one copy, its bare mirror, is cloned (#925): `<app data>/repos` unless
 * the user names a folder. A folder named before stays known until no workspace uses its
 * copies, so evidence reads and kept worktrees keep working after a move.
 */
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { isManagedMirror, mirrorHoldsWork } from "@prismalens/agent-host";
import { rmSync } from "../../host/config/held-files.js";
import { homeTree } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { gitEnv } from "./git-env.js";
import { GIT_TIMEOUT_MS, spawnGit } from "./git-spawn.js";

const logger = new Logger("MirrorLocation");

let current: string | null = null;
let past: string[] = [];

export function defaultMirrorRoot(): string {
	return homeTree.repos();
}

function rootOf(location: string | null): string {
	if (!location) return defaultMirrorRoot();
	return resolve(location.replace(/^~(?=$|[\\/])/, homedir()));
}

/** The folder setting, and folders named before it that may still hold copies. */
export function setMirrorLocations(
	location: string | null,
	previous: readonly (string | null)[] = [],
): void {
	current = location;
	past = previous.map(rootOf);
}

/** Where a new copy is cloned. */
export function mirrorRoot(): string {
	return rootOf(current);
}

/** Every folder a copy may be in, the current one first. */
export function mirrorRoots(): string[] {
	return [...new Set([mirrorRoot(), ...past])];
}

const HOLDS_WORK = "it holds a stash or commits its remote does not have";

let registering = 0;
let registrationEpoch = 0;

export async function registeringMirror<T>(work: () => Promise<T>): Promise<T> {
	registering++;
	registrationEpoch++;
	try {
		return await work();
	} finally {
		registering--;
	}
}

/** Mirrors sit at `<root>/<host>/<path...>/<name>-<hash>.git`, the path as deep as the URL's; a copy is never walked into. */
async function mirrorsUnder(root: string): Promise<string[]> {
	if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
	const out: string[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
		const dir = join(root, entry.name);
		if (entry.name.endsWith(".git") && existsSync(join(dir, "HEAD"))) {
			if (await isManagedMirror(dir)) out.push(dir);
		} else out.push(...(await mirrorsUnder(dir)));
	}
	return out;
}

export async function sweepUnusedMirrors(
	referenced: () => Promise<ReadonlySet<string>>,
	signal?: AbortSignal,
): Promise<void> {
	const root = defaultMirrorRoot();
	if (registering || mirrorRoot() !== root) return;
	const epoch = registrationEpoch;
	const mirrors = await mirrorsUnder(root);
	if (!mirrors.length) return;
	const keep = await referenced();
	if (epoch !== registrationEpoch || mirrorRoot() !== root) return;
	for (const mirror of mirrors) {
		if (signal?.aborted) return;
		if (keep.has(mirror)) continue;
		try {
			const admin = join(mirror, "worktrees");
			const inUse = () => existsSync(admin) && readdirSync(admin).length > 0;
			if (inUse()) continue;
			if (await mirrorHoldsWork(mirror, signal)) {
				logger.warn(`Kept the unused copy ${mirror}: ${HOLDS_WORK}`);
				continue;
			}
			// A project or a worktree may have taken it up while git was asked.
			if (signal?.aborted || epoch !== registrationEpoch) return;
			if (inUse()) continue;
			rmSync(mirror, { recursive: true, force: true, maxRetries: 3 });
		} catch (error) {
			if (signal?.aborted) return;
			logger.warn(`Could not clear the unused copy ${mirror}: ${error}`);
		}
	}
}

/**
 * Deletes each copy in a folder no longer the setting once no worktree hangs off it.
 * Answers the past folders still holding a copy; the caller keeps remembering those, and all of
 * them when `signal` stopped it part way.
 */
export async function sweepOldMirrors(signal?: AbortSignal): Promise<string[]> {
	const now = mirrorRoot();
	const still: string[] = [];
	for (const root of past) {
		if (root === now) continue;
		let left = false;
		// The current folder may sit inside an old one; its copies are live, never swept.
		const live = (m: string) => m === now || m.startsWith(now + sep);
		for (const mirror of (await mirrorsUnder(root)).filter((m) => !live(m))) {
			if (signal?.aborted) return [...past];
			try {
				// Drops entries whose worktree folder is gone; a live run's is locked and stays.
				await spawnGit(["worktree", "prune"], {
					cwd: mirror,
					env: gitEnv({ source: "none" }),
					timeoutMs: GIT_TIMEOUT_MS,
				});
				const admin = join(mirror, "worktrees");
				const inUse = () => existsSync(admin) && readdirSync(admin).length > 0;
				if (inUse()) {
					left = true;
					continue;
				}
				const holds = await mirrorHoldsWork(mirror, signal);
				if (signal?.aborted) return [...past];
				if (holds || inUse()) {
					left = true;
					logger.warn(`Kept the old copy ${mirror}: ${HOLDS_WORK}`);
					continue;
				}
				rmSync(mirror, { recursive: true, force: true, maxRetries: 3 });
			} catch (e) {
				if (signal?.aborted) return [...past];
				left = true;
				logger.warn(
					`Could not clear the old copy ${mirror}: ${(e as Error).message}`,
				);
			}
		}
		if (left) still.push(root);
	}
	return still;
}
