// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";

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

/** The effort levels of `model`, else of the agent's own, by the agent's names with its current one marked. */
export function effortLevels(
	h: HarnessStatus | undefined,
	model?: string | null,
): EffortLevel[] {
	const facts = factsOfModel(h, model);
	if (facts) return facts.efforts ?? [];
	const listed = h?.checked?.efforts;
	if (listed?.length) return listed;
	const offered = h?.checked?.effort;
	return (offered?.values ?? []).map((v) => ({
		id: v,
		name: v,
		default: v === offered?.default,
	}));
}

/** What the agent calls its effort option. */
export const effortLabel = (h: HarnessStatus | undefined) =>
	h?.checked?.effort?.name ?? "Effort";

/** Whether `model` is known to lack the level; false until a check that the agent answered has read it. */
const lacks = (
	h: HarnessStatus | undefined,
	model: string | null | undefined,
	effort: string,
) => {
	const read =
		factsOfModel(h, model) ??
		(h?.checked?.outcome === "answers-acp" &&
			(!model || model === h.checked.servedModel));
	return !!read && !effortLevels(h, model).some((l) => l.id === effort);
};

/**
 * The level in force: the picked one, else the model's own default. A model no check has read
 * keeps the one asked for: the agent's own levels are another model's.
 */
export function effortNow(
	h: HarnessStatus | undefined,
	effort: string | null,
	model?: string | null,
): EffortLevel | undefined {
	const levels = effortLevels(h, model);
	const own = levels.find((l) => l.default) ?? levels[0];
	if (!effort || lacks(h, model, effort)) return own;
	return (
		levels.find((l) => l.id === effort) ?? {
			id: effort,
			name: effort,
			default: false,
		}
	);
}

/** The model's speed option: null when it has none, undefined while no check has read it. */
export const speedOption = (
	h: HarnessStatus | undefined,
	model: string | null | undefined,
) => factsOfModel(h, model)?.speed;

/** The speed in force by the agent's own name: the picked one, else the one the model reads at. */
export function speedNow(
	h: HarnessStatus | undefined,
	speed: string | null | undefined,
	model: string | null | undefined,
) {
	const option = speedOption(h, model);
	return (
		option?.choices.find((c) => c.id === speed) ??
		option?.choices.find((c) => c.id === option.value)
	);
}

/**
 * The line for a speed other than the agent's first, else undefined. On a model no check has read,
 * a stored speed still applies, so it reads by another model's names for it, else by its value.
 */
export function speedLine(
	h: HarnessStatus | undefined,
	speed: string | null | undefined,
	model: string | null | undefined,
): string | undefined {
	const read = speedOption(h, model);
	const option =
		read === undefined && speed
			? Object.values(h?.modelFacts ?? {})
					.map((f) => f.speed)
					.find((o) => o?.choices.some((c) => c.id === speed))
			: read;
	if (!option)
		return read === undefined && speed ? `Speed: ${speed}` : undefined;
	const at =
		read === undefined
			? option.choices.find((c) => c.id === speed)
			: speedNow(h, speed, model);
	return at && at !== option.choices[0]
		? `${option.name}: ${at.name}`
		: undefined;
}

/**
 * The picked effort and speed as a send names them. A value the model is known to lack goes as
 * null, its own default; so does a `standing` one, which the run would take with nothing picked.
 */
export function sentChoices(
	h: HarnessStatus | undefined,
	model: string | null | undefined,
	picked: { effort?: string | null; speed?: string | null },
	standing: { effort?: string | null; speed?: string | null } = {},
): { effort?: string | null; speed?: string | null } {
	const effort = picked.effort === undefined ? standing.effort : picked.effort;
	const speed = picked.speed === undefined ? standing.speed : picked.speed;
	const option = speedOption(h, model);
	const noEffort = !!effort && lacks(h, model, effort);
	const noSpeed =
		!!speed &&
		option !== undefined &&
		!option?.choices.some((c) => c.id === speed);
	return {
		...(noEffort
			? { effort: null }
			: picked.effort === undefined
				? {}
				: { effort: picked.effort }),
		...(noSpeed
			? { speed: null }
			: picked.speed === undefined
				? {}
				: { speed: picked.speed }),
	};
}
