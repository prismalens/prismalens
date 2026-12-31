// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AccessLevel,
	DEFAULT_ACCESS_LEVEL,
	type HarnessId,
	UNREAD_ACCESS_LEVEL,
} from "../config/harness.js";
// Zod-free, so the shell reads these without loading a schema (#1130).
import type { LocalDefault } from "./settings.js";

export const ACP_REFUSAL =
	/^(?:failed to start: )?((?:Unsupported ACP protocol version (-?\d+)|Missing or malformed ACP protocol version); expected (\d+))$/;

/** Where a run's level came from, for the default row's tag. */
export type AxisSource = "settings" | "agent" | "prismalens";

type AxisSettings<K extends string, V> = Partial<
	Record<K, Partial<Record<HarnessId, V>> | undefined>
>;

/** A run's level: Settings, then the agent's own default, then PrismaLens's. */
export function effectiveAccess(
	s: AxisSettings<"accessLevels", AccessLevel>,
	harness: HarnessId,
	local: LocalDefault["permission"] | undefined,
): { level: AccessLevel; from: AxisSource } {
	const set = s.accessLevels?.[harness];
	if (set) return { level: set, from: "settings" };
	if (local?.level) return { level: local.level, from: "agent" };
	// A settings file that could not be read may name a narrower level.
	if (local?.unread) return { level: UNREAD_ACCESS_LEVEL, from: "prismalens" };
	return { level: DEFAULT_ACCESS_LEVEL, from: "prismalens" };
}

/** Context tokens above which a long-idle thread asks before it sends (#1024). */
export const COLD_RESUME_TOKENS = 50_000;

/** What a model is known to be, by evidence only (#1180): the person's own word, or the agent's. */
export const MODEL_LABELS = ["no-reasoning", "fast", "large-context"] as const;
export type ModelLabel = (typeof MODEL_LABELS)[number];

/** A model the operator added, with the name and labels they gave it (#1180). */
export interface CustomModel {
	id: string;
	name?: string;
	labels?: ModelLabel[];
}

/** An agent's custom models as objects; a stored bare id is a model with no name or labels. */
export function customModelsOf(
	list: readonly (string | CustomModel)[] | undefined,
): CustomModel[] {
	return (list ?? []).map((m) => (typeof m === "string" ? { id: m } : m));
}

const SMALL_MODEL = /\b(haiku|mini|nano|flash|lite|small)\b/i;

/** The agent's smallest listed model, by name; null when it lists none. */
export function smallestModel(
	models: readonly { id: string; name: string }[],
): string | null {
	return models.find((m) => SMALL_MODEL.test(`${m.id} ${m.name}`))?.id ?? null;
}

/** The title model to suggest, marked before smallest: only from the agent's own list; the bundled catalogue is a placeholder. */
export function titleModelOf(models: ChoosableModels): string | null {
	const offered = choosableModels(models);
	return offered.find((m) => m.naming)?.id ?? smallestModel(offered);
}

type ChoosableModels = {
	source: "harness" | "catalogue";
	state?: "unknown" | "empty" | "stale" | "confirmed";
	entries: readonly { id: string; name: string; naming?: boolean }[];
};

/** The rows a model may be picked from unasked: the agent's own list, unless a config edit made it stale. */
export function choosableModels<T extends ChoosableModels>(
	models: T,
): T["entries"] {
	return models.source === "harness" && models.state !== "stale"
		? models.entries
		: [];
}
