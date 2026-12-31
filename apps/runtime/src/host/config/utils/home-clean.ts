// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { rmdir, unlink } from "../held-files.js";
import { inside } from "./home-paths.js";

const HOUR = 3_600_000;
export const SECRET_DIRECTORY_PREFIX = "pl-secret-";
const IMAGE_LIMIT = 256 * 1024 * 1024;

function missing(error: NodeJS.ErrnoException) {
	if (error.code !== "ENOENT") throw error;
	return undefined;
}

async function inspect(path: string) {
	return lstat(path).catch(missing);
}

async function entries(path: string) {
	return (await readdir(path).catch(missing)) ?? [];
}

const removals = new Map<string, Promise<boolean>>();

export async function removeEntry(path: string, directory = false) {
	const pending = removals.get(path);
	if (pending) {
		await pending;
		return false;
	}
	const work = removeOnce(path, directory).finally(() => removals.delete(path));
	removals.set(path, work);
	return work;
}

async function removeOnce(path: string, directory: boolean) {
	try {
		if (directory) await rmdir(path);
		else await unlink(path);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return false;
		if (code === "EPERM" && !(await inspect(path))) return false;
		throw error;
	}
}

async function children(dir: string): Promise<string[]> {
	return (await inspect(dir))?.isDirectory() ? entries(dir) : [];
}

export type CleanMode = "manual" | "automatic" | "inspect";

async function cleanTree(path: string, mode: CleanMode): Promise<number> {
	const info = await inspect(path);
	if (!info) return 0;
	if (info.isDirectory()) {
		let bytes = 0;
		for (const name of await entries(path))
			bytes += await cleanTree(join(path, name), mode);
		if (mode !== "inspect") await removeEntry(path, true);
		return bytes;
	}
	if (mode !== "inspect" && !(await removeEntry(path))) return 0;
	return info.isFile() && info.nlink === 1 ? info.size : 0;
}

export type RunClass = "active" | "recoverable" | "settled" | "missing";

const validId = /^[A-Za-z0-9_-]+$/;

async function realFolder(path: string): Promise<boolean> {
	const info = await inspect(path);
	return !info || info.isDirectory();
}

export async function deleteRunData(home: string, id: string): Promise<void> {
	const data = join(home, "data");
	if (!validId.test(id) || !(await realFolder(data))) return;
	for (const kind of ["runs", "snapshots"]) {
		const root = join(data, kind);
		if (await realFolder(root)) await cleanTree(join(root, id), "automatic");
	}
}

export async function cleanRunFiles(
	home: string,
	mode: CleanMode,
	now: number,
	classify: (id: string) => Promise<RunClass>,
): Promise<number> {
	const state = join(home, "state", "runs");
	if (!(await realFolder(join(home, "state"))) || !(await realFolder(state)))
		return 0;
	const candidates = new Map<string, string[]>();
	for (const id of await children(state)) {
		if (validId.test(id)) candidates.set(id, []);
	}
	const data = join(home, "data");
	if (mode === "automatic" && (await realFolder(data))) {
		for (const kind of ["runs", "snapshots"]) {
			const root = join(data, kind);
			for (const id of await children(root)) {
				if (!validId.test(id)) continue;
				const path = join(root, id);
				const info = await inspect(path);
				if (info?.isDirectory() && now - info.mtimeMs > 7 * 24 * HOUR)
					candidates.set(id, [...(candidates.get(id) ?? []), path]);
			}
		}
	}
	let freed = 0;
	for (const [id, stale] of candidates) {
		const dir = join(state, id);
		if (!(await realFolder(dir))) continue;
		const entries = await children(dir);
		if (entries.includes("harness.pid") || entries.includes("harness.left"))
			continue;
		const disposable = entries.filter((name) =>
			["config", "gh", "home"].includes(name),
		);
		// What the agent of a thread with no repository made: it goes only with its thread.
		const scratch = entries.filter((name) => name === "unmapped");
		if (!disposable.length && !stale.length && !scratch.length) continue;
		const status = await classify(id);
		if (status !== "settled" && status !== "missing") continue;
		for (const name of disposable)
			freed += await cleanTree(join(dir, name), mode);
		if (status === "missing") {
			for (const name of scratch)
				freed += await cleanTree(join(dir, name), mode);
			for (const path of stale) freed += await cleanTree(path, mode);
		}
	}
	return freed;
}

async function trimImages(dir: string, now: number): Promise<number> {
	const entries = new Map<
		string,
		{ paths: string[]; size: number; used: number }
	>();
	let total = 0;
	for (const name of await children(dir)) {
		const path = join(dir, name);
		const info = await inspect(path);
		if (!info?.isFile()) continue;
		const key = name.replace(/\.(bin|json)$/, "");
		const pair = entries.get(key) ?? {
			paths: [] as string[],
			size: 0,
			used: 0,
		};
		pair.paths.push(path);
		pair.size += info.size;
		pair.used = Math.max(pair.used, info.mtimeMs);
		entries.set(key, pair);
		total += info.size;
	}
	let freed = 0;
	for (const pair of [...entries.values()].sort(
		(left, right) => left.used - right.used,
	)) {
		if (total <= IMAGE_LIMIT && now - pair.used <= 7 * 24 * HOUR) break;
		for (const path of pair.paths) freed += await cleanTree(path, "automatic");
		total -= pair.size;
	}
	return freed;
}

export async function cleanHomeCaches(
	home: string,
	mode: CleanMode,
	now: number,
	osTemp: string,
): Promise<number> {
	let freed = 0;
	const cache = join(home, "cache");
	if ((await inspect(cache))?.isDirectory()) {
		if (mode !== "automatic") {
			for (const name of await children(cache))
				freed += await cleanTree(join(cache, name), mode);
		} else freed += await trimImages(join(cache, "images"), now);
	}
	for (const [dir, prefix, age] of [
		[join(home, "tmp"), "", HOUR],
		[osTemp, "prismalens-", 24 * HOUR],
	] as const) {
		for (const name of await children(dir)) {
			if (!name.startsWith(prefix)) continue;
			if (!prefix && name.startsWith(SECRET_DIRECTORY_PREFIX)) continue;
			const path = join(dir, name);
			const info = await inspect(path);
			if (!info || info.isSymbolicLink() || now - info.mtimeMs <= age) continue;
			if (prefix) {
				if (process.getuid && info.uid !== process.getuid()) continue;
				if (inside(home, path) || inside(path, home)) continue;
				if (info.isDirectory() && (await inspect(join(path, "home.json"))))
					continue;
			}
			freed += await cleanTree(path, mode);
		}
	}
	return freed;
}
