// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Dirent, Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	type CanonicalEvent,
	callWork,
	fileVerb,
	type RunWorkspace,
	THREAD_FILE_MAX_BYTES,
	THREAD_FILES_FOUND_MAX,
	type ThreadFile,
	type ThreadFilesEdited,
	type ThreadFilesFound,
	type ThreadFolder,
	threadFileAt,
	threadFolders,
} from "@prismalens/wire";
import { isOwnSidecar } from "../../agents/harness/run-worktree.js";
import * as clock from "../../host/clock.js";
import { existingInsideRoot } from "../../projects/run-workspaces/editors.js";

/** A second change this soon after the first can carry the same time, on a disk that keeps coarse ones. */
const SETTLED_MS = 3000;

function stampOf(st: Stats): string | null {
	const age = clock.now() - st.mtimeMs;
	return age > SETTLED_MS ? `${st.mtimeMs}:${st.size}` : null;
}

type Missing = {
	state: "unavailable";
	reason: "gone" | "outside" | "unreadable";
};

/** Only a missing file is `gone`: one the system refuses to open is still there. */
const whyNot = (e: NodeJS.ErrnoException) =>
	e.code === "ENOENT" || e.code === "ENOTDIR" ? "gone" : "unreadable";

/** Where a path of one root is on disk; a link out of the thread's folder is never followed. */
async function placeOf(
	ws: RunWorkspace,
	root: string,
	path?: string,
): Promise<string | Missing> {
	const dir = threadFolders(ws).find((f) => f.root === root)?.dir;
	if (!dir) return { state: "unavailable", reason: "gone" };
	const at = await existingInsideRoot(dir, path);
	if (at) return at;
	const there = await stat(join(dir, path ?? "")).catch(whyNot);
	const outside = path ? "outside" : "gone";
	return {
		state: "unavailable",
		reason: typeof there === "string" ? there : outside,
	};
}

/** What git and PrismaLens keep beside the person's files. */
function hidden(ws: RunWorkspace, dir: string, name: string): boolean {
	if (name === ".git") return true;
	if (ws.layout !== "multi" || resolve(dir) !== resolve(ws.cwd)) return false;
	// The folder several worktrees share: each is a root of its own, and its record is ours.
	return (
		ws.repos.some((r) => resolve(r.dir) === resolve(dir, name)) ||
		isOwnSidecar(join(dir, name))
	);
}

const isFolder = async (
	ws: RunWorkspace,
	root: string,
	path: string,
	e: Dirent,
) => {
	if (!e.isSymbolicLink()) return e.isDirectory();
	const at = await placeOf(ws, root, path);
	return (
		typeof at === "string" &&
		!!(await stat(at).catch(() => null))?.isDirectory()
	);
};

/** One folder's names, from disk. */
export async function listThreadFolder(
	ws: RunWorkspace,
	{ root, path, since }: { root: string; path?: string; since?: string },
): Promise<ThreadFolder> {
	const dir = await placeOf(ws, root, path);
	// A thread's own folder is removed while it holds nothing, and made again for its next turn.
	if (ws.layout === "unmapped" && !path && typeof dir !== "string")
		return { state: "ok", folders: [], files: [], stamp: null };
	if (typeof dir !== "string") return dir;
	const st = await stat(dir).catch(whyNot);
	if (typeof st === "string") return { state: "unavailable", reason: st };
	if (!st.isDirectory()) return { state: "unavailable", reason: "gone" };
	const stamp = stampOf(st);
	if (stamp && stamp === since) return { state: "same" };
	const entries = await readdir(dir, { withFileTypes: true }).catch(whyNot);
	if (typeof entries === "string")
		return { state: "unavailable", reason: entries };
	const folders: string[] = [];
	const files: string[] = [];
	await Promise.all(
		entries.map(async (e) => {
			if (hidden(ws, dir, e.name)) return;
			const at = path ? `${path}/${e.name}` : e.name;
			((await isFolder(ws, root, at, e)) ? folders : files).push(e.name);
		}),
	);
	return { state: "ok", folders: folders.sort(), files: files.sort(), stamp };
}

/** One file's text, from disk. */
export async function readThreadFile(
	ws: RunWorkspace,
	{ root, path, since }: { root: string; path: string; since?: string },
): Promise<ThreadFile> {
	const at = await placeOf(ws, root, path);
	if (typeof at !== "string") return at;
	// Asked before opening: opening a pipe would wait for its writer.
	const st = await stat(at).catch(whyNot);
	if (typeof st === "string") return { state: "unavailable", reason: st };
	if (!st.isFile()) return { state: "unavailable", reason: "not-a-file" };
	const stamp = stampOf(st);
	if (stamp && stamp === since) return { state: "same" };
	if (st.size > THREAD_FILE_MAX_BYTES)
		return { state: "unavailable", reason: "too-large" };
	const file = await open(at, "r").catch(whyNot);
	if (typeof file === "string") return { state: "unavailable", reason: file };
	try {
		const bytes = await file.readFile();
		if (bytes.subarray(0, 8000).includes(0))
			return { state: "unavailable", reason: "binary" };
		return { state: "ok", contents: new TextDecoder().decode(bytes), stamp };
	} finally {
		await file.close();
	}
}

/** Folders read at once: a disk answers many small reads side by side. */
const READ_AT_ONCE = 64;
/** A walk stops here, nearest files first, so a whole drive as a folder still answers. */
const WALK_MAX_FILES = 500_000;
/** Letters typed one after another search one walk. */
const WALK_KEPT_MS = 10_000;

/** Every file under `dir`, nearest first; a linked folder is not entered. */
async function walk(ws: RunWorkspace, dir: string): Promise<string[]> {
	const files: string[] = [];
	const folders = [""];
	for (let i = 0; i < folders.length && files.length < WALK_MAX_FILES; ) {
		const some = folders.slice(i, i + READ_AT_ONCE);
		i += some.length;
		const read = await Promise.all(
			some.map(async (path) => {
				const at = path ? join(dir, path) : dir;
				const entries = await readdir(at, { withFileTypes: true }).catch(
					() => [],
				);
				return Promise.all(
					entries.map(async (e) => {
						if (hidden(ws, at, e.name)) return null;
						const file = e.isSymbolicLink()
							? !!(await stat(join(at, e.name)).catch(() => null))?.isFile()
							: e.isFile();
						return file || e.isDirectory()
							? { path: path ? `${path}/${e.name}` : e.name, file }
							: null;
					}),
				);
			}),
		);
		for (const e of read.flat()) if (e) (e.file ? files : folders).push(e.path);
	}
	return files;
}

/** The files of each folder searched lately; a walk in progress is shared. */
const walked = new Map<string, Promise<string[]>>();
function filesOf(ws: RunWorkspace, dir: string): Promise<string[]> {
	const had = walked.get(dir);
	if (had) return had;
	const files = walk(ws, dir);
	walked.set(dir, files);
	void files.finally(() =>
		clock.setTimeout(() => walked.delete(dir), WALK_KEPT_MS).unref(),
	);
	return files;
}

/** Lower is better: the name starts with it, the name holds it, only its folders do. Null is no match. */
function rank(path: string, words: readonly string[]): number | null {
	const low = path.toLowerCase();
	if (!words.every((w) => low.includes(w))) return null;
	const name = low.slice(low.lastIndexOf("/") + 1);
	const first = words[0] as string;
	const by = name.startsWith(first) ? 0 : name.includes(first) ? 1 : 2;
	// Installed packages outnumber a project's own files.
	return /(^|\/)node_modules\//.test(low) ? by + 3 : by;
}

/** Files whose path holds every word of `q`, in all of the thread's folders. */
export async function searchThreadFiles(
	ws: RunWorkspace,
	q: string,
): Promise<ThreadFilesFound> {
	const words = q.toLowerCase().replaceAll("\\", "/").split(/\s+/);
	const found = (
		await Promise.all(
			threadFolders(ws).map(async ({ root, dir }) =>
				(
					await filesOf(ws, dir)
				).flatMap((path) => {
					const by = rank(path, words);
					return by === null ? [] : [{ root, path, by }];
				}),
			),
		)
	).flat();
	found.sort((a, b) => a.by - b.by || a.path.length - b.path.length);
	return {
		files: found
			.slice(0, THREAD_FILES_FOUND_MAX)
			.map(({ root, path }) => ({ root, path })),
		total: found.length,
	};
}

/** The files the agent's edits named, by what they last did; one it deleted is left out. */
export function editedThreadFiles(
	ws: RunWorkspace,
	events: readonly CanonicalEvent[],
): ThreadFilesEdited {
	const worked = new Set(
		events.flatMap((e) =>
			e.kind === "tool_result" && e.result.ok ? [e.result.toolCallId] : [],
		),
	);
	const files = new Map<string, ThreadFilesEdited["files"][number]>();
	for (const e of events) {
		if (e.kind !== "agent_step") continue;
		for (const call of e.toolCalls) {
			const work = worked.has(call.toolCallId) ? callWork(call) : null;
			const at =
				work?.did === "edited" && work.path
					? threadFileAt(ws, work.path)
					: null;
			if (!at) continue;
			const key = `${at.root}\0${at.path}`;
			const verb = fileVerb(call.name);
			if (verb === "delete") files.delete(key);
			else if (!files.has(key))
				files.set(key, { ...at, how: verb === "write" ? "added" : "modified" });
		}
	}
	return { files: [...files.values()] };
}
