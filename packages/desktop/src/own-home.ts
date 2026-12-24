// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A local build that runs beside an installed copy: `resources/own-home.json`, written by the script
 * that installs it, names its home. Opened from a pinned icon or at login the app gets no environment,
 * and would otherwise open the person's own home and migrate it.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export interface OwnHome {
	home: string;
	/** Its name in the Start menu and in dialogs. */
	name: string;
	appUserModelId: string;
}

/** Null without the file. A file that can't be read throws: the default home is never the fallback. */
export function readOwnHome(resourcesPath: string): OwnHome | null {
	const file = join(resourcesPath, "own-home.json");
	if (!existsSync(file)) return null;
	const value = JSON.parse(readFileSync(file, "utf8")) as Partial<OwnHome>;
	const { home, name, appUserModelId } = value;
	if (
		typeof home !== "string" ||
		!isAbsolute(home) ||
		typeof name !== "string" ||
		!/^[\w .-]+$/.test(name) ||
		typeof appUserModelId !== "string" ||
		!appUserModelId
	)
		throw new Error(`${file} names no home to open`);
	return { home, name, appUserModelId };
}
