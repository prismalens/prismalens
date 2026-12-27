// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import {
	customModelsOf,
	type FavouriteModel,
	type HarnessStatus,
} from "@prismalens/contracts";
import {
	agentCurrentModel,
	chipModel,
	type LoginHarness,
	modelName,
	modelState,
	type useAgentChoice,
	withoutProvider,
} from "./agent-choice";
import {
	favouritesFirst,
	isFoldedId,
	pickerModels,
	providerOf,
	starredOf,
} from "./model-list";

type Prefs = ReturnType<typeof useAgentChoice>;

export interface ModelRow {
	harness: HarnessStatus;
	model: string;
	name: string;
	warn?: string;
	legacy?: boolean;
	provider?: string;
	favourite?: boolean;
}

/** The name the person gave a custom model; undefined when they gave none. */
function customName(
	prefs: Prefs,
	agentId: string,
	model: string,
): string | undefined {
	return customModelsOf(prefs.customModels[agentId as HarnessId]).find(
		(m) => m.id === model,
	)?.name;
}

/** Match the first listing used by the chip, including its training disclosure. */
function firstById<T extends { id: string }>(models: readonly T[]) {
	const first = new Map<string, T>();
	for (const model of models) {
		if (!first.has(model.id)) first.set(model.id, model);
	}
	return first;
}

/** One agent's models as its list orders them, with the stored and served ones it may not list. */
export function agentRows(
	agent: HarnessStatus,
	prefs: Prefs,
	chosen: string,
	favourites: readonly FavouriteModel[],
): ModelRow[] {
	const id = agent.id as HarnessId;
	const custom = customModelsOf(prefs.customModels[id]);
	const customById = firstById(custom);
	const entries = firstById(agent.models.entries);
	const row = (m: string, extra: Partial<ModelRow> = {}): ModelRow => {
		const entry = entries.get(m);
		return {
			harness: agent,
			model: m,
			name:
				customById.get(m)?.name ??
				(entry
					? withoutProvider(entry.name ?? m, m)
					: (modelName(agent, m) ?? m)),
			provider: providerOf(agent.id, m),
			...(entry?.status === "legacy" ? { legacy: true } : {}),
			// A free tier that trains on what it is sent says so on its row.
			...(entry?.training ? { warn: "Trains on your prompts" } : {}),
			...extra,
		};
	};
	const stored = prefs.models[id];
	// A starred id the agent doesn't list or can't take; unstarring it clears it (#907).
	const unknown =
		stored &&
		!entries.has(stored) &&
		!customById.has(stored) &&
		!isFoldedId(agent, stored)
			? [
					row(stored, {
						warn:
							agent.modelVia === "unsupported"
								? `${agent.label} picks its own model`
								: `Not confirmed for ${agent.label}`,
					}),
				]
			: [];
	if (modelState(agent) !== "list") return unknown;
	const ids = pickerModels(agent, {
		custom,
		order: prefs.modelOrder[id],
		hidden: prefs.hiddenModels[id],
		favourites: starredOf(prefs.harnesses, prefs.models),
		chosen,
	});
	const current = agentCurrentModel(agent);
	const runsNow =
		current?.id && !stored && !ids.includes(current.id)
			? [row(current.id)]
			: [];
	// The person's favourites lead the agent's rows, in a group of their own (#1180).
	const rows = favouritesFirst([...new Set(ids)], favourites, agent.id).map(
		(m) => row(m.id, m.favourite ? { favourite: true } : {}),
	);
	return [...unknown, ...runsNow, ...rows];
}

/** A starred model's name on its row. */
export const starredName = (prefs: Prefs, h: HarnessStatus, model: string) =>
	customName(prefs, h.id, model) ?? modelName(h, model) ?? model;

/** What the control reads for the box's model; `current` is the one its list ticks. */
export function shownName(
	prefs: Prefs,
	harness: LoginHarness | undefined,
	model: string,
	current: string | undefined,
): string {
	const own =
		harness && current && harness.modelVia !== "unsupported"
			? customName(prefs, harness.id, current)
			: undefined;
	return own ?? chipModel(harness, model);
}
