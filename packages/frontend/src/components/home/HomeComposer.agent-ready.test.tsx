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
	pendingId: undefined as string | undefined,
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
	useCheckHarness: (id?: string) => ({
		mutate: h.check,
		isPending: id !== undefined && id === h.pendingId,
	}),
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
	h.pendingId = undefined;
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

describe("Home's agent chip says Checking while a check runs", () => {
	const chip = () =>
		container.querySelector<HTMLElement>('[aria-label*="Checking"]');
	const labels = () =>
		[...container.querySelectorAll("[aria-label]")].map((e) =>
			e.getAttribute("aria-label"),
		);

	it("says Checking, not 'not checked', while the check mutation is pending for that agent", async () => {
		h.pendingId = "gemini";
		h.effective = agent({ id: "gemini" });
		await render();
		expect(chip()?.getAttribute("aria-label")).toMatch(/Checking/);
		expect(labels().join("|")).not.toMatch(/not checked/);
		expect(container.textContent).toContain("Claude Code");
	});

	it("stops saying Checking when the box switches off the pending agent", async () => {
		h.pendingId = "gemini";
		h.effective = agent({ id: "gemini" });
		await render();
		expect(chip()?.getAttribute("aria-label")).toMatch(/Checking/);
		h.effective = agent({
			id: "cursor",
			checked: { outcome: "answers-acp", detail: "answers ACP" },
		});
		await render();
		expect(chip()).toBeNull();
	});

	it("says Checking when the server reports checking, though no mutation is pending", async () => {
		h.effective = agent({
			id: "copilot",
			checked: { outcome: "answers-acp", detail: "answers ACP" },
			checking: true,
		});
		await render();
		expect(chip()?.getAttribute("aria-label")).toMatch(/Checking/);
		expect(labels().join("|")).not.toMatch(/not checked/);
		expect(container.textContent).toContain("Claude Code");
	});
});
