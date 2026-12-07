// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A native stamp wins over any receipt (#1239). A matching script receipt also
 * identifies a legacy app. A ZIP without installer evidence is portable.
 */

import { posix } from "node:path";
import {
	type AppOwner,
	isNightlyVersion,
	managerPackage,
	stampedAppOwner,
} from "@prismalens/config";
import type { AppStamp } from "./launcher.js";

export type OwnerEvidence = {
	platform: NodeJS.Platform;
	execPath: string;
	stamp: AppStamp | null;
	development?: boolean;
	/** The install script's receipt names this bundle and its install-id matches (installedByInstaller). */
	installedByScript: () => boolean;
	/** Whether the given cask has an installed record for this version. */
	caskRecord: (version: string, cask: string) => boolean;
	version: string | null;
};

export function resolveAppOwner(e: OwnerEvidence): AppOwner {
	if (e.development) return "dev";
	if (e.stamp && e.stamp !== "zip")
		return stampedAppOwner(e.stamp) ?? "unknown";
	if (e.installedByScript()) return "installer";
	if (e.stamp !== "zip") return "unknown";
	// Scoop runs an app from <root>\apps\prismalens-app\current\, or its version folder under no_junction.
	if (
		e.platform === "win32" &&
		/[\\/]apps[\\/]prismalens-app(?:-nightly)?[\\/](?:current|\d+\.\d+\.\d+[^\\/]*)[\\/]/i.test(
			e.execPath,
		)
	)
		return "scoop";
	if (e.platform === "darwin" && e.version) {
		const channel = isNightlyVersion(e.version) ? "nightly" : "stable";
		const cask = managerPackage("homebrew", channel, "desktop");
		const bundle =
			channel === "nightly" ? "PrismaLens Nightly.app" : "PrismaLens.app";
		const bundleDir = posix.dirname(posix.dirname(posix.dirname(e.execPath)));
		if (
			bundleDir === posix.join("/Applications", bundle) &&
			cask &&
			e.caskRecord(e.version, cask)
		)
			return "homebrew";
	}
	return "portable";
}

/** Where Homebrew keeps a cask's installed versions, on Apple silicon and on Intel. */
export const CASKROOMS = ["/opt/homebrew/Caskroom", "/usr/local/Caskroom"];
