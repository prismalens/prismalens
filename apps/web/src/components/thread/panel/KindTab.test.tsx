// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalStore } from "@/lib/terminal/store";
import { KindTab } from "./KindTab";

type ProjectContext = Extract<ThreadContext, { kind: "project" }>;

const { removeSpy } = vi.hoisted(() => ({ removeSpy: vi.fn() }));

vi.mock("@/lib/api/hooks/use-project-scripts", () => ({
	useEditProjectScript: vi.fn(() => ({
		mutateAsync: removeSpy,
	})),
}));

vi.mock("./ScriptDialog", () => ({
	ScriptDialog: ({
		projectId,
		script,
		onClose,
	}: {
		projectId: string;
		script?: { id: string; name: string; command: string };
		onClose: () => void;
	}) => (
		<div
			data-testid="mock-script-dialog"
			data-project-id={projectId}
			data-script-id={script?.id}
			data-script-name={script?.name}
			data-script-command={script?.command}
		>
			<button type="button" data-testid="mock-dialog-close" onClick={onClose}>
				Close
			</button>
		</div>
	),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => children,
}));

// Severity and run outcomes are kit marks with a hint since 0f01b2f73.
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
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
	removeSpy.mockReset();
	await act(async () => root.unmount());
	container.remove();
});

const baseContext = {
	threadId: "th-1",
	title: "Thread",
	machine: { hostName: "host-1", os: "linux" as const, isHost: true },
	agent: { harness: "agent", model: "model-1", effort: null },
	workspace: null,
	lineage: [],
	plan: null,
	pullRequests: [],
};

describe("KindTab (#1024)", () => {
	it("renders kind-tab-project with a script command", async () => {
		const context: ProjectContext = {
			...baseContext,
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [{ runner: "pnpm", name: "build", command: "pnpm build" }],
		};

		await act(async () => {
			root.render(<KindTab context={context} />);
		});

		const el = container.querySelector('[data-testid="kind-tab-project"]');
		expect(el).not.toBeNull();
		expect(el?.querySelector("p")?.textContent).toBe("Project settings");
		expect(container.textContent).toContain("pnpm build");
	});

	it("runs a declared script at one press; a second shows the same terminal", async () => {
		const leave = terminalStore.registerHost();
		const context: ProjectContext = {
			...baseContext,
			kind: "project",
			project: { id: "proj-1", name: "Webapp" },
			scripts: [{ runner: "pnpm", name: "build", command: "pnpm build" }],
		};
		await act(async () => root.render(<KindTab context={context} />));
		const play = () =>
			container.querySelector<HTMLElement>('[data-testid="script-play"]');
		expect(play()?.getAttribute("aria-label")).toBe(
			"Run build in a new terminal",
		);
		await act(async () => play()?.click());
		expect(play()?.getAttribute("aria-label")).toBe(
			"build runs. Open its terminal",
		);
		await act(async () => play()?.click());
		const { tabs } = terminalStore.get();
		expect(tabs.map((t) => [t.title, t.script])).toEqual([
			["build", "th-1:pnpm:build"],
		]);
		await act(async () => {
			terminalStore.closeTab(tabs[0].id);
			leave();
		});
	});

	it("renders stored scripts with edit and remove buttons for machine owner", async () => {
		const context: ProjectContext = {
			...baseContext,
			machine: { ...baseContext.machine, isOwner: true },
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [
				{
					id: "s-1",
					runner: "custom",
					name: "unit tests",
					command: "pnpm test:unit",
				},
				{ runner: "pnpm", name: "build", command: "pnpm build" },
			],
		};

		await act(async () => {
			root.render(<KindTab context={context} />);
		});

		const rows = container.querySelectorAll('[data-testid="script-row"]');
		expect(rows.length).toBe(2);

		const storedRow = rows[0];
		const detectedRow = rows[1];

		expect(storedRow?.getAttribute("data-runner")).toBe("custom");
		expect(
			storedRow?.querySelector('[data-testid="script-edit"]'),
		).not.toBeNull();
		expect(
			storedRow?.querySelector('[data-testid="script-remove-open"]'),
		).not.toBeNull();

		expect(detectedRow?.getAttribute("data-runner")).toBe("pnpm");
		expect(
			detectedRow?.querySelector('[data-testid="script-edit"]'),
		).toBeNull();
		expect(
			detectedRow?.querySelector('[data-testid="script-remove-open"]'),
		).toBeNull();
	});

	it("offers no play for a saved script with no command for this computer", async () => {
		const leave = terminalStore.registerHost();
		const stored = {
			runner: "custom" as const,
			name: "seed",
			command: "make seed",
		};
		const context: ProjectContext = {
			...baseContext,
			kind: "project",
			project: { id: "proj-1", name: "Webapp" },
			scripts: [
				{ ...stored, id: "s-1" },
				{ ...stored, id: "s-2", name: "build", line: "make.exe build" },
				{ runner: "pnpm", name: "lint", command: "pnpm lint" },
			],
		};
		await act(async () => root.render(<KindTab context={context} />));
		expect(
			[...container.querySelectorAll('[data-testid="script-row"]')].map((row) =>
				row
					.querySelector('[data-testid="script-play"]')
					?.getAttribute("aria-label"),
			),
		).toEqual([
			undefined,
			"Run build in a new terminal",
			"Run lint in a new terminal",
		]);
		await act(async () => leave());
	});

	it("renders empty state 'No scripts yet' when scripts list is empty", async () => {
		const context: ProjectContext = {
			...baseContext,
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [],
		};

		await act(async () => {
			root.render(<KindTab context={context} />);
		});

		expect(container.textContent).toContain("No scripts yet");
	});

	it("renders Add script button only for machine owner and opens ScriptDialog", async () => {
		const nonOwnerContext: ProjectContext = {
			...baseContext,
			machine: { ...baseContext.machine, isOwner: false },
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [],
		};

		await act(async () => {
			root.render(<KindTab context={nonOwnerContext} />);
		});

		expect(container.querySelector('[data-testid="script-add"]')).toBeNull();

		const ownerContext: ProjectContext = {
			...baseContext,
			machine: { ...baseContext.machine, isOwner: true },
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [],
		};

		await act(async () => {
			root.render(<KindTab context={ownerContext} />);
		});

		const addBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="script-add"]',
		);
		expect(addBtn).not.toBeNull();

		await act(async () => {
			addBtn?.click();
		});
		await act(() => new Promise((r) => setTimeout(r, 0)));

		const dialog = container.querySelector(
			'[data-testid="mock-script-dialog"]',
		);
		expect(dialog?.getAttribute("data-project-id")).toBe("proj-1");
		expect(dialog?.getAttribute("data-script-id")).toBeNull();

		const closeBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="mock-dialog-close"]',
		);
		await act(async () => {
			closeBtn?.click();
		});
		expect(
			container.querySelector('[data-testid="mock-script-dialog"]'),
		).toBeNull();
	});

	it("opens ScriptDialog with script when edit button is clicked", async () => {
		const context: ProjectContext = {
			...baseContext,
			machine: { ...baseContext.machine, isOwner: true },
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [
				{
					id: "s-1",
					runner: "custom",
					name: "unit tests",
					command: "pnpm test:unit",
				},
			],
		};

		await act(async () => {
			root.render(<KindTab context={context} />);
		});

		const editBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="script-edit"]',
		);
		await act(async () => {
			editBtn?.click();
		});
		await act(() => new Promise((r) => setTimeout(r, 0)));

		const dialog = container.querySelector(
			'[data-testid="mock-script-dialog"]',
		);
		expect(dialog?.getAttribute("data-project-id")).toBe("proj-1");
		expect(dialog?.getAttribute("data-script-id")).toBe("s-1");
		expect(dialog?.getAttribute("data-script-name")).toBe("unit tests");
		expect(dialog?.getAttribute("data-script-command")).toBe("pnpm test:unit");
	});

	it("opens remove confirmation and calls remove mutation on confirm", async () => {
		const context: ProjectContext = {
			...baseContext,
			machine: { ...baseContext.machine, isOwner: true },
			kind: "project",
			project: {
				id: "proj-1",
				name: "Webapp",
			},
			scripts: [
				{
					id: "s-1",
					runner: "custom",
					name: "unit tests",
					command: "pnpm test:unit",
				},
			],
		};

		await act(async () => {
			root.render(<KindTab context={context} />);
		});

		const removeOpenBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="script-remove-open"]',
		);
		await act(async () => {
			removeOpenBtn?.click();
		});

		const confirm = document.querySelector('[data-testid="script-remove"]');
		expect(confirm?.textContent).toContain("Remove unit tests?");
		await act(async () => {
			document
				.querySelector<HTMLButtonElement>('[data-testid="script-remove-ok"]')
				?.click();
		});

		expect(removeSpy).toHaveBeenCalledWith({ op: "remove", scriptId: "s-1" });
	});
});
