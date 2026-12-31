// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ModelIdentity,
	type ModelPrice,
	type ModelPrices,
	ModelPricesSchema,
	type TurnUsage,
} from "@prismalens/wire";
import {
	BUNDLED_MODEL_CATALOGUE,
	type ModelCatalogue,
} from "@prismalens/wire/config/harness";
import type { PrismaService } from "../../store/prisma/prisma.service.js";

const KEY = "USAGE_PRICES";

/** Settings → Usage → Prices: the stored list, or none when the row is missing or unreadable. */
export async function readPrices(
	prisma: Pick<PrismaService, "setting">,
): Promise<ModelPrices> {
	const row = await prisma.setting.findUnique({ where: { key: KEY } });
	try {
		const parsed = ModelPricesSchema.safeParse(JSON.parse(row?.value ?? ""));
		return parsed.success ? parsed.data : { prices: [] };
	} catch {
		return { prices: [] };
	}
}

/** Replaces the list; a second price for the same agent, provider and model keeps the last. */
export async function writePrices(
	prisma: Pick<PrismaService, "setting">,
	next: ModelPrices,
): Promise<ModelPrices> {
	const byKey = new Map<string, ModelPrice>();
	for (const p of ModelPricesSchema.parse(next).prices)
		byKey.set(JSON.stringify([p.agent, p.provider, p.model]), p);
	const value = JSON.stringify({ prices: [...byKey.values()] });
	await prisma.setting.upsert({
		where: { key: KEY },
		create: { key: KEY, value, type: "json", category: "usage" },
		update: { value },
	});
	return readPrices(prisma);
}

type Turn = Pick<ModelIdentity, "agent" | "provider" | "model">;

/**
 * The one price-match rule (#1180), for estimates and the per-model rows alike: agent and
 * model equal the price's, the model `reported` or `selected`. A provider-specific price
 * needs that provider `reported` or `inferred` and beats an `Any route` (provider null) one.
 * With none of yours, the model catalogue's price (models.dev, on the catalogue's date).
 */
export function matchPrice(
	prices: readonly ModelPrice[],
	turn: Turn,
	catalogue: ModelCatalogue = BUNDLED_MODEL_CATALOGUE,
): ModelPrice | null {
	const agent = turn.agent.value;
	const model = turn.model.value;
	if (!agent || !model || model === "mixed") return null;
	if (turn.model.source !== "reported" && turn.model.source !== "selected")
		return null;
	const same = prices.filter((p) => p.agent === agent && p.model === model);
	const provider =
		turn.provider.source === "reported" || turn.provider.source === "inferred"
			? turn.provider.value
			: null;
	return (
		(provider && same.find((p) => p.provider === provider)) ||
		same.find((p) => p.provider === null) ||
		builtInPrice(catalogue, agent, model)
	);
}

function builtInPrice(
	catalogue: ModelCatalogue,
	agent: string,
	model: string,
): ModelPrice | null {
	const entry = catalogue.harnesses[agent]?.models.find((m) => m.id === model);
	return entry?.price
		? { agent, provider: null, model, perMillion: { ...entry.price } }
		: null;
}

/**
 * Tokens x price / 1e6; cache tokens without their own price go at the input price, thoughts
 * at output. The total tells the adapter's shape: equal to the parts without thoughts, output
 * holds them; equal to input + output with cache, input holds the cache. Else each part once.
 */
export function estimateCost(usage: TurnUsage, price: ModelPrice): number {
	const m = price.perMillion;
	const input = usage.inputTokens ?? 0;
	const output = usage.outputTokens ?? 0;
	const cacheRead = usage.cacheReadTokens ?? 0;
	const cacheWrite = usage.cacheWriteTokens ?? 0;
	const thought = usage.thoughtTokens ?? 0;
	const total = usage.totalTokens;
	const cache = cacheRead + cacheWrite;
	const thoughtsInOutput = thought > 0 && total === input + output + cache;
	const cacheInInput = cache > 0 && cache <= input && total === input + output;
	return (
		((cacheInInput ? input - cache : input) * m.input +
			(output + (thoughtsInOutput ? 0 : thought)) * m.output +
			cacheRead * (m.cacheRead ?? m.input) +
			cacheWrite * (m.cacheWrite ?? m.input)) /
		1e6
	);
}
