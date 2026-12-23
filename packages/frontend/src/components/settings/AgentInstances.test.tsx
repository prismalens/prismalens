// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/contracts";
import { QueryClient, useMutation } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentInstances } from "./AgentInstances";

const removeSpy = vi.fn(async (_input: { id: string }) => ({}));
const mutationClient = new QueryClient();
let mockInstances: AgentInstance[] = [];

vi.mock("@/lib/api/hooks", () => ({
	useCreateAgentInstance: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useHarnesses: () => ({ data: { instances: mockInstances } }),
	useCheckHarness: () =>
		useMutation({ mutationFn: async () => ({}) }, mutationClient),
	useRemoveAgentInstance: () =>
		useMutation(
			{ mutationFn: (input: { id: string }) => removeSpy(input) },
			mutationClient,
		),
}));

const agent = { id: "claude-code", label: "Claude Code" } as HarnessStatus;
const work: AgentInstance = {
	id: "clwork",
	harness: "claude-code",
	label: "Work",
	home: "/instances/clwork/home",
	localDefault: { permission: null },
	endpoint: null,
	createdAt: "2026-01-01T00:00:00Z",
	checked: null,
};
const KEYCHAIN_SENTENCE =
	"Its token may also be in your keychain, in an entry whose name starts with “Claude Code-credentials”. PrismaLens leaves that entry; remove it there if you want it gone.";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (typeof Element.prototype.hasPointerCapture === "undefined") {
	Element.prototype.hasPointerCapture = () => false;
}

const byId = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const must = (id: string) => {
	const el = byId(id);
	if (!el) throw new Error(`Missing test element: ${id}`);
	return el;
};
const click = (id: string) =>
	act(async () => {
		must(id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
const draw = (instances: AgentInstance[]) => {
	mockInstances = instances;
	return act(async () => root.render(<AgentInstances agent={agent} />));
};

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	removeSpy.mockReset();
	removeSpy.mockResolvedValue({});
	mutationClient.clear();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	for (const el of Array.from(
		document.body.querySelectorAll(
			'[data-float="dialog"], [data-float="scrim"]',
		),
	)) {
		el.parentElement?.remove();
	}
});

describe("removing an added agent login", () => {
	it("opens no dialog until Remove is pressed", async () => {
		await draw([work]);

		expect(must("agent-instance-remove-clwork").textContent).toBe("Remove");
		expect(byId("agent-instance-remove-confirm-clwork")).toBeNull();
	});

	it("asks 'Remove Work?' and names the folder without its trailing /home, with a Remove button and no keychain line", async () => {
		await draw([work]);
		await click("agent-instance-remove-clwork");

		const dialog = must("agent-instance-remove-confirm-clwork");
		expect(dialog.querySelector("h2")?.textContent).toBe("Remove Work?");
		expect(dialog.textContent).toBe(
			"Remove Work?Delete its sign-in and history (/instances/clwork)?CancelRemove",
		);
		expect(dialog.textContent).not.toContain("keychain");
		expect(must("agent-instance-remove-confirm-clwork-ok").textContent).toBe(
			"Remove",
		);
		expect(
			must("agent-instance-remove-confirm-clwork-cancel").textContent,
		).toBe("Cancel");
	});

	it("strips a Windows \\home suffix from the folder it names", async () => {
		await draw([{ ...work, home: "C:\\pl\\instances\\clwork\\home" }]);
		await click("agent-instance-remove-clwork");

		expect(must("agent-instance-remove-confirm-clwork").textContent).toContain(
			"Delete its sign-in and history (C:\\pl\\instances\\clwork)?",
		);
	});

	it("adds the keychain sentence, naming the entry, when the instance carries one", async () => {
		await draw([{ ...work, keychain: "Claude Code-credentials" }]);
		await click("agent-instance-remove-clwork");

		expect(must("agent-instance-remove-confirm-clwork").textContent).toContain(
			`(/instances/clwork)?${KEYCHAIN_SENTENCE}`,
		);
	});

	it("sends the instance id on Remove and closes the dialog", async () => {
		await draw([work]);
		await click("agent-instance-remove-clwork");
		await click("agent-instance-remove-confirm-clwork-ok");

		expect(removeSpy.mock.calls).toEqual([[{ id: "clwork" }]]);
		expect(byId("agent-instance-remove-confirm-clwork")).toBeNull();
	});

	it("sends nothing on Cancel and closes the dialog", async () => {
		await draw([work]);
		await click("agent-instance-remove-clwork");
		await click("agent-instance-remove-confirm-clwork-cancel");

		expect(removeSpy.mock.calls).toEqual([]);
		expect(byId("agent-instance-remove-confirm-clwork")).toBeNull();
	});

	it("shows the server's refusal inside the open dialog and removes nothing", async () => {
		const refusal =
			"Work is in use by schedule “Nightly”. Stop or change it, then remove the login again.";
		removeSpy.mockRejectedValue(new Error(refusal));
		await draw([work]);
		await click("agent-instance-remove-clwork");
		await click("agent-instance-remove-confirm-clwork-ok");

		const dialog = must("agent-instance-remove-confirm-clwork");
		expect(dialog.textContent).toContain(refusal);
		expect(removeSpy.mock.calls).toEqual([[{ id: "clwork" }]]);
	});
});
