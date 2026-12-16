// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAdmission } from "@/components/kit/admission";
import { runAction, setActiveSurface } from "@/components/kit/registry";
import type { IncidentCtx } from "../run/incident.actions";
import { feedInput, projectOptions } from "./ThreadFilters";

const h = vi.hoisted(() => ({
	phone: false,
	navigate: vi.fn(),
	repoArgs: [] as Array<Record<string, unknown>>,
	incidents: [] as Array<Record<string, unknown>>,
	alerts: [] as Array<Record<string, unknown>>,
	threads: [
		{ id: "t1", title: "Why the pool", kind: "chat" },
		{ id: "t2", title: "Checkout down", kind: "report" },
	] as Array<{ id: string; title: string; kind: string }>,
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	Link: () => null,
}));
vi.mock("@/hooks/use-layout-prefs", () => ({
	useLayoutPrefs: () => ({ bottomPanel: false, setBottomPanel: vi.fn() }),
}));
// The palette's server searches: only the `{ limit: 1 }` existence probes of
// incidents and alerts answer, from h.incidents and h.alerts.
vi.mock("@tanstack/react-query", () => ({
	useQuery: (opts: { queryKey?: [string, { limit?: number } | undefined] }) => {
		const [route, input] = opts.queryKey ?? [];
		const rows =
			route === "incidents.list"
				? h.incidents
				: route === "alerts.list"
					? h.alerts
					: undefined;
		return {
			data:
				rows && input?.limit === 1
					? { data: rows.slice(0, 1), total: rows.length }
					: undefined,
		};
	},
}));
vi.mock("@/lib/api/orpc-client", () => {
	const route = (name: string) => ({
		queryOptions: (opts?: { input?: unknown }) => ({
			queryKey: [name, opts?.input],
		}),
	});
	return {
		orpc: {
			incidents: { list: route("incidents.list") },
			alerts: { list: route("alerts.list") },
			schedules: { list: route("schedules.list") },
			threads: { searchMessages: route("threads.searchMessages") },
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
	useThreadAskState: () => ({
		statusFor: (_id: string, info: unknown) => info,
	}),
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

let container: HTMLDivElement;
let root: Root;
const THREADS = [...h.threads];
beforeEach(() => {
	h.threads = [...THREADS];
	h.incidents = [];
	h.alerts = [];
	h.navigate.mockClear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	setActiveSurface(null);
	await act(async () => root.unmount());
	container.remove();
});

describe("the search palette (#1101 category 19)", () => {
	it("gives every item a mark, with Recent threads and Actions at rest", async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		// The palette loads on first open (#1101 category 12).
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const items = Array.from(document.querySelectorAll("[cmdk-item]"));
		expect(items.length).toBeGreaterThan(5);
		for (const item of items)
			expect(item.firstElementChild?.tagName.toLowerCase()).toBe("svg");
		const headings = Array.from(
			document.querySelectorAll("[cmdk-group-heading]"),
		).map((g) => g.textContent);
		expect(headings).toEqual(["Recent threads", "Actions"]);
		const actionsGroup = Array.from(
			document.querySelectorAll("[cmdk-group]"),
		).find(
			(g) => g.querySelector("[cmdk-group-heading]")?.textContent === "Actions",
		);
		expect(actionsGroup?.querySelectorAll("[cmdk-item]").length).toBe(4);
		expect(
			document.querySelector('[data-testid="thread-search-filters"]'),
		).toBeNull();
		expect(
			document.querySelector(
				'[data-testid="thread-search-action-add-project"]',
			),
		).not.toBeNull();
		expect(
			document.querySelector('[data-testid="thread-search-action-theme"]')
				?.textContent,
		).toBe("Use the light theme");
	});

	it("lists every action on the Actions tab at rest and every matching action when typing on All", async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					shiftKey: true,
					bubbles: true,
				}),
			);
		});
		expect(
			document.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
		).toBe("Actions");
		expect(document.querySelectorAll("[cmdk-item]")).toHaveLength(10);
		expect(
			document.querySelector('[data-testid="thread-search-action-add-agent"]')
				?.textContent,
		).toBe("Add agent");

		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
			);
		});
		expect(
			document.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
		).toBe("All");
		const set = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			set?.call(input, "services");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const labels = Array.from(document.querySelectorAll("[cmdk-item]")).map(
			(i) => i.textContent,
		);
		expect(labels).toContain("Go to Services");
	});
});

describe("the palette's type tabs and keys (#1101 category 19)", () => {
	it("lists every type, moves the selected tab on Tab, and names the keys in its footer", async () => {
		h.incidents = [
			{
				id: "i1",
				number: 1,
				title: "Checkout down",
				severity: "high",
				status: "open",
			},
		];
		h.alerts = [{ id: "a1", title: "High error rate" }];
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
		).toBe("Enter OpenAltEnter ActionsTab TypeEsc Close");
		expect(
			document.querySelector('[data-testid="palette-keys"]')?.textContent,
		).not.toContain("Move");
	});

	it("omits AltEnter Actions from the footer when the highlighted row is not a thread", async () => {
		h.threads = [];
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(
			document.querySelector('[data-testid="palette-keys"]')?.textContent,
		).toBe("Enter OpenTab TypeEsc Close");
		expect(
			document.querySelector('[data-testid="palette-keys"]')?.textContent,
		).not.toContain("Move");
	});

	it("omits AltEnter Actions and ignores Alt+Enter when a focused surface action is highlighted while recent threads are listed", async () => {
		const onSelect = vi.fn();
		const onOpenChange = vi.fn();
		setActiveSurface({
			id: "sample.row",
			ctx: () => ({ command: "echo hi", facts: {}, log: onSelect }),
		});
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={onOpenChange} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(
			document.querySelector('[data-testid="palette-surface-action-copy"]'),
		).not.toBeNull();
		expect(
			document.querySelector('[data-testid="thread-search-result"]'),
		).not.toBeNull();
		expect(
			document.querySelector('[data-testid="palette-keys"]')?.textContent,
		).toBe("Enter OpenTab TypeEsc Close");

		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					altKey: true,
					bubbles: true,
				}),
			);
		});
		expect(
			document.querySelector('[data-testid^="palette-row-action-"]'),
		).toBeNull();
		expect(onSelect).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});

describe("the palette's type tabs on a fresh workspace (#1239)", () => {
	it("shows neither Incidents nor Alerts with no record of either, and Tab walks the rendered tabs only", async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const tabs = () =>
			Array.from(document.querySelectorAll('[role="tab"]')).map(
				(t) => t.textContent,
			);
		expect(tabs()).toEqual([
			"All",
			"Threads",
			"Pull requests",
			"Messages",
			"Projects",
			"Schedules",
			"Actions",
		]);
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		const tab = async () =>
			act(async () => {
				input.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
				);
			});
		const selected = () =>
			document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
		await tab();
		expect(selected()).toBe("Threads");
		await tab();
		expect(selected()).toBe("Pull requests");
		await tab();
		expect(selected()).toBe("Messages");
		await tab();
		expect(selected()).toBe("Projects");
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
				kind: "report",
				section: "settled",
				repositoryId: "r1",
				since: "1d",
				sinceAt: at,
			}),
		).toEqual({
			kind: "report",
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
		expect(
			document.querySelector(
				'[data-testid="thread-search-action-add-project"]',
			),
		).not.toBeNull();
	});
});

describe("the palette's Projects and Triggers go to Settings pages", () => {
	const open = async () => {
		const { ThreadSearch } = await import("./SearchHost");
		await act(async () =>
			root.render(<ThreadSearch open onOpenChange={() => {}} />),
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
	};
	const row = (text: string) =>
		Array.from(document.querySelectorAll("[cmdk-item]")).find(
			(i) => i.textContent === text,
		) as HTMLElement;

	it("opens Settings → Projects with Add project open from Add project", async () => {
		await open();
		await act(async () => row("Add project").click());
		expect(h.navigate).toHaveBeenCalledTimes(1);
		expect(h.navigate).toHaveBeenCalledWith({
			to: "/settings",
			search: { tab: "projects", add: true },
		});
	});

	it("opens Settings → Projects from Go to Projects and Settings → Triggers from Go to Triggers", async () => {
		await open();
		await type("go to");
		await act(async () => row("Go to Projects").click());
		expect(h.navigate).toHaveBeenLastCalledWith({
			to: "/settings",
			search: { tab: "projects" },
		});
		await act(async () => row("Go to Triggers").click());
		expect(h.navigate).toHaveBeenLastCalledWith({
			to: "/settings",
			search: { tab: "triggers" },
		});
		expect(h.navigate).toHaveBeenCalledTimes(2);
	});

	const type = async (text: string) => {
		const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
		const set = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			set?.call(input, text);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const places = () =>
		Array.from(
			document.querySelectorAll('[data-testid="thread-search-place"]'),
			(e) => e.textContent,
		);

	it("finds Go to Triggers by the old name automation, and not Go to Projects", async () => {
		await open();
		await type("automation");
		expect(places()).toEqual(["Go to Triggers"]);
	});

	it("finds Go to Projects by repositories, and not Go to Triggers", async () => {
		await open();
		await type("repositories");
		expect(places()).toEqual(["Go to Projects"]);
	});

	it("still finds a place by its own name", async () => {
		await open();
		await type("triggers");
		expect(places()).toEqual(["Go to Triggers"]);
	});
});

describe("an open palette's action rows follow admission (#1335)", () => {
	beforeEach(() => {
		resetAdmission();
	});

	it("enables a row disabled while its run is pending once the run settles, with no input or parent re-render", async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const target: IncidentCtx = {
			id: "inc-1",
			open: () => undefined,
			toggleDetails: () => undefined,
			detailsLabel: "Run details",
			allRuns: () => undefined,
			newConversation: () => undefined,
			resolve: () => undefined,
			note: () => undefined,
			statusUpdate: () => undefined,
			setSeverity: () => undefined,
			severity: "high",
			investigateAgain: () => held,
			merge: () => undefined,
			exportReport: () => undefined,
			openMerged: () => undefined,
			editCause: () => undefined,
			facts: { is: { canInvestigateAgain: true } },
		};
		runAction("incident.investigateAgain", target);
		setActiveSurface({ id: "incident.header", ctx: () => target });
		const { Palette } = await import("./Palette");
		await act(async () => root.render(<Palette onDone={() => {}} />));
		const row = () =>
			document.querySelector(
				'[data-testid="palette-surface-action-investigateAgain"]',
			);
		expect(row()?.getAttribute("data-disabled")).toBe("true");

		await act(async () => {
			release();
			await new Promise((r) => setTimeout(r, 0));
		});

		expect(row()?.getAttribute("data-disabled")).toBe("false");
	});
});
