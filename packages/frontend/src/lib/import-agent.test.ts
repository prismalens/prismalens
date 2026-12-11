// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { pickImportAgent } from "./import-agent";

const CHOSEN = "google/gemini-4-neon";

const agent = (
	id: string,
	over: Partial<HarnessStatus> = {},
): HarnessStatus =>
	({
		id,
		label: id,
		binary: id,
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
		providerSignIn: "signed-in",
		models: {
			source: "harness",
			asOf: "",
			entries: [{ id: CHOSEN, name: "Gemini 4 Neon", status: null }],
		},
		checked: {
			at: "",
			outcome: "answers-acp",
			detail: "",
			version: null,
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
			providers: [],
		},
		...over,
	}) as HarnessStatus;

describe("pickImportAgent (#1239 (e) Done when 5)", () => {
	// Newest is turned off; the next has a chosen model whose provider it is not signed in to.
	const newest = agent("claude-code", { off: true });
	const middle = agent("opencode");
	const oldest = agent("codex");
	const used = [
		{ agent: "codex", lastUsed: 100 },
		{ agent: "claude-code", lastUsed: 300 },
		{ agent: "opencode", lastUsed: 200 },
	];

	it("skips the newest agent turned off and the next one not Ready for its chosen model, and picks the oldest Ready one", () => {
		expect(
			pickImportAgent(used, [newest, middle, oldest], { opencode: CHOSEN }, newest),
		).toEqual({ agent: "codex", ready: true });
	});

	it("picks the newest used agent when it is on and Ready", () => {
		expect(
			pickImportAgent(used, [agent("claude-code"), middle, oldest], {}, undefined),
		).toEqual({ agent: "claude-code", ready: true });
	});

	it("falls back to the default agent when none of the project's agents is Ready", () => {
		const fallback = agent("copilot");
		expect(
			pickImportAgent(
				[{ agent: "opencode", lastUsed: 1 }],
				[middle, fallback],
				{ opencode: CHOSEN },
				fallback,
			),
		).toEqual({ agent: "copilot", ready: true });
	});

	it("names the newest project agent that is on, not Ready, when neither it nor the default is Ready", () => {
		const signedOut = agent("opencode", { installed: false });
		expect(
			pickImportAgent(
				[
					{ agent: "claude-code", lastUsed: 9 },
					{ agent: "opencode", lastUsed: 5 },
				],
				[newest, signedOut],
				{},
				newest,
			),
		).toEqual({ agent: "opencode", ready: false });
	});

	it("returns the env-pinned agent and its readiness whatever the history says, Ready even when Settings has it Off", () => {
		const pinnedOff = agent("copilot", { off: true });
		const pinnedMissing = agent("copilot", { installed: false, checked: null });
		expect([
			pickImportAgent(used, [agent("claude-code"), middle, oldest, agent("copilot")], {}, oldest, agent("copilot")),
			pickImportAgent(used, [agent("claude-code"), pinnedOff], {}, oldest, pinnedOff),
			pickImportAgent(used, [agent("claude-code"), pinnedMissing], {}, oldest, pinnedMissing),
		]).toEqual([
			{ agent: "copilot", ready: true },
			{ agent: "copilot", ready: true },
			{ agent: "copilot", ready: false },
		]);
	});

	it("names an installed candidate before a newer not-installed one when nothing is Ready", () => {
		const missing = agent("opencode", { installed: false, checked: null });
		const installedUnchecked = agent("codex", { checked: null });
		expect(
			pickImportAgent(
				[
					{ agent: "opencode", lastUsed: 9 },
					{ agent: "codex", lastUsed: 5 },
				],
				[missing, installedUnchecked],
				{},
				undefined,
			),
		).toEqual({ agent: "codex", ready: false });
	});

	it("names the installed fallback before a not-installed project agent", () => {
		const missing = agent("opencode", { installed: false, checked: null });
		const fallback = agent("copilot", { checked: null });
		expect(
			pickImportAgent(
				[{ agent: "opencode", lastUsed: 9 }],
				[missing, fallback],
				{},
				fallback,
			),
		).toEqual({ agent: "copilot", ready: false });
	});
});
