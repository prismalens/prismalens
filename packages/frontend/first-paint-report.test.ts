// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	NOT_AT_FIRST_PAINT,
	NOT_ON_PAGE,
	notAtFirstPaint,
} from "./first-paint-report";

const REASON =
	"a code-host provider, which only Settings → Git hosts and Add project render";
const PICKER_REASON =
	"the agent picker, which a thread opens only from its composer";

describe("notAtFirstPaint", () => {
	it("defines the code-host provider rule", () => {
		expect(Object.keys(NOT_AT_FIRST_PAINT)).toEqual([REASON]);
	});

	it("matches code-host sources, barrels and entry points with forward or back slashes", () => {
		const forbidden = [
			"packages/@prismalens/providers/src/code-host/github/github.provider.ts",
			"packages/@prismalens/providers/dist/code-host/gitlab/gitlab.provider.js",
			"packages/@prismalens/providers/src/code-hosts.ts",
			"packages/@prismalens/providers/dist/code-hosts.js",
			"packages/@prismalens/providers/src/registry.code-host.gen.ts",
			"packages/@prismalens/providers/dist/registry.code-host.gen.js",
			"C:\\repo\\packages\\@prismalens\\providers\\dist\\code-host\\bitbucket\\bitbucket.provider.js",
			"C:\\repo\\packages\\@prismalens\\providers\\src\\code-hosts.ts",
			"C:\\repo\\packages\\@prismalens\\providers\\dist\\registry.code-host.gen.js",
		];
		expect(notAtFirstPaint(forbidden)).toEqual(
			[...forbidden].sort().map((id) => `${id}: ${REASON}`),
		);
	});

	it("allows agent modules and agent barrels", () => {
		expect(
			notAtFirstPaint([
				"packages/@prismalens/providers/src/agents.ts",
				"packages/@prismalens/providers/dist/agents.js",
				"packages/@prismalens/providers/src/registry.agent.gen.ts",
				"packages/@prismalens/providers/dist/registry.agent.gen.js",
				"C:\\repo\\packages\\@prismalens\\providers\\dist\\agents.js",
				"C:\\repo\\packages\\@prismalens\\providers\\dist\\registry.agent.gen.js",
			]),
		).toEqual([]);
	});

	it("deduplicates repeated module ids and returns sorted entries", () => {
		const b = "packages/@prismalens/providers/dist/registry.code-host.gen.js";
		const a = "packages/@prismalens/providers/dist/code-hosts.js";
		expect(notAtFirstPaint([b, a, b])).toEqual([
			`${a}: ${REASON}`,
			`${b}: ${REASON}`,
		]);
		expect(notAtFirstPaint([])).toEqual([]);
	});

	it("defines the agent picker rule only on thread and diff pages", () => {
		expect(Object.keys(NOT_ON_PAGE)).toEqual(["thread", "diff"]);
		expect(Object.keys(NOT_ON_PAGE.thread)).toEqual([PICKER_REASON]);
		expect(Object.keys(NOT_ON_PAGE.diff)).toEqual([PICKER_REASON]);
		expect(NOT_ON_PAGE.home).toBeUndefined();
	});

	it("reports AgentPicker and kit Picker with forward or back slashes on thread and diff pages, sorted and deduplicated", () => {
		const agentPickerFwd = "packages/frontend/src/components/agent/AgentPicker.tsx";
		const kitPickerFwd = "packages/frontend/src/components/kit/Picker.tsx";
		const agentPickerBack =
			"C:\\repo\\packages\\frontend\\src\\components\\agent\\AgentPicker.tsx";
		const kitPickerBack =
			"C:\\repo\\packages\\frontend\\src\\components\\kit\\Picker.tsx";
		const expected = [
			agentPickerBack,
			kitPickerBack,
			agentPickerFwd,
			kitPickerFwd,
		]
			.sort()
			.map((id) => `${id}: ${PICKER_REASON}`);
		const input = [
			kitPickerFwd,
			agentPickerBack,
			agentPickerFwd,
			kitPickerBack,
			kitPickerFwd,
		];
		expect(notAtFirstPaint(input, "thread")).toEqual(expected);
		expect(notAtFirstPaint(input, "diff")).toEqual(expected);
	});

	it("allows agent-choice, PickerRow, AgentPicker.test.tsx and suffixed Picker ids on thread and diff pages", () => {
		const allowed = [
			"packages/frontend/src/components/agent/agent-choice.ts",
			"packages/frontend/src/components/kit/PickerRow.tsx",
			"packages/frontend/src/components/agent/AgentPicker.test.tsx",
			"packages/frontend/src/components/agent/AgentPicker.tsx?inline",
			"packages/frontend/src/components/kit/Picker.tsx.bak",
			"C:\\repo\\packages\\frontend\\src\\components\\agent\\agent-choice.ts",
			"C:\\repo\\packages\\frontend\\src\\components\\kit\\PickerRow.tsx",
			"C:\\repo\\packages\\frontend\\src\\components\\agent\\AgentPicker.test.tsx",
		];
		expect(notAtFirstPaint(allowed, "thread")).toEqual([]);
		expect(notAtFirstPaint(allowed, "diff")).toEqual([]);
	});

	it("allows AgentPicker and kit Picker on home and without a page while reporting code-host providers on every page", () => {
		const agentPicker = "packages/frontend/src/components/agent/AgentPicker.tsx";
		const kitPicker = "packages/frontend/src/components/kit/Picker.tsx";
		const codeHost = "packages/@prismalens/providers/src/code-hosts.ts";
		expect(notAtFirstPaint([agentPicker, kitPicker], "home")).toEqual([]);
		expect(notAtFirstPaint([agentPicker, kitPicker])).toEqual([]);
		expect(
			notAtFirstPaint([agentPicker, kitPicker, codeHost], "home"),
		).toEqual([`${codeHost}: ${REASON}`]);
		expect(notAtFirstPaint([agentPicker, kitPicker, codeHost])).toEqual([
			`${codeHost}: ${REASON}`,
		]);
		const expectedAll = [
			`${codeHost}: ${REASON}`,
			`${agentPicker}: ${PICKER_REASON}`,
			`${kitPicker}: ${PICKER_REASON}`,
		].sort();
		expect(
			notAtFirstPaint([kitPicker, codeHost, agentPicker], "thread"),
		).toEqual(expectedAll);
		expect(
			notAtFirstPaint([kitPicker, codeHost, agentPicker], "diff"),
		).toEqual(expectedAll);
	});
});
