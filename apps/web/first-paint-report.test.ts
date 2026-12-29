// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	entryAfterFrame,
	NOT_AT_FIRST_PAINT,
	NOT_ON_PAGE,
	notAtFirstPaint,
	preloadHints,
} from "./first-paint-report";

const REASON =
	"a code-host provider, which only Settings → Git hosts and Add project render";
const SDK_REASON =
	"the UI SDK, which only parts loaded after first content draw with";
const PICKER_REASON =
	"the agent picker, which a thread opens only from its composer";

describe("notAtFirstPaint", () => {
	it("defines the code-host provider and UI SDK rules", () => {
		expect(Object.keys(NOT_AT_FIRST_PAINT)).toEqual([REASON, SDK_REASON]);
	});

	it("matches the UI SDK's packages as pnpm installs them, not a file of ours that uses them", () => {
		const sdk = [
			"C:\\repo\\node_modules\\.pnpm\\x\\node_modules\\@ui-sdk\\react\\dist\\toast.js",
			"node_modules/.pnpm/@ui-sdk+core@0.1.0/node_modules/@ui-sdk/core/dist/index.js",
		];
		expect(
			notAtFirstPaint([...sdk, "apps/web/src/components/ui/toast-layer.tsx"]),
		).toEqual(sdk.map((id) => `${id}: ${SDK_REASON}`));
	});

	it("matches code-host sources, barrels and entry points with forward or back slashes", () => {
		const forbidden = [
			"packages/wire/src/providers/code-host/github/github.provider.ts",
			"packages/wire/dist/providers/code-host/gitlab/gitlab.provider.js",
			"packages/wire/src/providers/code-hosts.ts",
			"packages/wire/dist/providers/code-hosts.js",
			"packages/wire/src/providers/registry.code-host.gen.ts",
			"packages/wire/dist/providers/registry.code-host.gen.js",
			"C:\\repo\\packages\\wire\\dist\\providers\\code-host\\bitbucket\\bitbucket.provider.js",
			"C:\\repo\\packages\\wire\\src\\providers\\code-hosts.ts",
			"C:\\repo\\packages\\wire\\dist\\providers\\registry.code-host.gen.js",
		];
		expect(notAtFirstPaint(forbidden)).toEqual(
			[...forbidden].sort().map((id) => `${id}: ${REASON}`),
		);
	});

	it("allows agent modules and agent barrels", () => {
		expect(
			notAtFirstPaint([
				"packages/wire/src/providers/agents.ts",
				"packages/wire/dist/providers/agents.js",
				"packages/wire/src/providers/registry.agent.gen.ts",
				"packages/wire/dist/providers/registry.agent.gen.js",
				"C:\\repo\\packages\\wire\\dist\\providers\\agents.js",
				"C:\\repo\\packages\\wire\\dist\\providers\\registry.agent.gen.js",
			]),
		).toEqual([]);
	});

	it("deduplicates repeated module ids and returns sorted entries", () => {
		const b = "packages/wire/dist/providers/registry.code-host.gen.js";
		const a = "packages/wire/dist/providers/code-hosts.js";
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
		const agentPickerFwd = "apps/web/src/components/agent/AgentPicker.tsx";
		const kitPickerFwd = "apps/web/src/components/kit/Picker.tsx";
		const agentPickerBack =
			"C:\\repo\\apps\\web\\src\\components\\agent\\AgentPicker.tsx";
		const kitPickerBack =
			"C:\\repo\\apps\\web\\src\\components\\kit\\Picker.tsx";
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
			"apps/web/src/components/agent/agent-choice.ts",
			"apps/web/src/components/kit/PickerRow.tsx",
			"apps/web/src/components/agent/AgentPicker.test.tsx",
			"apps/web/src/components/agent/AgentPicker.tsx?inline",
			"apps/web/src/components/kit/Picker.tsx.bak",
			"C:\\repo\\apps\\web\\src\\components\\agent\\agent-choice.ts",
			"C:\\repo\\apps\\web\\src\\components\\kit\\PickerRow.tsx",
			"C:\\repo\\apps\\web\\src\\components\\agent\\AgentPicker.test.tsx",
		];
		expect(notAtFirstPaint(allowed, "thread")).toEqual([]);
		expect(notAtFirstPaint(allowed, "diff")).toEqual([]);
	});

	it("allows AgentPicker and kit Picker on home and without a page while reporting code-host providers on every page", () => {
		const agentPicker = "apps/web/src/components/agent/AgentPicker.tsx";
		const kitPicker = "apps/web/src/components/kit/Picker.tsx";
		const codeHost = "packages/wire/src/providers/code-hosts.ts";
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

const ENTRY =
	'<script type="module" crossorigin src="/assets/index-a.js"></script>';
const SHELL =
	'<link rel="modulepreload" crossorigin href="/assets/shell-b.js">';
const FRAME = '<div id="root"></div><div id="boot">frame</div>';

it("puts the entry's script once, after the boot frame, and leaves the preloads in the head", () => {
	expect(
		entryAfterFrame(
			`<head>${ENTRY}${SHELL}</head><body>${FRAME}</body></html>`,
		),
	).toBe(`<head>${SHELL}</head><body>${FRAME}${ENTRY}</body></html>`);
});

it("keeps the landing page's own preloads in the head when the entry moves", () => {
	const html = entryAfterFrame(
		preloadHints(`<head>${ENTRY}${SHELL}</head><body>${FRAME}</body>`, {
			home: ["assets/home-c.js", "assets/shell-b.js"],
		}),
	);
	const [head, body] = html.split("</head>");
	expect(head).toContain('["/assets/home-c.js"]');
	expect(body).toBe(`<body>${FRAME}${ENTRY}</body>`);
});

it("refuses a page with no entry script", () => {
	expect(() => entryAfterFrame(`<body>${FRAME}</body>`)).toThrow(
		"index.html has no module script or no body to end with it",
	);
});
