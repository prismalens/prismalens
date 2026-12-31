// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Homebrew's stable paths. This copy runs from `<root>/Cellar/<formula>/<version>/`,
 * which an upgrade leaves behind; `<root>/opt/<formula>` always links the installed version.
 */

import { realpathSync } from "node:fs";
import {
	installedManagerPackage,
	managerPackage,
} from "../host/config/index.js";

type Realpath = (path: string) => string;

function formula(
	execPath: string,
): { root: string; keg: string; opt: string } | null {
	const at = installedManagerPackage("homebrew", execPath);
	const name = at && managerPackage("homebrew", at.channel);
	return name
		? {
				root: at.root,
				keg: `${at.root}/Cellar/${name}/`,
				opt: `${at.root}/opt/${name}`,
			}
		: null;
}

function resolved(path: string, realpath: Realpath): string | null {
	try {
		return realpath(path);
	} catch {
		return null;
	}
}

/** `path` through the formula's opt link when it is in our Cellar, else as given. */
export function viaOpt(path: string): string {
	const at = formula(path);
	return at ? path.replace(/^.*\/Cellar\/[^/]+\/[^/]+/, () => at.opt) : path;
}

/**
 * The `pl` that survives `brew upgrade`: the linked one while it is this formula's, since
 * switching between stable and nightly moves that link, else the formula's opt path.
 */
export function homebrewLauncher(
	execPath: string,
	realpath: Realpath = realpathSync,
): string | null {
	const at = formula(execPath);
	if (!at) return null;
	const linked = `${at.root}/bin/pl`;
	return resolved(linked, realpath)?.startsWith(at.keg)
		? linked
		: `${at.opt}/bin/pl`;
}

/** True when the formula still links the version running now: brew exits 0 with nothing to upgrade. */
export function brewLeftVersion(
	execPath: string = process.execPath,
	realpath: Realpath = realpathSync,
): boolean {
	const at = formula(execPath);
	const linked = at && resolved(at.opt, realpath);
	return Boolean(linked) && execPath.startsWith(`${linked}/`);
}
