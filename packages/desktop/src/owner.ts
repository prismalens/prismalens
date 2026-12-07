// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Who upgrades this copy of the app (#1239): the build stamp first, then for a `zip` build the
 * evidence its installer left. A native stamp wins over any receipt. A ZIP without
 * an installer receipt or package manager evidence is portable.
 */

import { posix } from "node:path";
import { type AppOwner, stampedAppOwner } from "@prismalens/config";
import type { AppStamp } from "./launcher.js";

export type OwnerEvidence = {
	platform: NodeJS.Platform;
	execPath: string;
	stamp: AppStamp | null;
	development?: boolean;
	/** The install script's receipt names this bundle and its install-id matches (installedByInstaller). */
	installedByScript: () => boolean;
	/** Whether a Caskroom `prismalens-app` record names `version`. */
	caskRecord: (version: string) => boolean;
	version: string | null;
};

export function resolveAppOwner(e: OwnerEvidence): AppOwner {
	if (e.development) return "dev";
	if (e.stamp && e.stamp !== "zip")
		return stampedAppOwner(e.stamp) ?? "unknown";
	if (e.stamp !== "zip") return "unknown";
	if (e.installedByScript()) return "installer";
	// Scoop runs an app from <root>\apps\prismalens-app\current\, or its version folder under no_junction.
	if (
		e.platform === "win32" &&
		/[\\/]apps[\\/]prismalens-app[\\/](?:current|\d+\.\d+\.\d+[^\\/]*)[\\/]/i.test(
			e.execPath,
		)
	)
		return "scoop";
	if (e.platform === "darwin" && e.version) {
		// .../PrismaLens.app/Contents/MacOS/PrismaLens
		const bundleParent = posix.dirname(
			posix.dirname(posix.dirname(posix.dirname(e.execPath))),
		);
		if (bundleParent === "/Applications" && e.caskRecord(e.version))
			return "homebrew";
	}
	return "portable";
}

/** Where Homebrew keeps a cask's installed versions, on Apple silicon and on Intel. */
export const CASKROOMS = [
	"/opt/homebrew/Caskroom/prismalens-app",
	"/usr/local/Caskroom/prismalens-app",
];
