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

	it("records Antigravity's Auto-accept edits and every level of a mode-less agent as answered asks", () => {
		expect(AGENT_REGISTRY.antigravity.levels["auto-edits"].enforcement).toBe("asks");
		expect(AGENT_REGISTRY.antigravity.levels.auto.enforcement).toBe("native");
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

	// Antigravity 1.6.1 advertises these four and refuses any other id with -32602 Unknown mode.
	it("holds every level on the modes Antigravity 1.6.1 advertises", () => {
		expect(supportedLevels("antigravity", modes("default", "accept-edits", "auto", "plan"))).toEqual([
			"supervised",
			"auto-edits",
			"auto",
			"full-access",
		]);
	});

	it("offers Auto only on the agents with a reviewer of their own", () => {
		expect(AGENT_IDS.filter((id) => supportedLevels(id).includes("auto"))).toEqual(["claude-code", "codex", "antigravity"]);
		expect(supportedLevels("claude-code", modes("default", "acceptEdits", "bypassPermissions"))).toEqual([
			"supervised",
			"auto-edits",
			"full-access",
		]);
	});

	it("drops a Claude level whose mode and fallback its session did not advertise", () => {
		expect(supportedLevels("claude-code", modes("default", "plan"))).toEqual(["supervised"]);
	});
});

describe("levelInForce", () => {
	it("runs a level the agent offers as itself, with its enforcement", () => {
		expect(levelInForce("antigravity", "auto", modes("default", "auto", "plan"))).toEqual({
			asked: "auto",
			level: "auto",
			enforcement: "native",
			lowered: false,
		});
	});

	it("lowers Antigravity's Auto to Auto-accept edits, held by answering its asks, on a version without Auto", () => {
		expect(levelInForce("antigravity", "auto", modes("default", "plan"))).toEqual({
			asked: "auto",
			level: "auto-edits",
			enforcement: "asks",
			lowered: true,
		});
	});

	it("lowers a stored level the agent does not advertise to the nearest narrower one", () => {
		expect(levelInForce("claude-code", "auto-edits", modes("default", "plan"))).toEqual({
			asked: "auto-edits",
			level: "supervised",
			enforcement: "native",
			lowered: true,
		});
	});

	it("never raises: with nothing narrower offered it refuses", () => {
		expect(levelInForce("antigravity", "supervised", modes("plan"))).toBeNull();
	});

	it("shows Codex's read-only fallback as Ask always, the level that mode runs", () => {
		expect(levelInForce("codex", "auto-edits", modes("read-only", "agent"))).toEqual({
			asked: "auto-edits",
			level: "supervised",
			enforcement: "native",
			lowered: true,
		});
	});

	it("lowers Claude's Auto to Auto-accept edits when its session offers no reviewer", () => {
		expect(levelInForce("claude-code", "auto", modes("default", "acceptEdits"))).toEqual({
			asked: "auto",
			level: "auto-edits",
			enforcement: "native",
			lowered: true,
		});
	});

	it.each(["opencode", "cursor", "copilot", "grok", "local"] as const)(
		"lowers Auto to Auto-accept edits on %s, which has no reviewer, before and after a check lists its modes",
		(agent) => {
			const lowered = { asked: "auto", level: "auto-edits", lowered: true };
			expect([levelInForce(agent, "auto"), levelInForce(agent, "auto", modes("build", "plan"))]).toMatchObject([lowered, lowered]);
		},
	);
});
