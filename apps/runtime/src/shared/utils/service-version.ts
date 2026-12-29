// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface ServicePackage {
	name?: string;
	version?: string;
	build?: string;
}

function findServicePackage(fromDir?: string): ServicePackage | null {
	let dir = fromDir ?? dirname(fileURLToPath(import.meta.url));
	let fallback: ServicePackage | undefined;
	for (let i = 0; i < 10; i++) {
		try {
			const pkg = JSON.parse(
				readFileSync(join(dir, "package.json"), "utf8"),
			) as ServicePackage;
			if (pkg.name === "prismalens") return pkg;
			if (!fallback && pkg.version) fallback = pkg;
		} catch {
			// not here, keep walking up
		}
		dir = dirname(dir);
	}
	return fallback ?? null;
}

/**
 * The installed `prismalens` package's version, the one a user has (#337): walks up
 * from this file to that package.json, else the nearest one on the way.
 */
export function resolveServiceVersion(fromDir?: string): string {
	return findServicePackage(fromDir)?.version ?? "0.0.0";
}

/** The short commit sha stamped at pack time, or null when absent (e.g. dev). */
export function resolveServiceBuild(fromDir?: string): string | null {
	const pkg = findServicePackage(fromDir);
	return typeof pkg?.build === "string" ? pkg.build : null;
}
