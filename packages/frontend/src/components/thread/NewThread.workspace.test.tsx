// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase, WorkIn } from "@prismalens/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

const h = vi.hoisted(() => ({
	send: null as ((s: SendEnvelope) => Promise<unknown>) | null,
	settings: undefined as
		| { newThreadsWorkIn?: "worktree" | "checkout" }
		| undefined,
	startThread: vi.fn(),
}));

// The box itself is not under test: it draws what NewThread hands it and sends on request.
vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		top?: ReactNode;
		branch?: string | null;
	}) => {
		h.send = props.onSend;
		return (
			<div data-testid="composer">
				{props.top}
				{props.branch && (
					<span data-testid="composer-branch">{props.branch}</span>
				)}
			</div>
		);
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: [],
		effective: undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: vi.fn() }),
	useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
	useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: h.startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: h.settings }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const base = (over: Partial<RunBase> = {}): RunBase => ({
	workspace: "worktree",
	branch: "main",
	head: "abc123",
	worktrees: [
		{ path: "C:/work/shop-fix", branch: "fix/cart" },
		{ path: "C:/work/shop-spike", branch: null },
	],
	...over,
});
const message = {
	text: "go",
	attachments: [],
	quotes: [],
	references: [],
} as unknown as SendEnvelope;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	window.matchMedia = vi.fn().mockImplementation((query: string) => ({
		matches: false,
		media: query,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	})) as unknown as typeof window.matchMedia;
	h.send = null;
	h.settings = undefined;
	h.startThread.mockReset();
	h.startThread.mockResolvedValue({ investigationId: "t1" });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const project = (id: string, runBase?: RunBase) => (
	<NewThread
		subject={{ kind: "project", repositoryId: id }}
		branch="main"
		runBase={runBase}
	/>
);
const chip = () =>
	container.querySelector('[data-testid="composer-workspace"]') as HTMLElement;
const pick = async (testId: string, nth = 0) => {
	await act(async () => chip().click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const row = document.querySelectorAll(`[data-testid="${testId}"]`)[
		nth
	] as HTMLElement;
	await act(async () => row.click());
};
const sent = () => h.startThread.mock.calls[0]?.[0] as Record<string, unknown>;

describe("the composer's workspace chip", () => {
	it("shows on a project whose run base lists worktrees, and then hides the branch line", async () => {
		await act(async () => root.render(project("r1", base())));
		expect(chip()?.getAttribute("aria-label")).toBe("Workspace: New worktree");
		expect(
			container.querySelector('[data-testid="composer-branch"]'),
		).toBeNull();
	});

	it("shows an empty worktree list too: the chip is for any local git project", async () => {
		await act(async () => root.render(project("r1", base({ worktrees: [] }))));
		expect(chip()).not.toBeNull();
		expect(
			container.querySelector('[data-testid="composer-branch"]'),
		).toBeNull();
	});

	it("is absent on a URL project, which keeps the branch line", async () => {
		await act(async () =>
			root.render(project("r1", base({ worktrees: undefined }))),
		);
		expect(chip()).toBeNull();
		expect(
			container.querySelector('[data-testid="composer-branch"]')?.textContent,
		).toBe("main");
	});

	it("is absent with no run base yet, and on a service or no subject", async () => {
		await act(async () => root.render(project("r1")));
		expect(chip()).toBeNull();
		await act(async () =>
			root.render(
				<NewThread
					subject={{ kind: "service", serviceId: "s1" }}
					branch="main"
					runBase={base()}
				/>,
			),
		);
		expect(chip()).toBeNull();
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch="main" runBase={base()} />,
			),
		);
		expect(chip()).toBeNull();
	});

	it("lists New worktree, My checkout and each existing worktree by its last folder", async () => {
		await act(async () => root.render(project("r1", base())));
		await act(async () => chip().click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const rows = (id: string) =>
			Array.from(
				document.querySelectorAll(`[data-testid="${id}"]`),
				(e) => e.textContent,
			);
		expect(rows("workspace-new")).toEqual(["New worktree"]);
		expect(rows("workspace-checkout")).toEqual(["My checkout"]);
		expect(rows("workspace-existing")).toEqual(["shop-fix", "shop-spike"]);
		expect(
			Array.from(
				document.querySelectorAll("[cmdk-group-heading]"),
				(e) => e.textContent,
			),
		).toEqual(["Existing worktrees"]);
	});
});

describe("what a send carries from the workspace chip", () => {
	it("sends neither workIn nor worktree while the chip is untouched", async () => {
		await act(async () => root.render(project("r1", base())));
		await h.send?.(message);
		expect(h.startThread).toHaveBeenCalledTimes(1);
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends workIn checkout after My checkout is picked", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-checkout");
		await h.send?.(message);
		expect(sent()).toMatchObject({ workIn: "checkout" });
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends workIn worktree after New worktree is picked, even on a project that remembers its checkout", async () => {
		await act(async () =>
			root.render(project("r1", base({ workIn: "checkout" }))),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: My checkout");
		await pick("workspace-new");
		await h.send?.(message);
		expect(sent()).toMatchObject({ workIn: "worktree" });
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends the worktree's path, and no workIn, after an existing worktree is picked", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 1);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: shop-spike");
		await h.send?.(message);
		expect(sent()).toMatchObject({ worktree: "C:/work/shop-spike" });
		expect(sent()).not.toHaveProperty("workIn");
	});

	it("forgets the pick when the project changes, and sends nothing for the new one", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: shop-fix");
		await act(async () => root.render(project("r2", base())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await h.send?.(message);
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it.each<[string, WorkIn | undefined, WorkIn | undefined, string]>([
		[
			"the project's remembered choice over Settings",
			"checkout",
			"worktree",
			"My checkout",
		],
		[
			"Settings when the project remembers none",
			undefined,
			"checkout",
			"My checkout",
		],
		["a new worktree when neither says", undefined, undefined, "New worktree"],
	])("starts the chip on %s", async (_, remembered, fromSettings, name) => {
		h.settings = fromSettings ? { newThreadsWorkIn: fromSettings } : undefined;
		await act(async () =>
			root.render(
				project("r1", base(remembered ? { workIn: remembered } : {})),
			),
		);
		expect(chip().getAttribute("aria-label")).toBe(`Workspace: ${name}`);
	});
});
