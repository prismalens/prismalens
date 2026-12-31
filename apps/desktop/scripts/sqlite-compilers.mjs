// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { globSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const unused =
	/query_compiler_(?:fast|small)_bg\.(?:cockroachdb|mysql|postgresql|sqlserver)\.wasm-base64\.m?js\b/;

/** `appDir` is the installed app: its own `dist/` holds the generated client. */
export function pruneDesktopCompilers(appDir) {
	const runtime = join(appDir, "node_modules", "@prisma", "client", "runtime");
	const drop = readdirSync(runtime).filter(
		(name) => name.match(unused)?.[0] === name,
	);
	let clients = 0;
	// Check every shipped client before changing the desktop's private staging tree.
	for (const entry of globSync("**/*.{js,mjs,cjs}", {
		cwd: appDir,
		withFileTypes: true,
	})) {
		if (!entry.isFile() || entry.name.includes(".wasm-base64.")) continue;
		const file = join(entry.parentPath, entry.name);
		const source = readFileSync(file, "utf8");
		const imported = source.match(unused);
		if (imported)
			throw new Error(`Desktop client references ${imported[0]} in ${file}`);
		for (const [, provider] of source.matchAll(
			/\bactiveProvider["']?\s*:\s*["']([^"']+)["']/g,
		)) {
			if (provider !== "sqlite")
				throw new Error(`Unsupported Prisma provider ${provider} in ${file}`);
			clients++;
		}
	}
	if (!clients) throw new Error("No SQLite Prisma client in the desktop app");
	for (const name of drop) unlinkSync(join(runtime, name));
	return drop.length;
}
