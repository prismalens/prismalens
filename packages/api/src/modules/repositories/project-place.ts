// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where a project stands, from its folder's own git files: there or not, its branch and its remote.
 * No git runs, so a list of projects reads in milliseconds.
 */

import { lstat, readFile, stat } from "node:fs/promises";
import { join, parse, resolve } from "node:path";
import type { ProjectPlace } from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import {
	shownRepoUrl,
	UNSHOWN_REPO,
} from "../../core/harness/git-credential.js";
import { parseGitConfig, remoteOf } from "./import/probe.js";
import { remoteKey } from "./import/remote-match.js";

/** A list waits this long for its folders; a drive that sleeps then says `unknown`. */
const LIST_MS = 600;
const FRESH_MS = 5_000;
/** A stalled drive holds a file-system thread each, and the process has four. */
const AT_ONCE = 2;

const text = (path: string) => readFile(path, "utf8").catch(() => null);

/** `owner/repository` on its host, as the address has it; null for a folder used as a remote. */
export function remoteName(url: string | null): ProjectPlace["remote"] {
	const shown = url && shownRepoUrl("url", url);
	const key = shown && shown !== UNSHOWN_REPO ? remoteKey(shown) : null;
	if (!shown || !key) return undefined;
	const { host, pathname } = new URL(key);
	const path = decodeURIComponent(pathname.slice(1));
	// The key lowers a name GitHub ignores the case of; the address keeps the owner's own spelling.
	const at = shown.toLowerCase().lastIndexOf(path.toLowerCase());
	return {
		host,
		name: at < 0 ? path : shown.slice(at, at + path.length),
		url: key,
	};
}

/** The drive or mount a folder that is gone would be on; null when it is this system's own. */
function driveOf(path: string): string | null {
	if (process.platform === "win32") return parse(path).root;
	return (
		/^(\/Volumes\/[^/]+|\/run\/media\/[^/]+\/[^/]+|\/media\/[^/]+\/[^/]+|\/mnt\/[^/]+)/.exec(
			path,
		)?.[1] ?? null
	);
}

async function readPlace(path: string): Promise<ProjectPlace> {
	const own = await stat(path).catch((e: NodeJS.ErrnoException) => {
		if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
		throw e;
	});
	if (!own?.isDirectory()) {
		const drive = driveOf(path);
		const away = drive && !(await stat(drive).catch(() => null));
		return { state: away ? "away" : "gone", branch: null };
	}
	const dotGit = join(path, ".git");
	const git = await lstat(dotGit).catch(() => null);
	if (!git) return { state: "here", branch: null };
	const points = git.isDirectory()
		? null
		: /^gitdir:\s*(.+)$/m.exec((await text(dotGit)) ?? "")?.[1]?.trim();
	const gitDir = points ? resolve(path, points) : dotGit;
	const [head, commondir] = await Promise.all([
		text(join(gitDir, "HEAD")),
		text(join(gitDir, "commondir")),
	]);
	const common = commondir ? resolve(gitDir, commondir.trim()) : gitDir;
	const config = await text(join(common, "config"));
	const branch = /^ref: refs\/heads\/(.+)$/m.exec(head ?? "")?.[1]?.trim();
	// Git with the reftable format keeps no branch in this file.
	const known = branch && branch !== ".invalid" ? branch : null;
	const remote = config
		? remoteName(remoteOf(parseGitConfig(config)))
		: undefined;
	const empty =
		known !== null &&
		!(await text(join(common, "refs", "heads", ...known.split("/")))) &&
		!(await text(join(common, "packed-refs")))?.includes(
			` refs/heads/${known}\n`,
		);
	return {
		state: "here",
		branch: known,
		...(empty ? { empty } : {}),
		...(remote ? { remote } : {}),
	};
}

const held = new Map<string, { at: number; place: ProjectPlace }>();
const reading = new Map<string, Promise<ProjectPlace>>();
const queue: (() => void)[] = [];
let running = 0;

function next() {
	while (running < AT_ONCE && queue.length) {
		running++;
		queue.shift()?.();
	}
}

function read(path: string): Promise<ProjectPlace> {
	const now = reading.get(path);
	if (now) return now;
	const work = new Promise<void>((go) => {
		queue.push(go);
		next();
	})
		.then(() => readPlace(path))
		.then((place) => {
			held.set(path, { at: clock.now(), place });
			return place;
		})
		.catch((): ProjectPlace => ({ state: "unknown", branch: null }))
		.finally(() => {
			running--;
			reading.delete(path);
			next();
		});
	reading.set(path, work);
	return work;
}

/** One folder's place; past `ms` the last one known, else `unknown`, while the read goes on. */
export async function placeOf(
	path: string,
	ms = LIST_MS,
): Promise<ProjectPlace> {
	const had = held.get(path);
	if (had && clock.now() - had.at < FRESH_MS) return had.place;
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<ProjectPlace>((done) => {
		timer = clock.setTimeout(
			() => done(had?.place ?? { state: "unknown", branch: null }),
			ms,
		);
	});
	return Promise.race([read(path), late]).finally(() =>
		clock.clearTimeout(timer),
	);
}

/** A change made here shows at once. */
export const forgetPlace = (path: string) => held.delete(path);
