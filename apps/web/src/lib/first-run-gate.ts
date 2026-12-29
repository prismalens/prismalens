// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { client } from "@/lib/api/orpc-client";
import { leftFirstRun } from "@/lib/first-run";
import { ownError } from "@/lib/save-errors";

/**
 * First run is owed by the server: show it, unless this device already left it and only the
 * save failed, which is retried instead. Loaded only then, so no page's first paint carries it.
 */
export async function showFirstRun(): Promise<boolean> {
	if (!(await leftFirstRun())) return true;
	void ownError(
		"Quiet: the next start saves it again",
		client.projectImport.dismissImport({ dismissed: true }),
	).catch(() => {});
	return false;
}
