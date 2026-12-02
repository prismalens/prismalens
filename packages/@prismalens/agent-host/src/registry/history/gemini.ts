// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HistoryDeps, HistoryReader } from "../history.js";
import { envOf, HistoryFormatError, parseJson, underRoot } from "./common.js";

/**
 * Gemini CLI: `projects.json` maps each folder to its slot, else each slot's `.project_root`.
 * Last use is the newest chat in the slot. Windows keys are lower-cased; the scan restores the case.
 */
export const read: HistoryReader = (deps) => {
	const base = envOf(deps, "GEMINI_CLI_HOME") ?? deps.home;
	// The second root is the macOS sandbox's runtime root (gemini-cli storage.ts).
	const roots = [
		deps.join(base, ".gemini"),
		deps.join(deps.home, ".cache", ".gemini"),
	];
	return underRoot(deps, roots, (root) =>
		slots(deps, root).map(([path, slug]) => ({
			path,
			lastUsed: newestChat(deps, deps.join(root, "tmp", slug, "chats")),
			sessions: 1,
		})),
	);
};

function slots(deps: HistoryDeps, root: string): [string, string][] {
	const file = deps.join(root, "projects.json");
	if (deps.fs.stat(file)?.isFile) {
		const value = parseJson(deps.fs.readHead(file, 4 * 1024 * 1024).text) as
			| { projects?: unknown }
			| undefined;
		const projects = value?.projects;
		if (!projects || typeof projects !== "object" || Array.isArray(projects))
			throw new HistoryFormatError("projects.json");
		return Object.entries(projects).filter(
			(e): e is [string, string] => typeof e[1] === "string" && e[0] !== "",
		);
	}
	const tmp = deps.join(root, "tmp");
	return (deps.fs.readdir(tmp) ?? []).flatMap((slug): [string, string][] => {
		const marker = deps.join(tmp, slug, ".project_root");
		if (!deps.fs.stat(marker)?.isFile) return [];
		const path = deps.fs.readHead(marker, 8 * 1024).text.trim();
		return path ? [[path, slug]] : [];
	});
}

function newestChat(deps: HistoryDeps, chats: string): number | null {
	let newest: number | null = null;
	for (const name of deps.fs.readdir(chats) ?? []) {
		const m = deps.fs.stat(deps.join(chats, name))?.mtimeMs;
		if (m !== undefined && (newest === null || m > newest)) newest = m;
	}
	return newest;
}
