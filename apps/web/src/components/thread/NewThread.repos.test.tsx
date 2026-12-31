// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectSettings, RunBase } from "@prismalens/wire";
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
	navigate: vi.fn(),
	/** The repository whose branches fail to load. */
	unread: null as string | null,
	refetch: vi.fn(),
}));

// The box itself is not under test: it draws what NewThread hands it and sends on request.
vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		top?: ReactNode;
		branch?: string | null;
		blockedReason?: string;
	}) => {
		h.send = props.onSend;
		return (
			<div data-testid="composer">
				{props.top}
				{props.blockedReason && (
					<span data-testid="blocked">{props.blockedReason}</span>
				)}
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
vi.mock("@/lib/api/hooks", () => ({}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: h.startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: h.settings }),
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useMemberBranches: (_id: string, memberId: string) =>
		memberId === h.unread
			? { data: undefined, isError: true, refetch: h.refetch }
			: {
					data: {
						current: "main",
						branches: ["main", "fix/cart"],
						changes: { staged: 1, unstaged: 2, untracked: 3 },
					},
					isError: false,
				},
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => h.navigate }));
vi.mock("./CarryLine", () => ({
	CarryLine: ({ threadId }: { threadId: string }) => (
		<span data-testid="carry-line">{threadId}</span>
	),
}));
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

async function sendMessage() {
	await act(async () => {
		if (!h.send) throw new Error("Composer did not mount");
		await h.send(message);
	});
}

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
	h.unread = null;
	h.refetch.mockReset();
	h.startThread.mockReset();
	h.navigate.mockReset();
	h.startThread.mockResolvedValue({ threadId: "t1" });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const repos = (
	names: string[],
	over: { missing?: number[]; lastRoots?: string[] } = {},
): ProjectSettings =>
	({
		id: uuid(100),
		revision: 7,
		grouped: true,
		lastRoots: over.lastRoots ?? null,
		members: names.map((n, i) => ({
			id: uuid(i + 1),
			path: `C:/north/${n}`,
			relative: n,
			added: false,
			ignored: false,
			missing: !!over.missing?.includes(i + 1),
			destination: n,
			override: {},
		})),
	}) as unknown as ProjectSettings;
const grouped = (settings: ProjectSettings, runBase: RunBase = base()) => (
	<NewThread
		subject={{ kind: "project", repositoryId: uuid(100) }}
		branch="main"
		runBase={runBase}
		repos={settings}
	/>
);
const reposChip = () =>
	container.querySelector<HTMLElement>('[data-testid="composer-repos"]');
const openRepos = async () => {
	await act(async () => reposChip()?.click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
};
const option = (name: string) =>
	[...document.querySelectorAll<HTMLLabelElement>("label")]
		.find((l) => l.textContent === name)
		?.querySelector<HTMLElement>('[role="checkbox"]') as HTMLElement;
const sent = () => h.startThread.mock.calls[0]?.[0] as Record<string, unknown>;
const blocked = () =>
	container.querySelector('[data-testid="blocked"]')?.textContent ?? null;

describe("the composer's repository chip", () => {
	it("is absent on a project of one repository", async () => {
		const one = { ...repos(["shop"]), grouped: false } as ProjectSettings;
		await act(async () => root.render(grouped(one)));
		expect(reposChip()).toBeNull();
	});

	it("names two picked repositories and sends them in project order with the settings revision", async () => {
		await act(async () =>
			root.render(grouped(repos(["storefront", "checkout-api", "mobile"]))),
		);
		expect(reposChip()?.textContent).toBe("3 repositories");
		await openRepos();
		await act(async () => option("mobile").click());
		expect(reposChip()?.textContent).toBe("storefront, checkout-api");
		await sendMessage();
		expect(sent().roots).toEqual([
			{ memberId: uuid(1) },
			{ memberId: uuid(2) },
		]);
		expect(sent().projectRevision).toBe(7);
	});

	it("starts from the last selection, and None then a pick sends only that one", async () => {
		await act(async () =>
			root.render(
				grouped(repos(["a", "b", "c"], { lastRoots: [uuid(3), uuid(1)] })),
			),
		);
		expect(reposChip()?.textContent).toBe("a, c");
		await openRepos();
		await act(async () =>
			document.querySelector<HTMLElement>('[data-testid="repo-none"]')?.click(),
		);
		expect(reposChip()?.textContent).toBe("No repositories");
		expect(blocked()).toBe("Pick at least one repository.");
		await act(async () => option("b").click());
		expect(blocked()).toBeNull();
		await sendMessage();
		expect(sent().roots).toEqual([{ memberId: uuid(2) }]);
	});

	it("lists a picked repository that is not on this computer apart, blocks Start, and Remove from here clears it", async () => {
		await act(async () =>
			root.render(
				grouped(
					repos(["web", "api"], {
						missing: [2],
						lastRoots: [uuid(1), uuid(2)],
					}),
				),
			),
		);
		expect(
			container.querySelector('[data-testid="repos-missing"]')?.textContent,
		).toBe("api is not on this computer.LocateRemove from here");
		expect(blocked()).toBe(
			"api is not on this computer. Locate it or remove it from here.",
		);
		const locate = [
			...container.querySelectorAll<HTMLButtonElement>(
				'[data-testid="repos-missing"] button',
			),
		].find((b) => b.textContent === "Locate");
		await act(async () => locate?.click());
		expect(h.navigate).toHaveBeenCalledWith({
			to: "/projects/$id",
			params: { id: uuid(100) },
		});
		await act(async () =>
			container
				.querySelector<HTMLElement>('[data-testid="repo-remove-missing"]')
				?.click(),
		);
		expect(blocked()).toBeNull();
		await sendMessage();
		expect(sent().roots).toEqual([{ memberId: uuid(1) }]);
	});

	it("offers a filter past eight repositories and starts with none picked", async () => {
		const names = Array.from({ length: 12 }, (_, i) => `repo-${i + 1}`);
		await act(async () => root.render(grouped(repos(names))));
		expect(reposChip()?.textContent).toBe("No repositories");
		await openRepos();
		const filter = document.querySelector<HTMLInputElement>(
			'[data-testid="repo-filter"]',
		) as HTMLInputElement;
		await act(async () => {
			const set = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			set?.call(filter, "repo-1");
			filter.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () =>
			document.querySelector<HTMLElement>('[data-testid="repo-all"]')?.click(),
		);
		expect(reposChip()?.textContent).toBe("4 repositories");
		await sendMessage();
		expect(sent().roots).toEqual(
			[1, 10, 11, 12].map((n) => ({ memberId: uuid(n) })),
		);
	});

	it("sends no repositories with an existing worktree, which opens only itself", async () => {
		await act(async () => root.render(grouped(repos(["web", "api"]))));
		await act(async () =>
			container
				.querySelector<HTMLElement>('[data-testid="composer-workspace"]')
				?.click(),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		await act(async () =>
			document
				.querySelector<HTMLElement>('[data-testid="workspace-existing"]')
				?.click(),
		);
		expect(reposChip()).toBeNull();
		await sendMessage();
		expect(sent().roots).toBeUndefined();
		expect(sent().worktree).toBe("C:/work/shop-fix");
	});
});

/** Opens a repository's branch menu, picks `branch`, and returns the names it offered. */
async function chooseBase(memberId: string, branch: string) {
	const mouse = { bubbles: true, button: 0, pointerType: "mouse" };
	await act(async () => {
		document
			.querySelector(`[data-testid="repo-base"][data-member="${memberId}"]`)
			?.dispatchEvent(new PointerEvent("pointerdown", mouse));
	});
	const options = [
		...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
	];
	const found = options.find((o) => o.textContent === branch);
	if (!found) throw new Error(`no branch ${branch}`);
	const names = options.map((o) => o.textContent);
	await act(async () => {
		found.dispatchEvent(new PointerEvent("pointerup", mouse));
		found.click();
	});
	return names;
}

describe("a picked repository's starting branch", () => {
	it("offers its branches, sends the one chosen as baseRef, and names it on the chip", async () => {
		await act(async () => root.render(grouped(repos(["web", "api"]))));
		await openRepos();
		expect(await chooseBase(uuid(2), "fix/cart")).toEqual([
			"Default branch",
			"main",
			"fix/cart",
		]);
		expect(reposChip()?.textContent).toBe("web, api from fix/cart");
		await sendMessage();
		expect(sent().roots).toEqual([
			{ memberId: uuid(1) },
			{ memberId: uuid(2), baseRef: "fix/cart" },
		]);
	});

	it("is not offered in My checkout, which uses the files as they are, and sends no baseRef there", async () => {
		await act(async () => root.render(grouped(repos(["web", "api"]))));
		await openRepos();
		await chooseBase(uuid(2), "fix/cart");
		await act(async () =>
			container
				.querySelector<HTMLElement>('[data-testid="composer-workspace"]')
				?.click(),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		await act(async () =>
			document
				.querySelector<HTMLElement>('[data-testid="workspace-checkout"]')
				?.click(),
		);
		expect(reposChip()?.textContent).toBe("web, api");
		// The menu gives focus back a tick after it closes; landing later, it would close the picker.
		await act(() =>
			vi.waitUntil(
				() =>
					document.activeElement?.getAttribute("data-testid") ===
					"composer-workspace",
			),
		);
		await openRepos();
		expect(document.querySelector('[data-testid="repo-base"]')).toBeNull();
		expect(
			[...document.querySelectorAll('[data-testid="repo-checkout"]')].map(
				(e) => e.textContent,
			),
		).toEqual([
			"main · 1 staged, 2 unstaged, 3 untracked",
			"main · 1 staged, 2 unstaged, 3 untracked",
		]);
		await sendMessage();
		expect(sent().roots).toEqual([
			{ memberId: uuid(1) },
			{ memberId: uuid(2) },
		]);
	});

	it("says one repository's branches did not load, in a new worktree and in My checkout, with its own Retry", async () => {
		h.unread = uuid(2);
		const said = () =>
			[
				...document.querySelectorAll<HTMLElement>(
					'[data-testid="repo-branches-retry"]',
				),
			].map((b) => [
				b.getAttribute("aria-label"),
				b.parentElement?.textContent,
			]);
		const failed = [["Retry api's branches", "Branches did not load.Retry"]];
		await act(async () => root.render(grouped(repos(["web", "api"]))));
		await openRepos();
		expect(said()).toEqual(failed);
		await act(async () =>
			document
				.querySelector<HTMLElement>('[data-testid="repo-branches-retry"]')
				?.click(),
		);
		expect(h.refetch).toHaveBeenCalledTimes(1);
		await act(async () => root.unmount());
		root = createRoot(container);
		h.settings = { newThreadsWorkIn: "checkout" };
		await act(async () => root.render(grouped(repos(["web", "api"]))));
		await openRepos();
		expect(said()).toEqual(failed);
	});
});
