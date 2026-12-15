// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const BROWSER_LOCK_FILE = ".pl-browser.lock";

// Dropping a release callback must not let GC close the database under a live owner.
const held = new Set<DatabaseSync>();

export function acquireBrowserLock(home: string): (() => void) | null {
	// SQLite's OS lock releases even when a desktop process crashes (#1520).
	const file = join(home, BROWSER_LOCK_FILE);
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
	const lock = new DatabaseSync(file);
	try {
		lock.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
		held.add(lock);
		return () => {
			if (lock.isOpen) lock.close();
			held.delete(lock);
		};
	} catch (error) {
		lock.close();
		if (error instanceof Error && "errcode" in error && error.errcode === 5)
			return null;
		throw error;
	}
}
