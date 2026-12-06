// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorktreeFile } from "@prismalens/contracts";

export function createWorktreeSummaryCache(capacity = 32) {
	const entries = new Map<string, WorktreeFile[]>();
	const keep = (key: string, files: WorktreeFile[]) => {
		if (!entries.has(key) && entries.size >= capacity) {
			const oldest = entries.keys().next().value;
			if (oldest !== undefined) entries.delete(oldest);
		}
		entries.set(key, files);
	};
	const file = (gitDir: string) => join(gitDir, "pl-between.json");
	return {
		async get(gitDir: string, key: string) {
			const hit = entries.get(key);
			if (hit) return hit.map((entry) => ({ ...entry }));
			// The run's latest summary survives a server restart.
			const kept = await readFile(file(gitDir), "utf8")
				.then(
					(text) =>
						JSON.parse(text) as { key?: string; files?: WorktreeFile[] },
				)
				.catch(() => undefined);
			if (kept?.key !== key || !kept.files) return undefined;
			keep(key, kept.files);
			return kept.files.map((entry) => ({ ...entry }));
		},
		async set(gitDir: string, key: string, files: WorktreeFile[]) {
			keep(
				key,
				files.map((entry) => ({ ...entry })),
			);
			await writeFile(file(gitDir), JSON.stringify({ key, files })).catch(
				() => {},
			);
		},
	};
}
