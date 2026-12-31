// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { isWorkflowTerminal } from "@prismalens/wire";
import {
	cleanOrphanWorktrees,
	hasRunReceipt,
	rootOf,
} from "../../agents/harness/run-worktree.js";
import * as clock from "../../host/clock.js";
import { cleanHome, homeTree, type RunClass } from "../../host/config/index.js";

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
