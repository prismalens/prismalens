// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HomePathsError, homePaths } from "@prismalens/config";

export type DesktopHome =
	| { home: string; profile: string | null }
	| { refused: string };

/**
 * The home this shell and the backend it spawns share, resolved once before `ready`.
 * `profile` is the `userData` to set: `H/desktop` when PRISMALENS_HOME is set or the app runs
 * from source, so a dev shell never shares the installed app's profile. An explicit
 * `--user-data-dir` on the command line is the person's choice and wins: `profile` is null.
 */
export function resolveDesktopHome(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
	packed: boolean,
	argv: readonly string[] = [],
): DesktopHome {
	try {
		const roots = homePaths(env, platform, { packed });
		const chosen = argv.some(
			(arg) => arg === "--user-data-dir" || arg.startsWith("--user-data-dir="),
		);
		return { home: roots.home, profile: chosen ? null : roots.desktopProfile };
	} catch (error) {
		if (error instanceof HomePathsError) return { refused: error.message };
		throw error;
	}
}
