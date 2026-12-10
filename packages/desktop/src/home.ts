// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HomePathsError, homePaths } from "@prismalens/config";

export type DesktopHome =
	| { home: string; profile: string | null }
	| { refused: string };

/**
 * The home this shell and the backend it spawns share, resolved once before `ready`.
 * `profile` is the `userData` to set: `H/desktop` when PRISMALENS_HOME is set or the app runs
 * from source, so a dev shell never shares the installed app's profile.
 */
export function resolveDesktopHome(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
	packed: boolean,
): DesktopHome {
	try {
		const roots = homePaths(env, platform, { packed });
		return { home: roots.home, profile: roots.desktopProfile };
	} catch (error) {
		if (error instanceof HomePathsError) return { refused: error.message };
		throw error;
	}
}
