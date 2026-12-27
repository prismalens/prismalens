// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * API prices out of a models.dev snapshot, for the release's catalogue and for the app's own
 * refresh. `sync-models.mjs` loads this file directly, so it imports nothing but data.
 */
import sources from "./catalogue-sources.json" with { type: "json" };

export const MODELS_DEV_URL = "https://models.dev/api.json";

/** USD per million tokens. */
export interface ListPrice {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
}
/** Agent id, then model id. */
export type ListPrices = Record<string, Record<string, ListPrice>>;

const record = (v: unknown): Record<string, unknown> =>
	typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

const amount = (v: unknown): number | undefined =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1_000_000
		? v
		: undefined;

/** A model's `cost` there as a price, or none without both an input and an output price. */
export function listPriceOf(cost: unknown): ListPrice | undefined {
	const c = record(cost);
	const input = amount(c.input);
	const output = amount(c.output);
	if (input === undefined || output === undefined) return undefined;
	const cacheRead = amount(c.cache_read);
	const cacheWrite = amount(c.cache_write);
	return {
		input,
		output,
		...(cacheRead === undefined ? {} : { cacheRead }),
		...(cacheWrite === undefined ? {} : { cacheWrite }),
	};
}

/** Every price the snapshot gives for the agents' own providers; null when it holds none. */
export function listPricesOf(snapshot: unknown): ListPrices | null {
	const out: ListPrices = {};
	const agents: Record<string, { providers: string[]; prefixed?: boolean }> =
		sources;
	for (const [agent, { providers, prefixed }] of Object.entries(agents))
		for (const provider of providers)
			for (const [id, model] of Object.entries(
				record(record(record(snapshot)[provider]).models),
			)) {
				const price = listPriceOf(record(model).cost);
				if (!price) continue;
				out[agent] ??= {};
				out[agent][prefixed ? `${provider}/${id}` : id] = price;
			}
	return Object.keys(out).length ? out : null;
}
