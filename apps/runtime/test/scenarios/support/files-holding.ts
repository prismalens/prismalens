// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every file under `dir` whose bytes hold `needle`: the database, its journal, transcripts and logs. */
export async function filesHolding(
	dir: string,
	needle: string,
): Promise<string[]> {
	// A file being written or removed can fail one pass; the last failure is thrown, never skipped.
	for (let attempt = 1; ; attempt++) {
		try {
			return readdirSync(dir, { recursive: true, encoding: "utf8" })
				.map((name) => join(dir, name))
				.filter(
					(path) =>
						statSync(path).isFile() && readFileSync(path).includes(needle),
				);
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (attempt === 20 || (code !== "EBUSY" && code !== "ENOENT"))
				throw error;
			await new Promise((r) => setTimeout(r, 100));
		}
	}
}
