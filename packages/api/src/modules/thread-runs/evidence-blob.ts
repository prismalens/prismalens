// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { RunWorkspace } from "@prismalens/contracts";
import { mirrorRoots } from "../../core/harness/mirror-location.js";
import { mirrorPathFor } from "../../core/harness/repo-source.service.js";

/** The request names something this run never recorded, or no path at all. */
export class EvidenceRequestRefused extends Error {}

/** Where a recorded repo's objects live now; null when that source is gone. */
export function objectDirFor(
	repo: RunWorkspace["repos"][number],
	mirrorRoot?: string,
): string | null {
	if (repo.sourceKind === "folder") {
		return isAbsolute(repo.url) && existsSync(repo.url) ? repo.url : null;
	}
	// A copy cloned before the folder setting changed is still read where it is (#925).
	for (const root of mirrorRoot ? [mirrorRoot] : mirrorRoots()) {
		const mirror = mirrorPathFor(repo.url, root);
		if (existsSync(join(mirror, "HEAD"))) return mirror;
	}
	return null;
}
