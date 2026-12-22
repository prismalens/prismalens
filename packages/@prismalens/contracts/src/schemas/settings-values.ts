// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AccessLevel,
	DEFAULT_ACCESS_LEVEL,
	type HarnessId,
} from "@prismalens/config/harness";
// Zod-free, so the shell reads these without loading a schema (#1130).
import type { LocalDefault } from "./settings.js";

export const ACP_REFUSAL =
	/^(?:failed to start: )?((?:Unsupported ACP protocol version (-?\d+)|Missing or malformed ACP protocol version); expected (\d+))$/;

/** Settings → Agent → Unattended turn limit, in minutes; 15 when unset (#1334). */
export const UNATTENDED_TURN_MINUTES = [5, 15, 30, 60, 120, 240, 480] as const;
export type UnattendedTurnMinutes = (typeof UNATTENDED_TURN_MINUTES)[number];
export const UNATTENDED_TURN_DEFAULT_MINUTES: UnattendedTurnMinutes = 15;

/** Where a run's level came from, for the default row's tag. */
export type AxisSource = "settings" | "agent" | "prismalens";

type AxisSettings<K extends string, V> = Partial<
	Record<K, Partial<Record<HarnessId, V>> | undefined>
>;

/**
 * A run an alert starts has nobody to answer an ask: the agent runs its Auto mode and
 * PrismaLens refuses whatever it still asks, as headless agent runs do (#818 w5-29).
 */
export const AUTO_START_ACCESS_LEVEL: AccessLevel = "auto";

/** An alert-started run: Auto. A run you start: Settings, then the agent's own default, then PrismaLens's. */
export function effectiveAccess(
	s: AxisSettings<"accessLevels", AccessLevel>,
	harness: HarnessId,
	local: LocalDefault["permission"] | undefined,
	autoStart = false,
): { level: AccessLevel; from: AxisSource } {
	if (autoStart) return { level: AUTO_START_ACCESS_LEVEL, from: "prismalens" };
	const set = s.accessLevels?.[harness];
	if (set) return { level: set, from: "settings" };
	if (local?.level) return { level: local.level, from: "agent" };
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

/** The title model to suggest: only from the agent's own list; the bundled catalogue is a placeholder. */
export function titleModelOf(models: ChoosableModels): string | null {
	return smallestModel(choosableModels(models));
}

type ChoosableModels = {
	source: "harness" | "catalogue";
	state?: "unknown" | "empty" | "stale" | "confirmed";
	entries: readonly { id: string; name: string }[];
};

/** The rows a model may be picked from unasked: the agent's own list, unless a config edit made it stale. */
export function choosableModels<T extends ChoosableModels>(
	models: T,
): T["entries"] {
	return models.source === "harness" && models.state !== "stale"
		? models.entries
		: [];
}
