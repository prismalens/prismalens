// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";

export const BROWSER_LOCK_FILE = ".pl-browser.lock";

export function acquireBrowserLock(home: string): (() => void) | null {
	// SQLite's OS lock releases even when a desktop process crashes (#1520).
	const file = join(home, BROWSER_LOCK_FILE);
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
	const lock = new DatabaseSync(file);
	try {
		lock.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
		return () => {
			if (lock.isOpen) lock.close();
		};
	} catch (error) {
		lock.close();
		if (error instanceof Error && "errcode" in error && error.errcode === 5)
			return null;
		throw error;
	}
}
