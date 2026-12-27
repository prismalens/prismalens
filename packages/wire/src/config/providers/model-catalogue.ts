// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The model catalogue (#639): which model ids prismalens knows per harness, as
 * data, with no fetch: a bundled file ships with every
 * release, an operator's copy may replace it, `updatedAt` inside the file
 * decides which one wins, and an invalid file keeps the last good one. Only its
 * prices are refreshed at runtime (the runtime's `usage/price-refresh.service.ts`).
 *
 * The catalogue annotates, it never rejects: a model id it does not know is
 * passed through as typed, and a harness's own list (ACP `configOptions`,
 * category `model`) wins wherever the harness offers one.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import bundled from "./model-catalogue.json" with { type: "json" };

/**
 * `status` is `current` or `legacy`. `training` marks a tier that pays for itself with
 * your prompts (R4.2), whatever its status.
 */
const ModelEntrySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().min(1),
		name: z.string().min(1),
		status: z.enum(["current", "legacy"]),
		training: z.boolean().optional(),
		/** Its maker's models.dev id (`modelMaker`). */
		maker: z.string().min(1).optional(),
		/** USD per million tokens on the catalogue's date, behind the Usage estimate. */
		price: z
			.object({
				input: z.number().nonnegative(),
				output: z.number().nonnegative(),
				cacheRead: z.number().nonnegative().optional(),
				cacheWrite: z.number().nonnegative().optional(),
			})
			.optional(),
	}),
);
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

const ModelCatalogueSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		version: z.literal(1),
		updatedAt: z.iso.datetime({ offset: true }),
		source: z.string().optional(),
		harnesses: z.record(
			z.string(),
			z.object({
				/** The models that may write this agent's thread names, best first. */
				naming: z.array(z.string().min(1)).optional(),
				models: z.array(ModelEntrySchema),
			}),
		),
	}),
);
export type ModelCatalogue = z.infer<typeof ModelCatalogueSchema>;

/** The catalogue, or null with the reason when `raw` is not one. Unknown keys are dropped, never fatal. */
export function parseModelCatalogue(
	raw: unknown,
): { catalogue: ModelCatalogue } | { error: string } {
	const parsed = ModelCatalogueSchema.safeParse(raw);
	if (parsed.success) return { catalogue: parsed.data };
	const issue = parsed.error.issues[0];
	return {
		error: `${issue?.path.join(".") || "catalogue"}: ${issue?.message ?? "invalid"}`,
	};
}

export const BUNDLED_MODEL_CATALOGUE: ModelCatalogue = (() => {
	const parsed = parseModelCatalogue(bundled);
	if ("error" in parsed)
		throw new Error(`bundled model catalogue is invalid: ${parsed.error}`);
	return parsed.catalogue;
})();

/**
 * The newer of the bundled catalogue and a candidate copy, by `updatedAt`, not
 * by which was read last. An invalid candidate keeps the bundled one and says why.
 */
export function pickModelCatalogue(
	candidate: unknown,
	base: ModelCatalogue = BUNDLED_MODEL_CATALOGUE,
): {
	catalogue: ModelCatalogue;
	source: "bundled" | "operator";
	warning?: string;
} {
	if (candidate === undefined) return { catalogue: base, source: "bundled" };
	const parsed = parseModelCatalogue(candidate);
	if ("error" in parsed)
		return {
			catalogue: base,
			source: "bundled",
			warning: `model catalogue ignored, kept the bundled one: ${parsed.error}`,
		};
	return Date.parse(parsed.catalogue.updatedAt) > Date.parse(base.updatedAt)
		? { catalogue: parsed.catalogue, source: "operator" }
		: { catalogue: base, source: "bundled" };
}

export function catalogueModels(
	catalogue: ModelCatalogue,
	harnessId: string,
): ModelEntry[] {
	return catalogue.harnesses[harnessId]?.models ?? [];
}

/**
 * The entry of an agent's own list that is its naming model: the first of the catalogue's
 * that it offers, by id, else by an alias that is one word of it, as `haiku` is of
 * `claude-haiku-5-5`. None offered is none: a model nobody picked may train on the text.
 */
export function namingModelId(
	catalogue: ModelCatalogue,
	harnessId: string,
	offered: readonly string[],
): string | undefined {
	for (const picked of catalogue.harnesses[harnessId]?.naming ?? []) {
		if (offered.includes(picked)) return picked;
		const words = picked.split("-");
		const alias = offered.find((id) => words.includes(id));
		if (alias) return alias;
	}
	return undefined;
}

/** What the catalogue says about `modelId`; `known: false` is a note, never a refusal. */
export function annotateModel(
	catalogue: ModelCatalogue,
	harnessId: string,
	modelId: string,
): { known: true; entry: ModelEntry } | { known: false } {
	const entry = catalogueModels(catalogue, harnessId).find(
		(m) => m.id === modelId,
	);
	return entry ? { known: true, entry } : { known: false };
}

/**
 * The maker of a model a harness runs: the catalogue's, else the harness's own vendor, else
 * the provider its id is routed through; null when none of those is known (#1101).
 */
export function modelMakerId(
	catalogue: ModelCatalogue,
	harnessId: string,
	modelId: string,
	vendor?: string,
): string | null {
	const note = annotateModel(catalogue, harnessId, modelId);
	if (note.known && note.entry.maker) return note.entry.maker;
	const slash = modelId.indexOf("/");
	return vendor ?? (slash > 0 ? modelId.slice(0, slash) : null);
}
