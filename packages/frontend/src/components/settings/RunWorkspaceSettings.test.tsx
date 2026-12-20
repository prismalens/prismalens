// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ServiceKeptWorkspace,
	RunWorkspaceSettings as Settings,
	ThreadSettings,
	WorkspaceRemoval,
} from "@prismalens/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunWorkspaceSettings } from "./RunWorkspaceSettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const defaultSettings: Settings = {
	method: "worktree",
	location: null,
	retention: { kind: "remove-unless-changed" },
	setup: { posix: "pnpm install", windows: "pnpm install" },
	teardown: {},
	copyIn: [".env"],
	submodules: "skip",
	branch: "detached",
	branchPrefix: "",
};

const state = {
	canEdit: true,
	defaultLocation: "/default/worktrees",
	settings: { ...defaultSettings },
	removals: [] as WorkspaceRemoval[],
	kept: [] as ServiceKeptWorkspace[],
	updateMutate: vi.fn(),
	threadSettings: undefined as ThreadSettings | undefined,
	updateThreadSettings: vi.fn(),
	threadSettingsError: false,
	threadSettingsPending: false,
	refetchThreadSettings: vi.fn(),
	copies: undefined as
		| { location: string | null; defaultLocation: string; previous: string[] }
		| undefined,
};

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) =>
		createElement("a", { href: "/" }, children),
}));

vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({
		setQueryData: vi.fn(),
		invalidateQueries: vi.fn(),
	}),
	useQuery: (options: { queryKey?: () => unknown[] }) => {
		const key = options.queryKey ? options.queryKey() : [];
		if (Array.isArray(key) && key.includes("removals")) {
			return { data: { removals: state.removals } };
		}
		if (Array.isArray(key) && key.includes("kept")) {
			return { data: { workspaces: state.kept, canEdit: state.canEdit } };
		}
		if (Array.isArray(key) && key.includes("disk")) {
			return {
				data: { workspaces: [], freeBytes: null, canEdit: state.canEdit },
			};
		}
		return {
			data: {
				settings: state.settings,
				defaultLocation: state.defaultLocation,
				canEdit: state.canEdit,
				copies: state.copies,
			},
		};
	},
	useMutation: () => ({
		mutate: state.updateMutate,
		isPending: false,
		error: null,
	}),
}));

vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadSettings: () => ({
		data: state.threadSettings,
		isError: state.threadSettingsError,
		isPending: state.threadSettingsPending,
		refetch: state.refetchThreadSettings,
	}),
	useUpdateThreadSettings: () => ({
		mutate: state.updateThreadSettings,
		isPending: false,
		error: null,
	}),
}));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		runWorkspaces: {
			get: {
				queryOptions: () => ({ queryKey: () => ["runWorkspaces", "get"] }),
				queryKey: () => ["runWorkspaces", "get"],
			},
			update: {
				mutationOptions: () => ({}),
			},
			updateCopies: {
				mutationOptions: () => ({}),
			},
			removals: {
				queryOptions: () => ({ queryKey: () => ["runWorkspaces", "removals"] }),
			},
			kept: {
				queryOptions: () => ({ queryKey: () => ["runWorkspaces", "kept"] }),
			},
			disk: {
				queryOptions: () => ({ queryKey: () => ["runWorkspaces", "disk"] }),
				key: () => ["runWorkspaces", "disk"],
			},
			open: { mutationOptions: () => ({}) },
			remove: { mutationOptions: () => ({}) },
			key: () => ["runWorkspaces"],
		},
	},
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	state.canEdit = true;
	state.defaultLocation = "/default/worktrees";
	state.settings = { ...defaultSettings };
	state.removals = [];
	state.kept = [];
	state.updateMutate = vi.fn();
	state.threadSettings = undefined;
	state.updateThreadSettings = vi.fn();
	state.threadSettingsError = false;
	state.threadSettingsPending = false;
	state.refetchThreadSettings = vi.fn();
	state.copies = undefined;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

// Radix Select opens on a pointer event and reads pointer capture.
const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

describe("Settings → Runs → New threads work in", () => {
	const trigger = () =>
		container.querySelector('[data-testid="runs-work-in"]') as HTMLElement;

	it("starts on a new worktree before Settings load, and shows what Settings hold after", async () => {
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(trigger().textContent).toBe("New worktree");
		state.threadSettings = {
			settleAfterDays: 5,
			newThreadsWorkIn: "checkout",
		};
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(trigger().textContent).toBe("My checkout");
		expect(
			container.querySelector('[data-testid="runs-work-in-row"]')?.textContent,
		).toContain("New threads work in");
	});

	const group = () =>
		container.querySelector<HTMLElement>('[data-testid="runs-new-threads"]');

	it("shows Loading in place of the select while the setting is pending, so no value is guessed", async () => {
		state.threadSettingsPending = true;
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(
			group()?.querySelector('[data-testid="state-loading"]'),
		).not.toBeNull();
		expect(trigger()).toBeNull();
		expect(group()?.textContent).not.toContain("New worktree");
		expect(group()?.textContent).not.toContain("My checkout");
	});

	it("shows the select, and no Loading, once the read settles", async () => {
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(group()?.querySelector('[data-testid="state-loading"]')).toBeNull();
		expect(trigger().textContent).toBe("New worktree");
	});

	const problem = () =>
		container.querySelector<HTMLElement>(
			'[data-testid="runs-new-threads"] [data-testid="state-problem"]',
		);

	it("says it couldn't read the setting when the read failed with nothing cached, and Retry reads it again", async () => {
		state.threadSettingsError = true;
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(problem()?.textContent).toBe("Couldn't read this setting.Retry");
		await act(async () => problem()?.querySelector("button")?.click());
		expect(state.refetchThreadSettings).toHaveBeenCalledTimes(1);
	});

	it("says nothing while the read is fine, or when a failed refresh left cached settings", async () => {
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(problem()).toBeNull();
		state.threadSettingsError = true;
		state.threadSettings = { settleAfterDays: 5, newThreadsWorkIn: "checkout" };
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		expect(problem()).toBeNull();
		expect(trigger().textContent).toBe("My checkout");
	});

	it("saves newThreadsWorkIn, with the settle days Settings already hold", async () => {
		state.threadSettings = { settleAfterDays: 5 };
		await act(async () => root.render(createElement(RunWorkspaceSettings)));
		await act(async () => {
			trigger().dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
		});
		const options = Array.from(
			document.body.querySelectorAll('[role="option"]'),
			(o) => o.textContent,
		);
		expect(options).toEqual(["New worktree", "My checkout"]);
		const checkout = Array.from(
			document.body.querySelectorAll('[role="option"]'),
		).find((o) => o.textContent === "My checkout") as HTMLElement;
		await act(async () => {
			checkout.dispatchEvent(
				new PointerEvent("pointerup", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
			checkout.click();
		});
		expect(state.updateThreadSettings).toHaveBeenCalledTimes(1);
		expect(state.updateThreadSettings).toHaveBeenCalledWith({
			settleAfterDays: 5,
			newThreadsWorkIn: "checkout",
		});
	});
});

describe("RunWorkspaceSettings", () => {
	it("renders every field label", async () => {
		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		const expectedLabels = [
			"Method",
			"Location",
			"After a run",
			"Setup command",
			"Teardown command",
			"Files to copy in",
			"Submodules",
			"Branch",
		];

		for (const label of expectedLabels) {
			expect(container.textContent).toContain(label);
		}
		expect(container.textContent).not.toContain("Kept per service");
	});

	describe("the over-10 kept workspaces warning (#925)", () => {
		const keptOf = (serviceId: string, serviceName: string, n: number) =>
			Array.from(
				{ length: n },
				(_, i): ServiceKeptWorkspace => ({
					dir: `/ws/pl-${serviceId}-${i}`,
					runId: `${serviceId}-${i}`,
					serviceId,
					serviceName,
					method: "worktree",
					keptAt: new Date(2026, 9, 28).toISOString(),
					reason: "keep-until-resolved",
				}),
			);

		it("warns about a service holding 11, and lists each with Remove", async () => {
			state.kept = [
				...keptOf("s1", "checkout", 11),
				...keptOf("s2", "billing", 3),
			];
			await act(async () => root.render(createElement(RunWorkspaceSettings)));

			const warnings = container.querySelectorAll(
				'[data-testid="kept-over-limit"]',
			);
			expect(warnings).toHaveLength(1);
			const warning = warnings[0] as HTMLElement;
			expect(warning.textContent).toContain(
				"checkout holds more than 10 kept workspaces",
			);
			expect(warning.textContent).not.toContain("billing");
			const removes = Array.from(warning.querySelectorAll("button")).filter(
				(b) => b.textContent === "Remove",
			);
			expect(removes).toHaveLength(11);
			expect(warning.textContent).toContain("/ws/pl-s1-10");
		});

		it("says nothing for a service holding exactly 10", async () => {
			state.kept = keptOf("s1", "checkout", 10);
			await act(async () => root.render(createElement(RunWorkspaceSettings)));

			expect(
				container.querySelector('[data-testid="kept-over-limit"]'),
			).toBeNull();
		});
	});

	it("Save is disabled until a field changes and sends the whole settings", async () => {
		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		const saveButton = container.querySelector(
			'[data-testid="run-workspace-save"]',
		) as HTMLButtonElement;
		expect(saveButton).not.toBeNull();
		expect(saveButton.disabled).toBe(true);

		const locationInput = container.querySelector(
			'input[aria-label="Location"]',
		) as HTMLInputElement;
		expect(locationInput).not.toBeNull();

		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(locationInput, "/custom/path");
			locationInput.dispatchEvent(new Event("input", { bubbles: true }));
			locationInput.dispatchEvent(new Event("change", { bubbles: true }));
		});

		expect(saveButton.disabled).toBe(false);

		await act(async () => {
			saveButton.click();
		});

		expect(state.updateMutate).toHaveBeenCalledTimes(1);
		expect(state.updateMutate).toHaveBeenCalledWith({
			...state.settings,
			location: "/custom/path",
		});
	});

	it("with canEdit=false inputs are disabled and Save is absent", async () => {
		state.canEdit = false;
		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		const saveButton = container.querySelector(
			'[data-testid="run-workspace-save"]',
		);
		expect(saveButton).toBeNull();

		const inputs = Array.from(
			container.querySelectorAll("input, textarea, button[role='combobox']"),
		);
		expect(inputs.length).toBeGreaterThan(0);
		for (const el of inputs) {
			expect((el as HTMLInputElement).disabled).toBe(true);
		}
	});

	it('a removal row reads "Removed: you removed it." for reason removed-by-user', async () => {
		state.removals = [
			{
				runId: "run-1",
				dir: "/worktrees/pl-run-1",
				serviceId: "svc-1",
				removed: true,
				reason: "removed-by-user",
				at: "2026-10-27T10:00:00.000Z",
				teardown: null,
			},
		];

		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		expect(container.textContent).toContain("/worktrees/pl-run-1");
		expect(container.textContent).toContain("Removed: you removed it.");
	});
});

describe("RunWorkspaceSettings, Git URLs (#925)", () => {
	it("shows where URLs are cloned once and saves a new folder", async () => {
		state.copies = {
			location: null,
			defaultLocation: "/data/repos",
			previous: [],
		};
		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		const input = container.querySelector(
			'input[aria-label="Cloned copies"]',
		) as HTMLInputElement;
		expect(input.placeholder).toBe("/data/repos");
		const save = container.querySelector(
			'[data-testid="run-workspace-copies-save"]',
		) as HTMLButtonElement;
		expect(save.disabled).toBe(true);

		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, "/fast/disk");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => save.click());
		expect(state.updateMutate).toHaveBeenCalledWith({ location: "/fast/disk" });
	});

	it("names the old folders still in use, and a paired device cannot save", async () => {
		state.canEdit = false;
		state.copies = {
			location: "/fast/disk",
			defaultLocation: "/data/repos",
			previous: ["/data/repos"],
		};
		await act(async () => root.render(createElement(RunWorkspaceSettings)));

		expect(container.textContent).toContain("Copies still in /data/repos");
		expect(
			container.querySelector('[data-testid="run-workspace-copies-save"]'),
		).toBeNull();
	});
});
