// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type GatewayToolData, gatewayTools } from "./index.js";
import { type BrowserData, browserTools } from "./browser.js";
import { TOOLS_CALL, TOOLS_SEARCH } from "../../../integrations/harness/index.js";
import { PL_TOOLS } from "@prismalens/wire/schemas";

const NO_DATA = new Proxy({}, { get: () => ({}) }) as GatewayToolData;

const STUB_BROWSER_DATA: BrowserData = {
	enabled: async () => true,
	call: async () => ({ value: {} }),
};

describe("gateway tool registry coverage (#1125)", () => {
	it("every served tool has a registry entry in PL_TOOLS", () => {
		const registeredTools = [
			...gatewayTools(NO_DATA),
			...browserTools(STUB_BROWSER_DATA),
		];
		const servedNames = [
			...registeredTools.map((t) => t.name),
			TOOLS_SEARCH,
			TOOLS_CALL,
		];

		const sortedServed = [...new Set(servedNames)].sort();
		const sortedRegistry = Object.keys(PL_TOOLS).sort();

		expect(sortedServed).toEqual(sortedRegistry);
	});

	it("every registered tool matches PL_TOOLS title, describe, access and rule", () => {
		const registeredTools = [
			...gatewayTools(NO_DATA),
			...browserTools(STUB_BROWSER_DATA),
		];

		for (const tool of registeredTools) {
			const expected = PL_TOOLS[tool.name as keyof typeof PL_TOOLS];
			expect(tool.title, `${tool.name} title`).toBe(expected.title);
			expect(tool.description, `${tool.name} description`).toBe(
				expected.describe,
			);
			expect(tool.effect, `${tool.name} effect`).toBe(expected.access);
			expect(tool.rule, `${tool.name} rule`).toBe(expected.rule);
		}
	});

	it("a tool that follows the thread's level says what it asks and how it ended, and no other tool claims to ask", () => {
		const tools = [...gatewayTools(NO_DATA), ...browserTools(STUB_BROWSER_DATA)];
		const level = tools.filter((t) => t.rule === "level");
		expect(level.map((t) => t.name).sort()).toEqual(["pl_command_start", "pl_pr_create", "pl_pr_finish", "pl_thread_batch", "pl_thread_rewind", "pl_thread_send", "pl_thread_start", "pl_thread_stop", "pl_turn_revert"]);
		// These two have an executor of their own (tree-gateway.service.ts), which says how they ended.
		const own = ["pl_thread_rewind", "pl_thread_start"];
		expect(level.filter((t) => !t.done).map((t) => t.name).sort()).toEqual(own);
		for (const t of level) expect([typeof t.askFirst, t.runsCode], t.name).toEqual(["function", undefined]);
		expect(tools.filter((t) => t.askFirst && t.rule !== "level")).toEqual([]);
	});

	it("only a tool left to the agent's own prompt is kept out of the calls PrismaLens allows for it", () => {
		const tools = [...gatewayTools(NO_DATA), ...browserTools(STUB_BROWSER_DATA)];
		const left = (names: { name: string }[]) => names.map((t) => t.name).sort();
		expect(left(tools.filter((t) => t.runsCode))).toEqual(left(tools.filter((t) => t.rule === "agent")));
	});
});
