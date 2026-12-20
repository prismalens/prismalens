// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const release = fileURLToPath(new URL("../release", import.meta.url));

/** The unpacked app's executable, whatever electron-builder named the directory. */
export function unpackedApp() {
	for (const dir of readdirSync(release)) {
		const base = join(release, dir);
		if (!statSync(base).isDirectory()) continue;
		const candidates =
			process.platform === "darwin"
				? [join(base, "PrismaLens.app", "Contents", "MacOS", "PrismaLens")]
				: process.platform === "win32"
					? [join(base, "PrismaLens.exe")]
					: [join(base, "prismalens")];
		const found = candidates.find((p) => existsSync(p));
		if (found) return found;
	}
	throw new Error(`no unpacked app under ${release}`);
}
