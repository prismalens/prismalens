// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "./sync-models.mjs";

test("deprecated free models retain training independently of lifecycle status", () => {
	const model = (id, status, cost) => ({
		id,
		name: id,
		status,
		cost,
		tool_call: true,
	});
	const api = {
		provider: {
			name: "Provider",
			models: {
				old: model("old", "deprecated", { input: 0, output: 0 }),
				free: model("free", "active", { input: 0, output: 0 }),
				paid: model("paid", "deprecated", { input: 1, output: 0 }),
			},
		},
	};
	const sources = {
		alpha: { providers: ["provider"], freeIsTraining: true },
		beta: { providers: ["provider"], freeIsTraining: false },
	};
	const { catalogue } = build(api, sources, "2026-01-01");
	assert.deepEqual(catalogue.harnesses.alpha.models, [
		{
			id: "free",
			name: "free",
			status: "current",
			training: true,
			maker: "provider",
			price: { input: 0, output: 0 },
		},
		{
			id: "old",
			name: "old",
			status: "legacy",
			training: true,
			maker: "provider",
			price: { input: 0, output: 0 },
		},
		{
			id: "paid",
			name: "paid",
			status: "legacy",
			maker: "provider",
			price: { input: 1, output: 0 },
		},
	]);
	assert.deepEqual(catalogue.harnesses.beta.models[1], {
		id: "old",
		name: "old",
		status: "legacy",
		maker: "provider",
		price: { input: 0, output: 0 },
	});
});

test("the naming models keep their order, and a free model named as not training carries no mark", () => {
	const model = (id) => ({
		id,
		name: id,
		tool_call: true,
		cost: { input: 0, output: 0 },
	});
	const api = {
		provider: { name: "Provider", models: { a: model("a"), b: model("b") } },
	};
	const { catalogue } = build(
		api,
		{
			alpha: {
				providers: ["provider"],
				freeIsTraining: true,
				notTraining: ["b"],
				naming: ["b", "a"],
			},
		},
		"2026-01-01",
	);
	assert.deepEqual(catalogue.harnesses.alpha.naming, ["b", "a"]);
	assert.deepEqual(
		catalogue.harnesses.alpha.models.map((m) => [m.id, m.training]),
		[
			["a", true],
			["b", undefined],
		],
	);
});

test("each model keeps its models.dev price per million tokens, and one without a price has none", () => {
	const model = (id, cost) => ({ id, name: id, tool_call: true, cost });
	const api = {
		openai: {
			name: "OpenAI",
			models: {
				bare: model("bare"),
				half: model("half", { input: 1 }),
				priced: model("priced", {
					input: 1.25,
					output: 10,
					cache_read: 0.125,
				}),
			},
		},
	};
	const { catalogue } = build(
		api,
		{ codex: { providers: ["openai"] } },
		"2026-01-01",
	);
	assert.deepEqual(
		catalogue.harnesses.codex.models.map((m) => [m.id, m.price]),
		[
			["bare", undefined],
			["half", undefined],
			["priced", { input: 1.25, output: 10, cacheRead: 0.125 }],
		],
	);
});
