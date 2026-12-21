// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { AGENT_IDS, AGENT_REGISTRY, levelInForce, supportedLevels } from "./index.js";

const modes = (...ids: string[]) => ids.map((id) => ({ id, name: id }));

describe("supportedLevels", () => {
	it("declares an enforcement on every level of every agent", () => {
		const shapes = AGENT_IDS.map((id) =>
			Object.values(AGENT_REGISTRY[id].levels).map((l) => l.enforcement),
		);
		expect(shapes.flat().every((e) => e === "native" || e === "asks")).toBe(true);
		expect(shapes.flat()).toHaveLength(AGENT_IDS.length * 4);
	});

	it("records Antigravity's Auto and every level of a mode-less agent as answered asks", () => {
		expect(AGENT_REGISTRY.antigravity.levels.auto.enforcement).toBe("asks");
		expect(AGENT_REGISTRY.antigravity.levels["full-access"].enforcement).toBe("native");
		expect(Object.values(AGENT_REGISTRY.grok.levels).map((l) => l.enforcement)).toEqual([
			"asks",
			"asks",
			"asks",
			"asks",
		]);
	});

	it("keeps all four levels before any check has listed the agent's modes", () => {
		expect(supportedLevels("antigravity", null)).toEqual([
			"supervised",
			"auto-edits",
			"auto",
			"full-access",
		]);
	});

	it("drops an Antigravity level whose mode its session did not advertise", () => {
		expect(supportedLevels("antigravity", modes("default", "yolo"))).toEqual([
			"supervised",
			"auto",
			"full-access",
		]);
	});
});

describe("levelInForce", () => {
	it("runs a level the agent offers as itself, with its enforcement", () => {
		expect(levelInForce("antigravity", "auto", modes("default", "auto_edit", "yolo"))).toEqual({
			asked: "auto",
			level: "auto",
			enforcement: "asks",
			lowered: false,
		});
	});

	it("lowers a stored level the agent does not advertise to the nearest narrower one", () => {
		expect(levelInForce("antigravity", "auto-edits", modes("default", "yolo"))).toEqual({
			asked: "auto-edits",
			level: "supervised",
			enforcement: "native",
			lowered: true,
		});
	});

	it("never raises: with nothing narrower offered it refuses", () => {
		expect(levelInForce("antigravity", "supervised", modes("yolo"))).toBeNull();
	});

	it("shows Codex's read-only fallback as Ask always, the level that mode runs", () => {
		expect(levelInForce("codex", "auto-edits", modes("read-only", "agent"))).toEqual({
			asked: "auto-edits",
			level: "supervised",
			enforcement: "native",
			lowered: true,
		});
	});

	it("keeps Claude's Auto on its Accept Edits fallback as Auto, held by answering its asks", () => {
		expect(levelInForce("claude-code", "auto", modes("default", "acceptEdits"))).toEqual({
			asked: "auto",
			level: "auto",
			enforcement: "asks",
			lowered: false,
		});
	});
});
