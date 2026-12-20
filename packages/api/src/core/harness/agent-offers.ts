// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { needsNewerClient } from "@prismalens/agent-host";
import {
	type AgentCompat,
	type ComponentId,
	isNewer,
	rate,
	ratePair,
} from "@prismalens/config";
import type { AgentInstallService } from "./agent-install.service.js";

/** One half of an agent: its program or its adapter. */
export type Half = Awaited<ReturnType<AgentInstallService["versions"]>>;

interface Offers {
	update: { version: string; pair?: string; note?: string } | null;
	needsApp: string | null;
}

/**
 * The newest release that works with what the other half runs, or with a newer release of it.
 * `needsApp` names a newest release that speaks a protocol this PrismaLens doesn't.
 */
export function offerUpdate(
	compat: AgentCompat,
	self: Half,
	other: Half | null,
	needsApp: (component: ComponentId, version: string) => boolean,
	os: NodeJS.Platform = process.platform,
): Offers {
	const broken = (component: ComponentId, version: string) =>
		needsApp(component, version) ||
		rate(compat, component, version, os).rating === "broken";
	// A half that is broken by itself can't hold the other one back.
	const runs =
		other?.runs && !broken(other.component, other.runs) ? other.runs : null;
	// A program the person installed lists no `newer`, so it is never replaced to complete a pair.
	const partners =
		other?.newer.filter((version) => !broken(other.component, version)) ?? [];
	for (const version of self.newer) {
		if (broken(self.component, version)) continue;
		for (const pair of [undefined, ...partners]) {
			const { rating, ...verdict } = ratePair(
				compat,
				{
					[self.component]: version,
					...(other ? { [other.component]: pair ?? runs } : {}),
				},
				os,
			);
			if (rating === "broken") continue;
			return {
				update: {
					version,
					...(pair ? { pair } : {}),
					...("note" in verdict && verdict.note ? { note: verdict.note } : {}),
				},
				needsApp: null,
			};
		}
	}
	const [newest] = self.newer;
	if (!newest) return { update: null, needsApp: null };
	const { rating, note } = rate(compat, self.component, newest, os);
	const tooNew =
		needsApp(self.component, newest) ||
		(rating === "broken" && needsNewerClient(note ?? ""));
	return { update: null, needsApp: tooNew ? newest : null };
}

/** The version an update replaced, and the other half's when the two only work together. */
export function offerRollback(
	compat: AgentCompat,
	self: Half,
	other: Half | null,
	os: NodeJS.Platform = process.platform,
) {
	const { active, previous } = self;
	if (!active || !previous || !isNewer(active, previous)) return null;
	const works = (version: string | null | undefined) =>
		!other ||
		ratePair(
			compat,
			{ [self.component]: previous, [other.component]: version ?? null },
			os,
		).rating !== "broken";
	if (
		other?.active &&
		other.previous &&
		!works(other.runs) &&
		works(other.previous)
	)
		return {
			active,
			previous,
			pair: { active: other.active, previous: other.previous },
		};
	return { active, previous };
}
