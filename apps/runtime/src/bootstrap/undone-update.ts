// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a person reads when a new version can't use their data and nothing is left to put the
 * version before it back: the launcher that would have died with the machine, or there was none.
 */

import {
	lastRan,
	pendingUpdate,
	readTrial,
	recordUndone,
} from "../cli/upgrade-trial.js";
import {
	goBackAction,
	installChannel,
	isNewer,
	updateOwner,
} from "../host/config/index.js";
import type { DataLeft } from "./activation.js";

/** The version `version` replaced on this home, when an update brought it here; else null. */
export function updatedFrom(home: string, version: string): string | null {
	const from = pendingUpdate(home, version)?.from ?? lastRan(home);
	return from && isNewer(version, from) ? from : null;
}

/** `pl upgrade` puts back a version whose trial is on record; past that each install has its own way. */
function goBackText(home: string, from: string, version: string): string {
	const back = `To go back to ${from}`;
	if (readTrial(home)) return `${back}, run: pl upgrade`;
	const action = goBackAction(
		updateOwner(),
		installChannel() === "electron" ? "desktop" : "cli",
		from,
		version,
	);
	if (!action) return `${back}, check it out and build it again.`;
	return action.kind === "command"
		? `${back}, run: ${action.command}`
		: `${back}, download it from: ${action.url}`;
}

/** The lines that go above the cause. */
export function undoneUpdateLines(input: {
	home: string;
	version: string;
	reason: string;
	data: DataLeft;
}): string[] {
	const { home, version, reason, data } = input;
	const kept =
		data === "unchanged"
			? " Your data is unchanged."
			: data === "unknown"
				? ""
				: ` Your data from before the update is in ${data.copy}.`;
	const from = updatedFrom(home, version);
	const goBack = from
		? goBackText(home, from, version)
		: "To go back, install the version you had before.";
	if (from)
		try {
			recordUndone(home, { from, to: version, reason, goBack });
		} catch {
			// `pl service status` only says less.
		}
	return [`PrismaLens ${version} didn't start.${kept} ${goBack}`];
}
