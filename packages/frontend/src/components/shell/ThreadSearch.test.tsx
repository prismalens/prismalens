// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppCommand } from "@/lib/app-commands";
import { feedInput, projectOptions } from "./ThreadFilters";

const h = vi.hoisted(() => ({
	phone: false,
	repoArgs: [] as Array<Record<string, unknown>>,
	threads: [
		{ id: "t1", title: "Why the pool", kind: "chat" },
		{ id: "t2", title: "Checkout down", kind: "investigation" },
	] as Array<{ id: string; title: string; kind: string }>,
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: () => null,
}));
vi.mock("@/hooks/use-layout-prefs", () => ({
	useLayoutPrefs: () => ({ bottomPanel: false, setBottomPanel: vi.fn() }),
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: undefined }),
}));
// The palette's server searches; the query hook above answers none of them.
vi.mock("@/lib/api/orpc-client", () => {
	const route = { queryOptions: () => ({}) };
	return {
		orpc: {
			incidents: { list: route },
			alerts: { list: route },
			schedules: { list: route },
			threads: { searchMessages: route },
		},
	};
});
vi.mock("@/components/shell/ThreadTree", () => ({
	StatusMark: () => <svg data-testid="status-mark" />,
	wordTone: () => "text-text-2",
}));
vi.mock("@/lib/providers/theme-provider", () => ({
	useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "phone",
	useMediaQuery: () => h.phone,
}));
vi.mock("@/lib/api/hooks", () => ({
	useRepositories: (args: Record<string, unknown>) => {
		h.repoArgs.push(args);
		return { data: { data: [{ id: "r1", fullName: "shop" }], total: 1 } };
	},
	useServices: () => ({ data: { data: [] } }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadFeed: () => ({
		data: {
			pages: [
				{
					units: [
						{
							threads: h.threads,
						},
					],
				},
			],
		},
		hasNextPage: false,
	}),
	useSettleThread: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/thread-rows", () => ({
	rowContext: () => null,
	rowLine: () => null,
	threadLink: () => ({ to: "/" }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// cmdk measures and scrolls; happy-dom lacks these.
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

/** The app commands a signed-in page mounts, plus one that is not a rest action. */
function Commands() {
	// biome-ignore lint/correctness/useHookAtTopLevel: a fixed list, the same each render.
	for (const id of [
		"newThread",
		"addProject",
		"newSchedule",
		"terminal",
		"help",
		"foldSidebar",
	] as const)
		useAppCommand(id, () => {});
	return null;
}

let container: HTMLDivElement;
let root: Root;
const THREADS = [...h.threads];
beforeEach(() => {
	h.threads = [...THREADS];
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("the search palette (#1101 category 19)", () => {
	it("at rest lists the recent threads and the five rest actions, each with a mark, and nothing else (audit §5)", async () => {
		const many = Array.from({ length: 7 }, (_, i) => ({
			id: `r${i}`,
			title: `Recent ${i}`,
			kind: "chat",
		}));
		h.threads = many;
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(
				<>
					<Commands />
					<ThreadSearch open onOpenChange={() => {}} />
				</>,
			),
		);
		// The palette loads on first open (#1101 category 12).
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const items = Array.from(document.querySelectorAll("[cmdk-item]"));
		for (const item of items)
			expect(item.firstElementChild?.tagName.toLowerCase()).toBe("svg");
		expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
			...Array(5).fill("thread-search-result"),
			"thread-search-action-newThread",
			"thread-search-action-addProject",
			"thread-search-action-newSchedule",
			"thread-search-action-terminal",
			"thread-search-action-help",
		]);
		const headings = Array.from(
			document.querySelectorAll("[cmdk-group-heading]"),
		).map((g) => g.textContent);
		expect(headings).toEqual(["Recent threads", "Actions"]);
		expect(
			document.querySelector('[data-testid="thread-search-filters"]'),
		).toBeNull();
	});
});

describe("the palette's All list once typed (audit §5)", () => {
	it("shows the first five matching threads on All, and every match on Threads", async () => {
		h.threads = Array.from({ length: 7 }, (_, i) => ({
			id: `r${i}`,
			title: `Recent ${i}`,
			kind: "chat",
		}));
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		const set = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			set?.call(input, "recent");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const results = () =>
			document.querySelectorAll('[data-testid="thread-search-result"]').length;
		expect(results()).toBe(5);
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
			);
		});
		expect(results()).toBe(7);
	});
});

describe("the palette's type tabs and keys (#1101 category 19)", () => {
	it("lists every type, moves the selected tab on Tab, and names the keys in its footer", async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		// The palette loads on first open (#1101 category 12).
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map(
			(t) => t.textContent,
		);
		// d0739b420 added the Pull requests type after Threads.
		expect(tabs).toEqual([
			"All",
			"Threads",
			"Pull requests",
			"Messages",
			"Incidents",
			"Alerts",
			"Projects",
			"Schedules",
			"Actions",
		]);
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
			);
		});
		expect(
			document.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
		).toBe("Threads");
		expect(
			document.querySelector('[data-testid="palette-keys"]')?.textContent,
		).toBe("↑↓ MoveEnter OpenAltEnter ActionsTab TypeEsc Close");
	});
});

describe("the palette project search (#1020)", () => {
	it("sends the typed text to the server, so a project past the first page is found", async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		// The palette loads on first open (#1101 category 12).
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		const set = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		h.repoArgs.length = 0;
		await act(async () => {
			set?.call(input, " sho ");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(h.repoArgs.at(-1)).toMatchObject({ search: "sho", enabled: true });
	});
});

describe("projectOptions (#1020)", () => {
	it("keeps a picked project the loaded page does not hold", () => {
		const repos = [{ id: "r1", fullName: "shop" }];
		expect(projectOptions(repos, undefined)).toEqual([["r1", "shop"]]);
		expect(projectOptions(repos, "r1")).toEqual([["r1", "shop"]]);
		expect(projectOptions(repos, "r9")).toEqual([
			["r9", "Selected project"],
			["r1", "shop"],
		]);
	});
});

describe("feedInput (#1020)", () => {
	it("turns the filter popover's picks into the list's query", () => {
		expect(feedInput({})).toEqual({});
		const at = Date.parse("2026-11-03T12:00:00Z");
		expect(
			feedInput({
				kind: "investigation",
				section: "settled",
				repositoryId: "r1",
				since: "1d",
				sinceAt: at,
			}),
		).toEqual({
			kind: "investigation",
			section: "settled",
			repositoryId: "r1",
			since: new Date(at - 86_400_000),
		});
	});
});

describe("the palette's preview (#1101 category 19)", () => {
	const open = async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
	};

	it("shows the hovered thread beside the list when a thread is among the results", async () => {
		await open();
		expect(
			document.querySelector('[data-testid="palette-preview-thread"] p')
				?.textContent,
		).toBe("Why the pool");
	});

	it("gives the list the whole width when no result is a thread", async () => {
		h.threads = [];
		await open();
		expect(
			document.querySelector('[data-testid="palette-preview"]'),
		).toBeNull();
	});
});
