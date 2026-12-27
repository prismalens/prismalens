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
		},
		{
			id: "old",
			name: "old",
			status: "legacy",
			training: true,
			maker: "provider",
		},
		{ id: "paid", name: "paid", status: "legacy", maker: "provider" },
	]);
	assert.deepEqual(catalogue.harnesses.beta.models[1], {
		id: "old",
		name: "old",
		status: "legacy",
		maker: "provider",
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
