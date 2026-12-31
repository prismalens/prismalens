// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import {
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { isAgentDefault } from "./model-list";

export interface EffortLevel {
	id: string;
	name: string;
	default: boolean;
}

/** What the last check read of `model`, or of the one the agent runs when none is named. */
export function factsOfModel(
	h: HarnessStatus | undefined,
	model: string | null | undefined,
) {
	const id = model || h?.checked?.servedModel;
	return id ? h?.modelFacts?.[id] : undefined;
}

/**
 * The effort levels of `model`, else of the agent's own, by the agent's names with its current one
 * marked. A `default` pseudo-level names no level, so it reads "Default" (#1020).
 */
export function effortLevels(
	h: HarnessStatus | undefined,
	model?: string | null,
): EffortLevel[] {
	const named = (l: EffortLevel) =>
		h && isAgentDefault(l) ? { ...l, name: "Default" } : l;
	const facts = factsOfModel(h, model);
	if (facts) return (facts.efforts ?? []).map(named);
	const listed = h?.checked?.efforts;
	if (listed?.length) return listed.map(named);
	const offered = h?.checked?.effort;
	if (!offered) return [];
	return offered.values.map((v) =>
		named({
			id: v,
			name: v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, " "),
			default: v === offered.default,
		}),
	);
}

/** The six places every agent's effort strip has, lowest first; `short` is what fits one. */
const EFFORT_SLOTS = [
	{ id: "low", short: "Low", name: "Low" },
	{ id: "medium", short: "Medium", name: "Medium" },
	{ id: "high", short: "High", name: "High" },
	{ id: "xhigh", short: "Extra", name: "Extra high" },
	{ id: "max", short: "Max", name: "Max" },
	{ id: "ultra", short: "Ultra", name: "Ultra" },
] as const;

const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
/** An agent's level in its place, by id and then by name; -1 for one with no place, such as "minimal". */
const slotOf = (l: { id: string; name: string }) =>
	EFFORT_SLOTS.findIndex((s) =>
		[plain(l.id), plain(l.name)].some((w) => w === s.id || w === plain(s.name)),
	);

const placesOf = (levels: readonly EffortLevel[]) =>
	EFFORT_SLOTS.map((slot, at) => ({
		...slot,
		level: levels.find((l) => slotOf(l) === at),
	}));

/**
 * Each place with the agent's own level for it; one the model lacks has none. A level with no place,
 * such as "minimal", takes a missing one's room, on the side it was listed. An agent whose levels fit
 * no place shows its first six by its own names.
 */
export function effortSlots(levels: readonly EffortLevel[]) {
	const ownPlace = (level: EffortLevel) => ({
		id: level.id,
		short: level.name,
		name: level.name,
		level,
	});
	const first = levels.findIndex((l) => slotOf(l) >= 0);
	if (levels.length && first < 0)
		return levels.slice(0, EFFORT_SLOTS.length).map(ownPlace);
	const extra = (l: EffortLevel) => slotOf(l) < 0 && !isAgentDefault(l);
	const slots = [
		...levels.slice(0, Math.max(first, 0)).filter(extra).map(ownPlace),
		...placesOf(levels),
		...levels.slice(Math.max(first, 0)).filter(extra).map(ownPlace),
	];
	while (slots.length > EFFORT_SLOTS.length) {
		const empty = slots.findLastIndex((s) => !s.level);
		if (empty < 0) break;
		slots.splice(empty, 1);
	}
	return slots;
}

/**
 * The level in force: the picked one; on a model without it, the nearest below, else the nearest
 * above; with none picked the agent's own, else its first. A model no check has read keeps the one
 * asked for: the agent's own levels are another model's.
 */
export function effortNow(
	h: HarnessStatus | undefined,
	effort: string | null,
	model?: string | null,
): EffortLevel | undefined {
	const levels = effortLevels(h, model);
	const own = levels.find((l) => l.default) ?? levels[0];
	if (!effort) return own;
	const exact = levels.find((l) => l.id === effort || l.name === effort);
	if (exact) return exact;
	const at = slotOf({ id: effort, name: effort });
	if (model && model !== h?.checked?.servedModel && !factsOfModel(h, model))
		return {
			id: effort,
			name: EFFORT_SLOTS[at]?.name ?? effort,
			default: false,
		};
	if (at < 0) return own;
	const placed = placesOf(levels);
	return (
		placed.slice(0, at).findLast((s) => s.level)?.level ??
		placed.slice(at).find((s) => s.level)?.level ??
		own
	);
}

/** Whether `model` has a Fast mode: null while no check has read it, or the agent. */
export function offersFast(
	h: HarnessStatus | undefined,
	model: string | null | undefined,
): boolean | null {
	if (!h) return null;
	if (!HARNESS_REGISTRY[h.id as HarnessId]?.fastModeOption) return false;
	const facts = factsOfModel(h, model);
	return facts ? facts.fast !== null : null;
}

/** Whether a run goes Fast: as picked, else as the agent has it; never on a model without it. */
export function fastNow(
	h: HarnessStatus | undefined,
	fast: boolean | null | undefined,
	model: string | null | undefined,
): boolean {
	return (
		offersFast(h, model) !== false &&
		(fast ?? factsOfModel(h, model)?.fast ?? false)
	);
}

/**
 * The picked effort and speed as a send names them: what the control shows, so a level the model
 * lacks never reaches a run that would refuse it. Nothing picked stays unnamed, unless `standing`,
 * the level the run would take then, is one the model lacks.
 */
export function sentChoices(
	h: HarnessStatus | undefined,
	model: string | null | undefined,
	picked: { effort?: string | null; fast?: boolean | null },
	standing?: string | null,
): { effort?: string | null; fast?: boolean } {
	const { fast } = picked;
	const held = standing ? effortNow(h, standing, model)?.id : undefined;
	const effort =
		picked.effort === undefined && held && held !== standing
			? held
			: picked.effort;
	return {
		...(effort === undefined
			? {}
			: { effort: effort && (effortNow(h, effort, model)?.id ?? effort) }),
		...(fast === undefined || fast === null
			? {}
			: { fast: fast && offersFast(h, model) !== false }),
	};
}
