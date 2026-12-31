// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { needsNewerClient } from "@prismalens/agent-host";
import type { AgentUpdateRow } from "@prismalens/wire";
import {
	type AgentCompat,
	type ComponentId,
	isNewer,
	rate,
	ratePair,
} from "../../host/config/index.js";
import type { AgentInstallService } from "./agent-install.service.js";

/** One half of an agent: its program or its adapter. */
export type Half = Awaited<ReturnType<AgentInstallService["versions"]>>;

interface Offers {
	update: { version: string; pair?: string; note?: string } | null;
	needsApp: string | null;
}

const works = (
	compat: AgentCompat,
	versions: Partial<Record<ComponentId, string | null>>,
	os: NodeJS.Platform,
) => ratePair(compat, versions, os).rating !== "broken";

/**
 * Whether the agent launches as well after `change` as it does now. A half the person runs
 * their own copy of stays at that copy's version, whatever happens to PrismaLens's.
 */
export function keepsWorking(
	compat: AgentCompat,
	halves: (Half | null)[],
	change: Partial<Record<ComponentId, string | null>>,
	os: NodeJS.Platform = process.platform,
) {
	const present = halves.filter((half) => half !== null);
	const now = Object.fromEntries(
		present.map(({ component, runs }) => [component, runs]),
	);
	const next = Object.fromEntries(
		present.map(({ component, own, runs, shipped }) => [
			component,
			own || change[component] === undefined
				? runs
				: (change[component] ?? shipped),
		]),
	);
	return works(compat, next, os) || !works(compat, now, os);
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
	// Replacing a copy the person doesn't run can't complete a pair.
	const partners = other?.own
		? []
		: (other?.newer.filter((version) => !broken(other.component, version)) ??
			[]);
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
			const change = {
				[self.component]: version,
				...(other && pair ? { [other.component]: pair } : {}),
			};
			if (!keepsWorking(compat, [self, other], change, os)) continue;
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

/** The other version on disk, with the other half's when the two only work together. */
export function offerSwap(
	compat: AgentCompat,
	self: Half,
	other: Half | null,
	os: NodeJS.Platform = process.platform,
): NonNullable<AgentUpdateRow["rollback"]> | null {
	const { active, previous } = self;
	if (!active || !previous) return null;
	const swap = { active, previous };
	const fits = (change: Partial<Record<ComponentId, string | null>>) =>
		works(
			compat,
			{
				[self.component]: previous,
				...(other
					? {
							[other.component]:
								change[other.component] === undefined
									? other.runs
									: (change[other.component] ?? other.shipped),
						}
					: {}),
			},
			os,
		) &&
		keepsWorking(
			compat,
			[self, other],
			{ [self.component]: previous, ...change },
			os,
		);
	if (fits({})) return swap;
	// The first managed adapter replaced the built-in one, which is what it goes back to.
	if (
		other?.active &&
		!other.own &&
		(other.previous || other.shipped) &&
		fits({ [other.component]: other.previous })
	)
		return {
			...swap,
			pair: { active: other.active, previous: other.previous },
		};
	const now = {
		[self.component]: self.runs,
		...(other ? { [other.component]: other.runs } : {}),
	};
	return works(compat, now, os) ? null : swap;
}
