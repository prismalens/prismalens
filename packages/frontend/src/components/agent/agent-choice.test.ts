// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { chipModel, defaultAccessOf, defaultModel, forLogin } from "./agent-choice";

const models = (
	source: "harness" | "catalogue",
	entries: { id: string; name: string }[],
): HarnessStatus["models"] => ({
	source,
	asOf: "",
	entries: entries.map((e) => ({ ...e, status: null })),
});

const EXTERNAL = { id: "opencode/external-free", name: "External Free" };
const CATALOGUE = { id: "opencode/catalogue-free", name: "Catalogue Free" };
const WORK_FREE = { id: "opencode/work-free", name: "Work Free" };
const WORK_PRO = { id: "opencode/work-pro", name: "Work Pro" };

const external: HarnessStatus = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	runnable: true,
	tested: null,
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: models("harness", [EXTERNAL]),
	checked: null,
};

const work: AgentInstance & { models?: HarnessStatus["models"] } = {
	id: "work",
	harness: "opencode",
	label: "Work",
	home: "",
	createdAt: "",
	checked: null,
	localDefault: { permission: null },
	models: models("harness", [WORK_FREE, WORK_PRO]),
};

describe("agent choice on a login", () => {
	it("names the login's own model, never the external login's", () => {
		const onWork = forLogin(external, [work], work.id);
		expect(onWork && defaultModel(onWork, null)).toEqual({
			id: WORK_FREE.id,
			name: WORK_FREE.name,
		});
		expect(onWork && chipModel(onWork, "")).toBe("Work Free");
	});

	it("keeps an explicit choice from the login's list", () => {
		const onWork = forLogin(external, [work], work.id);
		expect(onWork && defaultModel(onWork, WORK_PRO.id)).toEqual({
			id: WORK_PRO.id,
			name: WORK_PRO.name,
		});
		expect(onWork && chipModel(onWork, WORK_PRO.id)).toBe("Work Pro");
	});

	it("picks no model from a list a config edit made stale", () => {
		const stale = { ...external, models: { ...models("harness", [EXTERNAL]), state: "stale" as const } };
		expect(defaultModel(stale, null)).toBeNull();
	});

	it("still offers the external login's model when no login is named", () => {
		expect(defaultModel(forLogin(external, [work], null) ?? external, null)).toEqual({
			id: EXTERNAL.id,
			name: EXTERNAL.name,
		});
	});

	it.each([
		["a harness list", models("harness", [EXTERNAL])],
		["a catalogue", models("catalogue", [CATALOGUE])],
	])("names no model for a login that offers none, from %s", (_, fallback) => {
		const noOffer = { ...work, models: undefined };
		const onWork = forLogin(
			{ ...external, models: fallback },
			[noOffer],
			noOffer.id,
		);
		expect(onWork && defaultModel(onWork, null)).toBeNull();
		expect(onWork && chipModel(onWork, "")).toBe("OpenCode");
	});

});

describe("defaultAccessOf", () => {
	it("is Full access when nothing names a level, and Ask always until Settings is read", () => {
		const level = (unread: boolean) =>
			defaultAccessOf(external, { accessLevels: {}, unread }).level;
		expect([level(false), level(true)]).toEqual([
			{ level: "full-access", from: "prismalens" },
			{ level: "supervised", from: "prismalens" },
		]);
		expect(
			defaultAccessOf(undefined, { accessLevels: {}, unread: false }).level,
		).toEqual({ level: "supervised", from: "prismalens" });
	});
});
