// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { peekNewThreadSeed } from "@/components/thread/composer/quote";
import type { ImportedAgent } from "@/lib/import-agent";
import { useImportHandOff } from "./use-import-handoff";

/** What useAgentChoice answers: still loading, or loaded with no agent that runs. */
let choice: { isLoading: boolean; harnesses: []; models: object } | null;

vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => choice,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let handOff: ReturnType<typeof useImportHandOff>;

function Probe() {
	handOff = useImportHandOff();
	return null;
}

beforeEach(() => {
	container = document.createElement("div");
	root = createRoot(container);
	sessionStorage.clear();
});
afterEach(() => act(() => root.unmount()));

const AGENTS: ImportedAgent[] = [
	{ agent: "codex", lastUsed: 5 },
	{ agent: "copilot", lastUsed: 9 },
	{ agent: "claude-code", lastUsed: null },
];

/** Renders the hook with useAgentChoice answering `c`. */
const withChoice = (c: typeof choice) => {
	choice = c;
	act(() => root.render(<Probe />));
};

/** The hand-off's search with its random draft id swapped for the seed's harness. */
const handed = (agents: ImportedAgent[]) => {
	const { draft, ...rest } = handOff("repo-1", agents);
	return { ...rest, seeded: peekNewThreadSeed(draft)?.harness ?? null };
};

describe("useImportHandOff (#1239 (e))", () => {
	it("opens the project's newest agent, copilot, with its setup while agents load", () => {
		withChoice({ isLoading: true, harnesses: [], models: {} });
		expect(handed(AGENTS)).toEqual({
			project: "repo-1",
			setup: "copilot",
			agent: "copilot",
			seeded: "copilot",
		});
	});

	it("treats no agent choice yet as loading and opens the newest agent", () => {
		withChoice(null);
		expect(handed(AGENTS).agent).toBe("copilot");
	});

	it("picks among loaded agents once they load: none runs or is installed, so none", () => {
		withChoice({ isLoading: false, harnesses: [], models: {} });
		expect(handed(AGENTS)).toEqual({
			project: "repo-1",
			setup: "none",
			agent: undefined,
			seeded: null,
		});
	});

	it("reads the choice at hand-off, not at render: loading at render, loaded by the call", () => {
		withChoice({ isLoading: true, harnesses: [], models: {} });
		const atRender = handOff;
		const before = atRender("repo-1", AGENTS).setup;
		withChoice({ isLoading: false, harnesses: [], models: {} });
		expect([before, atRender("repo-1", AGENTS).setup]).toEqual([
			"copilot",
			"none",
		]);
	});
});
