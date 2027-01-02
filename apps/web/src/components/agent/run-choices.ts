// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import {
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";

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
 * The picked effort and speed as a send names them. A level the model is known to lack goes as
 * null, its own default; so does `standing`, the level the run would take with nothing picked.
 */
export function sentChoices(
	h: HarnessStatus | undefined,
	model: string | null | undefined,
	picked: { effort?: string | null; fast?: boolean | null },
	standing?: string | null,
): { effort?: string | null; fast?: boolean } {
	const { fast, effort } = picked;
	const asked = effort === undefined ? standing : effort;
	const dropped = !!asked && lacks(h, model, asked);
	return {
		...(dropped ? { effort: null } : effort === undefined ? {} : { effort }),
		...(fast === undefined || fast === null
			? {}
			: { fast: fast && offersFast(h, model) !== false }),
	};
}
