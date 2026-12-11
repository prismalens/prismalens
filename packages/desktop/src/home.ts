// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import { HomePathsError, homePaths } from "@prismalens/config";

export type DesktopHome =
	| { home: string; profile: string | null }
	| { refused: string };

/**
 * The home this shell and the backend it spawns share, resolved once before `ready`.
 * `profile` is the `userData` to set: `H/desktop` when PRISMALENS_HOME is set or the app runs
 * from source, so a dev shell never shares the installed app's profile. An explicit
 * `--user-data-dir` on the command line is the person's choice and wins: Chromium applies the
 * `=` form itself (`profile` is null), and the two-argument form becomes `profile`.
 */
export function resolveDesktopHome(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
	packed: boolean,
	argv: readonly string[] = [],
): DesktopHome {
	try {
		const roots = homePaths(env, platform, { packed });
		// Electron ignores an empty `=` value, so only a nonempty one is left to it.
		if (argv.some((arg) => /^--user-data-dir=./.test(arg)))
			return { home: roots.home, profile: null };
		const at = argv.indexOf("--user-data-dir");
		const next = at === -1 ? undefined : argv[at + 1];
		const chosen = next && !next.startsWith("-") ? resolve(next) : null;
		return { home: roots.home, profile: chosen ?? roots.desktopProfile };
	} catch (error) {
		if (error instanceof HomePathsError) return { refused: error.message };
		throw error;
	}
}
