#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Removes the `dist` of every workspace that builds, before `turbo run build`. A cached restore
// adds files and removes none, so a deleted source's output would otherwise stay and be packed.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(
	process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."),
);

for (const group of ["apps", "packages"])
	for (const name of readdirSync(join(root, group))) {
		const dir = join(root, group, name);
		const manifest = join(dir, "package.json");
		if (
			existsSync(manifest) &&
			JSON.parse(readFileSync(manifest, "utf8")).scripts?.build
		)
			rmSync(join(dir, "dist"), { recursive: true, force: true });
	}
