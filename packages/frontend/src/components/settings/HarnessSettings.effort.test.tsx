// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffortRow } from "./HarnessSettings";

vi.mock("@/components/agent/AgentPicker", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/AgentPicker")>()),
	useAgentChoice: () => ({
		effective: {
			id: "codex",
			label: "Codex",
			checked: { outcome: "answers-acp", efforts: [] },
		},
		model: "",
		efforts: {},
	}),
}));
vi.mock("@/components/agent/agent-choice", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({
		effective: {
			id: "codex",
			label: "Codex",
			checked: { outcome: "answers-acp", efforts: [] },
		},
		model: "",
		efforts: {},
	}),
}));
vi.mock("@/lib/api/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks")>()),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn() }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("Settings' effort row (COMP1)", () => {
	it("still shows a locked effort chip for an agent with no levels", async () => {
		await act(async () => root.render(<EffortRow />));
		const chip = container.querySelector('[data-testid="effort-chip"]');
		expect(chip?.getAttribute("data-locked")).toBe("");
		expect(chip?.getAttribute("aria-disabled")).toBe("true");
	});
});
