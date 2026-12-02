// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentReady } from "./HomeComposer";

const h = vi.hoisted(() => ({
	effective: undefined as unknown,
	check: vi.fn(),
}));

vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	useAgentChoice: () => ({
		isLoading: false,
		effective: h.effective,
		model: "",
	}),
}));
vi.mock("@/lib/api/hooks", () => ({
	useServices: () => ({ data: { data: [] } }),
	useRepositories: () => ({ data: { data: [] } }),
	useCheckHarness: () => ({ mutate: h.check, isPending: false }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const agent = (over: Record<string, unknown>) => ({
	id: "claude-code",
	label: "Claude Code",
	installed: true,
	checked: null,
	providerSignIn: "na",
	models: { source: "harness", asOf: "", entries: [] },
	...over,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.check.mockReset();
	h.effective = undefined;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = () => act(async () => root.render(<AgentReady />));

describe("Home's agent chip checks a never-checked agent (#1215)", () => {
	it("asks for one isolated background check of an installed, never-checked agent, however often it renders", async () => {
		h.effective = agent({});
		await render();
		await render();
		expect(h.check).toHaveBeenCalledTimes(1);
		expect(h.check).toHaveBeenCalledWith({
			id: "claude-code",
			background: true,
		});
	});

	// Each case uses its own id: Home asks once per id per page load, which would hide a lost guard.
	it("asks for no check of an agent that already answered", async () => {
		h.effective = agent({
			id: "codex",
			checked: { outcome: "answers-acp", detail: "answers ACP" },
		});
		await render();
		expect(h.check).not.toHaveBeenCalled();
	});

	it("asks for no check of an agent that is not installed", async () => {
		h.effective = agent({ id: "opencode", installed: false });
		await render();
		expect(h.check).not.toHaveBeenCalled();
	});
});
