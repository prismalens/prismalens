// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { homePaths, homeTree } from "../host/config/index.js";

export const RUN_WARNING = "Could not record what the run left running";

export function recordRunWarning(): void {
	try {
		const path = homeTree.runWarnings();
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, ".", { mode: 0o600 });
	} catch {
		return;
	}
}

export function repeatedRunWarning(): string[] {
	const count =
		statSync(homeTree.runWarnings(homePaths().home), { throwIfNoEntry: false })
			?.size ?? 0;
	return count > 1 ? [`${RUN_WARNING} (${count} occurrences).`] : [];
}
