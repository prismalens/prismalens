// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { cleanHome, homeTree, type RunClass } from "@prismalens/config";
import { isWorkflowTerminal } from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import {
	cleanOrphanWorktrees,
	hasRunReceipt,
	rootOf,
} from "../../core/harness/run-worktree.js";

export const LOCATIONS_KEY = "runWorkspace.locations";

type RunLookup = (
	id: string,
) => Promise<{ status: string; endReason: string | null } | null>;

export async function cleanStorage(
	home: string,
	mode: "manual" | "automatic" | "inspect",
	lookup: RunLookup,
	locations: string[] = [],
) {
	const classify = async (id: string): Promise<RunClass> => {
		const run = await lookup(id);
		if (!run) return "missing";
		if (run.endReason === "interrupted") return "recoverable";
		return isWorkflowTerminal(run.status) ? "settled" : "active";
	};
	const bytes = await cleanHome(home, mode, classify);
	const roots = [homeTree.worktrees(home), ...locations.map(rootOf)].filter(
		(root) => existsSync(root),
	);
	if (!roots.length) return { bytes, skipped: [] };
	const orphans = await cleanOrphanWorktrees(
		roots,
		async (id) =>
			!hasRunReceipt(id, home) && (await classify(id)) === "missing",
		clock.now(),
		mode === "inspect",
	);
	return { bytes: bytes + orphans.bytes, skipped: orphans.skipped };
}
