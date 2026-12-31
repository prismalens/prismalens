#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Rebuilds the bundled model catalogue from the models.dev snapshot, nightly in
 * `agent-release-watch.yml` and in the pin-bump PR: each harness's models (from the providers its registry entry names), each
 * model's maker (`model-makers.json`, with every provider's name). The app never fetches models.dev (#1101).
 *
 *   sync-models.mjs [--from api.json] [--date YYYY-MM-DD]
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { makerLetters } from "../packages/wire/src/config/providers/model-makers.ts";
import { writeJsonFormatted } from "./lib/write-json.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "apps/runtime/src/host/config/providers");
export const SOURCE = "https://models.dev/api.json";
/** Older models drop out of the fallback list; an agent's own list still shows them. */
const WINDOW_DAYS = 548;

const usable = (m) =>
	m.tool_call === true &&
	(m.modalities?.input ?? ["text"]).includes("text") &&
	(m.modalities?.output ?? ["text"]).includes("text");

/** models.dev `cost` (USD per million tokens) as the catalogue's price, or none without input and output. */
const priceOf = (cost) => {
	if (typeof cost?.input !== "number" || typeof cost?.output !== "number")
		return undefined;
	return {
		input: cost.input,
		output: cost.output,
		...(typeof cost.cache_read === "number"
			? { cacheRead: cost.cache_read }
			: {}),
		...(typeof cost.cache_write === "number"
			? { cacheWrite: cost.cache_write }
			: {}),
	};
};

export function build(api, sources, date) {
	const cutoff = Date.parse(date) - WINDOW_DAYS * 86_400_000;
	const makers = {};
	const maker = (id) => {
		const name = api[id]?.name ?? id;
		makers[id] ??= { name, letters: makerLetters(name) };
		return id;
	};
	const harnesses = {};
	for (const [harness, src] of Object.entries(sources)) {
		const models = [];
		for (const provider of src.providers) {
			for (const m of Object.values(api[provider]?.models ?? {})) {
				if (!usable(m)) continue;
				if (Date.parse(m.release_date ?? date) < cutoff) continue;
				const free = m.cost?.input === 0 && m.cost?.output === 0;
				// Each fact is its own field: a deprecated free model is both legacy and training.
				const id = src.prefixed ? `${provider}/${m.id}` : m.id;
				models.push({
					id,
					name: m.name,
					status: m.status === "deprecated" ? "legacy" : "current",
					...(src.freeIsTraining && free ? { training: true } : {}),
					maker: maker(m.canonical_model_id?.split("/")[0] ?? provider),
					...(priceOf(m.cost) ? { price: priceOf(m.cost) } : {}),
					...(id === src.naming ? { naming: true } : {}),
				});
			}
		}
		models.sort((a, b) => a.id.localeCompare(b.id));
		harnesses[harness] = { models };
	}
	const providers = Object.fromEntries(
		Object.keys(api)
			.sort()
			.map((id) => [id, { name: api[id].name }]),
	);
	const updatedAt = `${date}T00:00:00Z`;
	return {
		catalogue: { version: 1, updatedAt, source: SOURCE, harnesses },
		makers: {
			updatedAt,
			source: SOURCE,
			makers: Object.fromEntries(Object.entries(makers).sort()),
			providers,
		},
	};
}

const same = (a, b) =>
	JSON.stringify({ ...a, updatedAt: 0 }) ===
	JSON.stringify({ ...b, updatedAt: 0 });

async function main() {
	const { values } = parseArgs({
		options: { from: { type: "string" }, date: { type: "string" } },
	});
	const api = values.from
		? JSON.parse(readFileSync(values.from, "utf8"))
		: await (await fetch(SOURCE)).json();
	const date = values.date ?? new Date().toISOString().slice(0, 10);
	const sources = JSON.parse(
		readFileSync(join(DIR, "catalogue-sources.json"), "utf8"),
	);
	const out = build(api, sources, date);
	for (const [file, data] of [
		["model-catalogue.json", out.catalogue],
		["model-makers.json", out.makers],
	]) {
		const path = join(DIR, file);
		const before = existsSync(path)
			? JSON.parse(readFileSync(path, "utf8"))
			: null;
		// An unchanged snapshot keeps its date, so the nightly opens no empty PR.
		if (before && same(before, data)) data.updatedAt = before.updatedAt;
		writeJsonFormatted([[path, data]]);
	}
	const counts = Object.entries(out.catalogue.harnesses)
		.map(([h, v]) => `${h} ${v.models.length}`)
		.join(", ");
	console.log(`model-catalogue.json from ${SOURCE} on ${date}: ${counts}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
