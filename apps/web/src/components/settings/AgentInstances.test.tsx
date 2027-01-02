// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/wire";
import { QueryClient, useMutation } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentInstances } from "./AgentInstances";

const removeSpy = vi.fn(async (_input: { id: string }) => ({}));
const updateSpy = vi.fn(async (_input: Record<string, unknown>) => ({}));
const mutationClient = new QueryClient();
let mockInstances: AgentInstance[] = [];

vi.mock("@/lib/api/hooks", () => ({
	useCreateAgentInstance: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useHarnesses: () => ({ data: { instances: mockInstances } }),
	useCheckHarness: () =>
		useMutation({ mutationFn: async () => ({}) }, mutationClient),
	useHarnessSettings: () => ({ data: { canEditRuntime: true } }),
	useUpdateAgentInstance: () =>
		useMutation(
			{
				mutationFn: (input: Record<string, unknown>) => updateSpy(input),
			},
			mutationClient,
		),
	useRemoveAgentInstance: () =>
		useMutation(
			{ mutationFn: (input: { id: string }) => removeSpy(input) },
			mutationClient,
		),
}));

const agent = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude-agent-acp",
	cliBinary: "claude",
	configDir: { envKey: "CLAUDE_CONFIG_DIR", shownDefault: "~/.claude" },
} as HarnessStatus;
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
	updateSpy.mockReset();
	updateSpy.mockResolvedValue({});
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

const type = (id: string, text: string) =>
	act(async () => {
		const input = must(id) as HTMLInputElement;
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
const leave = (id: string) =>
	act(async () => {
		must(id).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
	});

describe("an instance's own setup", () => {
	it.each([
		{ field: "name", typed: "Client", saved: { label: "Client" } },
		{
			field: "binary",
			typed: "/bin/claude",
			saved: { command: "/bin/claude" },
		},
		{ field: "folder", typed: "/work", saved: { configDir: "/work" } },
		{
			field: "args",
			typed: '--add-dir "/a b"',
			saved: { launchArgs: ["--add-dir", "/a b"] },
		},
	])("saves $field for that instance only", async ({ field, typed, saved }) => {
		await draw([work, { ...work, id: "clhome", label: "Home" }]);
		const input = `agent-instance-${field}-clhome-input`;
		await type(input, typed);
		await leave(input);
		expect(updateSpy.mock.calls).toEqual([[{ id: "clhome", ...saved }]]);
	});

	it("shows what is set, and clears a field left empty", async () => {
		await draw([{ ...work, command: "/bin/claude", envNames: ["TOKEN"] }]);
		const input = "agent-instance-binary-clwork-input";
		expect((must(input) as HTMLInputElement).value).toBe("/bin/claude");
		expect(must("agent-instance-env-clwork-TOKEN").textContent).toContain(
			"Key set",
		);
		await type(input, "");
		await leave(input);
		expect(updateSpy.mock.calls).toEqual([[{ id: "clwork", command: null }]]);
	});

	it("keeps the name when it is emptied, and says why", async () => {
		await draw([work]);
		await type("agent-instance-name-clwork-input", "");
		await leave("agent-instance-name-clwork-input");
		expect(must("agent-instance-name-clwork-error").textContent).toContain(
			"needs a name",
		);
		expect(updateSpy.mock.calls).toEqual([]);
	});

	it("adds a variable to the instance", async () => {
		await draw([work]);
		await type("agent-instance-clwork-env-name", "TOKEN");
		await type("agent-instance-clwork-env-value", "secret");
		await click("agent-instance-clwork-env-add-button");
		expect(updateSpy.mock.calls).toEqual([
			[{ id: "clwork", env: { TOKEN: "secret" } }],
		]);
	});
});

describe("typing while a save is on its way", () => {
	const held = () => {
		let answer = () => {};
		updateSpy.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = () => resolve({});
				}),
		);
		return () => act(async () => answer());
	};

	it("keeps a name changed after the save began, and saves it next", async () => {
		const answer = held();
		await draw([work]);
		const input = "agent-instance-name-clwork-input";
		await type(input, "Client");
		await leave(input);
		await type(input, "Client A");
		await answer();
		expect((must(input) as HTMLInputElement).value).toBe("Client A");
		await leave(input);
		expect(updateSpy.mock.calls).toEqual([
			[{ id: "clwork", label: "Client" }],
			[{ id: "clwork", label: "Client A" }],
		]);
	});

	it("takes no new variable until the one being added is saved", async () => {
		const answer = held();
		await draw([work]);
		const fields = () =>
			["name", "value"].map((f) => {
				const el = must(`agent-instance-clwork-env-${f}`) as HTMLInputElement;
				return { value: el.value, readOnly: el.readOnly };
			});
		await type("agent-instance-clwork-env-name", "TOKEN");
		await type("agent-instance-clwork-env-value", "secret");
		await click("agent-instance-clwork-env-add-button");
		expect(fields()).toEqual([
			{ value: "TOKEN", readOnly: true },
			{ value: "secret", readOnly: true },
		]);
		await answer();
		expect(fields()).toEqual([
			{ value: "", readOnly: false },
			{ value: "", readOnly: false },
		]);
	});
});

describe("removing an added agent login", () => {
	it("says a folder the person picked stays", async () => {
		await draw([{ ...work, home: "/mine", configDir: "/mine" }]);
		await click("agent-instance-remove-clwork");
		const dialog = must("agent-instance-remove-confirm-clwork");
		expect(dialog.textContent).toContain("Its folder stays: /mine");
		expect(dialog.textContent).not.toContain("Delete");
	});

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
