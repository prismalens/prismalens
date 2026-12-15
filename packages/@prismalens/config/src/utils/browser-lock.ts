// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export function acquireBrowserLock(home: string): (() => void) | null {
	const path = realpathSync.native(home);
	// Windows can't delete an open file. Keep the empty lock beside the home
	// through reset and let the OS release SQLite's lock on a crash (#1520).
	const file = join(dirname(path), `.${basename(path)}.pl-browser.lock`);
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
	const lock = new DatabaseSync(file);
	try {
		lock.exec("BEGIN EXCLUSIVE");
		return () => lock.close();
	} catch (error) {
		lock.close();
		if (error instanceof Error && "errcode" in error && error.errcode === 5)
			return null;
		throw error;
	}
}
