// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The built-in price list behind the Usage estimate: the release's copy, and what the app read
 * from models.dev since. Each model keeps its earlier prices with their dates, so a turn keeps
 * the price in effect when it ran.
 */
import {
	BUNDLED_MODEL_CATALOGUE,
	catalogueModels,
	type ListPrice,
	type ListPrices,
	type ModelCatalogue,
} from "@prismalens/wire/config/harness";
import { z } from "zod";
import type { PrismaService } from "../../store/prisma/prisma.service.js";

const KEY = "MODEL_PRICES";

const Amount = z.number().nonnegative();
const PriceListSchema = z.object({
	/** The date of the newest list these prices come from. */
	readAt: z.iso.datetime({ offset: true }),
	/** Agent, then model, then its prices, oldest first. */
	agents: z.record(
		z.string(),
		z.record(
			z.string(),
			z
				.array(
					z.object({
						from: z.iso.datetime({ offset: true }),
						input: Amount,
						output: Amount,
						cacheRead: Amount.optional(),
						cacheWrite: Amount.optional(),
					}),
				)
				.min(1),
		),
	),
});
export type PriceList = z.infer<typeof PriceListSchema>;

type Db = Pick<PrismaService, "setting">;

const sameAmounts = (a: ListPrice, b: ListPrice) =>
	a.input === b.input &&
	a.output === b.output &&
	a.cacheRead === b.cacheRead &&
	a.cacheWrite === b.cacheWrite;

/** `kept` with the prices read at `at` added; an older list only adds models `kept` lacks. */
export function withPrices(
	kept: PriceList | null,
	prices: ListPrices,
	at: string,
): PriceList {
	const newer = !kept || Date.parse(at) > Date.parse(kept.readAt);
	const agents: PriceList["agents"] = { ...kept?.agents };
	for (const [agent, models] of Object.entries(prices)) {
		const known = { ...agents[agent] };
		for (const [model, price] of Object.entries(models)) {
			const past = known[model];
			const last = past?.at(-1);
			if (past && last && (!newer || sameAmounts(last, price))) continue;
			known[model] = [...(past ?? []), { from: at, ...price }];
		}
		agents[agent] = known;
	}
	return { readAt: newer ? at : kept.readAt, agents };
}

function releasePrices(catalogue: ModelCatalogue): ListPrices {
	const out: ListPrices = {};
	for (const agent of Object.keys(catalogue.harnesses))
		out[agent] = Object.fromEntries(
			catalogueModels(catalogue, agent).flatMap((m) =>
				m.price ? [[m.id, m.price]] : [],
			),
		);
	return out;
}

/** The stored list with the release's in it; a lost or damaged stored list is the release's alone. */
export async function readPriceList(
	db: Db,
	catalogue: ModelCatalogue = BUNDLED_MODEL_CATALOGUE,
): Promise<PriceList> {
	const row = await db.setting.findUnique({ where: { key: KEY } });
	let kept: PriceList | null = null;
	try {
		kept = PriceListSchema.safeParse(JSON.parse(row?.value ?? "")).data ?? null;
	} catch {
		// No row, or not JSON.
	}
	return withPrices(kept, releasePrices(catalogue), catalogue.updatedAt);
}

export async function storePriceList(db: Db, list: PriceList): Promise<void> {
	const value = JSON.stringify(list);
	await db.setting.upsert({
		where: { key: KEY },
		create: { key: KEY, value, type: "json", category: "usage" },
		update: { value },
	});
}

/** The price in effect at `at`; a time before the first price known takes that first one. */
export function listPriceAt(
	list: PriceList,
	agent: string,
	model: string,
	at: Date,
): ListPrice | null {
	const known = list.agents[agent]?.[model];
	return (
		known?.findLast((p) => Date.parse(p.from) <= at.getTime()) ??
		known?.[0] ??
		null
	);
}
