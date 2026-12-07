// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	act,
	cloneElement,
	createElement,
	Fragment,
	isValidElement,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppKeys } from "@/hooks/app-keys";
import { Sidebar } from "./Sidebar";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = {
	pathname: "/incidents",
	hydrated: true,
	sidebarHidden: false,
	toggleSidebar: vi.fn(),
};

vi.mock("@tanstack/react-router", () => ({
	// The sidebar reads the path through `select` since 5ef099552; the mock applies it as the router does.
	useLocation: (o?: { select?: (l: { pathname: string }) => unknown }) => {
		const l = { pathname: state.pathname };
		return o?.select ? o.select(l) : l;
	},
	useHydrated: () => state.hydrated,
	useRouter: () => ({
		buildLocation: ({ to }: { to: string }) => ({ href: `${to}#built` }),
	}),
	useMatch: () => undefined,
	useSearch: () => ({}),
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: React.ReactNode }) =>
		createElement("a", props, children),
}));

vi.mock("@/components/inbox/use-inbox-data", () => ({
	useNeedsYouCount: () => 0,
	useActiveIncidents: () => ({ incidents: [], isLoading: false }),
}));

vi.mock("@/lib/api/hooks/use-webhooks-orpc", () => ({
	useLastDelivery: () => ({ data: null }),
}));

const about: { data: unknown } = { data: undefined };
// Sidebar reads useAbout from its own light module (#1101 category 12).
vi.mock("@/components/settings/use-about", () => ({
	useAbout: () => about,
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token" }),
}));

// The event list's bell reads the attention API; Sidebar's layout is tested here.
vi.mock("@/components/attention/EventList", () => ({
	useUnreadEvents: () => 0,
}));
vi.mock("@/lib/api/hooks", () => ({
	useServices: () => ({ data: { data: [] } }),
}));

vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "(max-width: 767px)",
	SIDEBAR_FULL: "(min-width: 1280px)",
	useMediaQuery: (q: string) =>
		q === "(min-width: 1280px)" ? media.full : true,
}));

vi.mock("@/hooks/use-breathe-phase", () => ({
	useBreathePhase: () => {},
}));

vi.mock("@/hooks/use-layout-prefs", () => ({
	useLayoutPrefs: () => ({
		sidebarHidden: state.sidebarHidden,
		sidebarFolded: false,
		toggleSidebar: state.toggleSidebar,
	}),
}));

vi.mock("@/components/ThemeToggle", () => ({
	ThemeToggle: () => null,
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children, label }: { children?: React.ReactNode; label: string }) =>
		isValidElement<{ "data-hint"?: string }>(children)
			? cloneElement(children, { "data-hint": label })
			: children,
}));

const unmapped = { n: 0 };
const waiting = { n: 0 };
const needs: { list: { id: string; info: { status: "approval" } }[] } = {
	list: [],
};
const media = { full: true };
const openSearch = vi.fn();
vi.mock("@/components/shell/ThreadList", () => ({
	ThreadList: () => null,
	useWaitingCount: () => waiting.n,
	useUnmappedAlerts: () => unmapped.n,
	useThreadListModel: () => ({
		model: { needs: needs.list, needsCount: needs.list.length },
		asks: new Map(),
	}),
}));

vi.mock("@/components/shell/SearchHost", () => ({
	SearchHost: ({ children }: { children: React.ReactNode }) => children,
	useOpenSearch: () => openSearch,
}));

vi.mock("@/components/alerts/AlertListPane", () => ({
	AlertListPane: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	about.data = undefined;
	unmapped.n = 0;
	waiting.n = 0;
	media.full = true;
	openSearch.mockClear();
	needs.list = [];
	state.pathname = "/incidents";
	state.hydrated = true;
	state.sidebarHidden = false;
	state.toggleSidebar = vi.fn();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

/** The shortcut runner's app keys, mounted beside the Sidebar as the layout does. */
function AppKeys() {
	useAppKeys();
	return null;
}

describe("Sidebar (case 2)", () => {
	it("hides sidebar completely when hidden is true, rendering sidebar-show", async () => {
		state.sidebarHidden = true;
		await act(async () => root.render(createElement(Sidebar)));

		expect(container.querySelector('[data-testid="sidebar"]')).toBeNull();
		const showBtn = container.querySelector(
			'[data-testid="sidebar-show"]',
		) as HTMLButtonElement;
		expect(showBtn).not.toBeNull();

		await act(async () => showBtn.click());
		expect(state.toggleSidebar).toHaveBeenCalledTimes(1);
	});

	it("renders sidebar with sidebar-hide button when visible and triggers toggle on [ key", async () => {
		state.sidebarHidden = false;
		// [ is the app.foldSidebar key; the shortcut runner runs it (moved there in this change).
		await act(async () =>
			root.render(
				createElement(
					Fragment,
					null,
					createElement(AppKeys),
					createElement(Sidebar),
				),
			),
		);

		expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
		const hideBtn = container.querySelector(
			'[data-testid="sidebar-hide"]',
		) as HTMLButtonElement;
		expect(hideBtn).not.toBeNull();

		await act(async () => hideBtn.click());
		expect(state.toggleSidebar).toHaveBeenCalledTimes(1);

		// Press [ key: the runner's app keys run the fold command the Sidebar registered
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
		});
		expect(state.toggleSidebar).toHaveBeenCalledTimes(2);
	});

	it("keeps the app's own bar in Settings; the sections live in the page", async () => {
		state.pathname = "/settings";
		await act(async () => root.render(createElement(Sidebar)));

		expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
		expect(container.querySelector('[data-testid="nav-new"]')).not.toBeNull();
		expect(
			container.querySelector('[data-testid="settings-sections"]'),
		).toBeNull();
	});
});

// 869f02a4e made unmapped alerts a labelled door; the mark is the way Home.
describe("Sidebar doors (#1101 navigation)", () => {
	it("makes the mark the link Home to /new, and has no Events door", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const home = container.querySelector('[data-testid="nav-home"]');
		expect(home?.tagName).toBe("A");
		expect(home?.getAttribute("to")).toBe("/new");
		// Its name comes from its content, so the visible word is part of it (axe label-content-name-mismatch).
		expect(home?.hasAttribute("aria-label")).toBe(false);
		expect(home?.textContent).toBe("Home, PrismaLens");
		const [hidden, shown] = Array.from(
			home?.querySelectorAll(":scope > span") ?? [],
		);
		expect(hidden?.className).toContain("sr-only");
		expect(hidden?.textContent).toBe("Home, ");
		expect(shown?.textContent).toBe("PrismaLens");
		expect(shown?.className).toContain("max-xl:hidden");
		expect(shown?.className).not.toContain("sr-only");
		// The mark is a 32 px target even with its words hidden on the rail.
		expect(home?.className).toContain("min-h-8");
		expect(home?.className).toContain("min-w-8");
		expect(container.querySelector('[data-testid="nav-events"]')).toBeNull();
	});

	it("has no Home row and no Projects or Triggers door: those are Settings pages", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const doors = Array.from(
			container.querySelectorAll(
				'[data-testid="sidebar"] nav[aria-label="Areas"] [data-testid]',
			),
			(e) => e.getAttribute("data-testid"),
		);
		// Operations is the rail's labelled door and Threads is its sheet button; full width shows the list.
		expect(doors).toEqual(["nav-incidents-rail", "nav-threads"]);
		expect(
			container.querySelector(
				'[data-testid="sidebar"] nav[aria-label="Areas"] [data-testid="nav-incidents"]',
			),
		).toBeNull();
		const searchRow = container
			.querySelector('[data-testid="nav-search"]')
			?.closest("div");
		const incidentsRow = container
			.querySelector('[data-testid="nav-incidents"]')
			?.closest("div");
		expect(searchRow).not.toBeNull();
		expect(incidentsRow).toBe(searchRow);
		expect(
			[
				"nav-projects",
				"nav-automation",
				"nav-triggers",
				"nav-schedules",
			].filter((id) => container.querySelector(`[data-testid="${id}"]`)),
		).toEqual([]);
	});

	it('draws Operations as an icon link in the top row with aria-label "Operations" and empty text content', async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const ops = container.querySelector('[data-testid="nav-incidents"]');
		expect(ops?.tagName).toBe("A");
		expect(ops?.getAttribute("to")).toBe("/incidents");
		expect(ops?.getAttribute("aria-label")).toBe("Operations");
		expect(ops?.textContent).toBe("");
	});

	it('sets aria-current="page" on the top-row Operations icon only on /incidents, and none on other paths', async () => {
		const topOps = () =>
			container
				.querySelector('[data-testid="nav-search"]')
				?.closest("div")
				?.querySelector('[data-testid="nav-incidents"]');

		state.pathname = "/incidents";
		await act(async () => root.render(createElement(Sidebar)));
		expect(topOps()?.getAttribute("aria-current")).toBe("page");

		state.pathname = "/new";
		await act(async () => root.render(createElement(Sidebar)));
		expect(topOps()?.getAttribute("aria-current")).toBeNull();

		state.pathname = "/incidents/1";
		await act(async () => root.render(createElement(Sidebar)));
		expect(topOps()?.getAttribute("aria-current")).toBeNull();
	});

	it("wraps the Operations icon in full-width-only and earned-visibility spans", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const inner = container.querySelector(
			'[data-testid="nav-incidents"]',
		)?.parentElement;
		expect(inner?.tagName).toBe("SPAN");
		expect(inner?.className).toBe(
			"contents max-xl:hidden [[data-sidebar-folded]_&]:hidden",
		);
		const outer = inner?.parentElement;
		expect(outer?.tagName).toBe("SPAN");
		expect(outer?.className).toBe("hidden [[data-nav-operations]_&]:contents");
	});

	it('draws Operations on the rail as a link to /incidents with aria-label and text "Operations", and aria-current="page" only on /incidents', async () => {
		state.pathname = "/incidents";
		await act(async () => root.render(createElement(Sidebar)));
		const door = container.querySelector('[data-testid="nav-incidents-rail"]');
		expect(door?.tagName).toBe("A");
		expect(door?.getAttribute("to")).toBe("/incidents");
		expect(door?.getAttribute("aria-label")).toBe("Operations");
		expect(door?.getAttribute("aria-current")).toBe("page");
		const spans = Array.from(door?.querySelectorAll(":scope > span") ?? []);
		expect(spans[1]?.textContent).toBe("Operations");
		expect(spans[2]?.textContent).toBe("Operations");
		expect(spans[2]?.getAttribute("aria-hidden")).toBe("true");

		state.pathname = "/new";
		await act(async () => root.render(createElement(Sidebar)));
		expect(
			container
				.querySelector('[data-testid="nav-incidents-rail"]')
				?.getAttribute("aria-current"),
		).toBeNull();
	});

	it("draws Search and New thread as icon buttons with no visible text, New thread a link to /new", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const search = container.querySelector(
			'[data-testid="nav-search"]',
		) as HTMLButtonElement;
		expect(search.tagName).toBe("BUTTON");
		expect(search.getAttribute("aria-label")).toBe("Search");
		expect(search.textContent).toBe("");
		const fresh = container.querySelector('[data-testid="nav-new"]');
		expect(fresh?.tagName).toBe("A");
		expect(fresh?.getAttribute("aria-label")).toBe("New thread");
		expect(fresh?.getAttribute("to")).toBe("/new");
		expect(fresh?.textContent).toBe("");
		await act(async () => search.click());
		expect(openSearch).toHaveBeenCalledTimes(1);
	});

	it("draws the foot as icons only: Settings and Usage keep their aria-label and show no text, with no Terminal door", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const foot = container.querySelector('[data-testid="nav-settings"]')
			?.parentElement as HTMLElement;
		expect(
			Array.from(foot.children, (e) => [
				e.getAttribute("data-testid"),
				e.getAttribute("aria-label"),
			]),
		).toEqual([
			["nav-settings", "Settings"],
			["nav-usage", "Usage"],
		]);
		expect(container.querySelector('[data-testid="nav-terminal"]')).toBeNull();
		expect(foot.textContent).toBe("");
	});

	it("shows no Alerts door while every alert has a service", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		expect(container.querySelector('[data-testid="nav-alerts"]')).toBeNull();
	});

	it("labels 30 unmapped alerts as the Alerts door with its count", async () => {
		unmapped.n = 30;
		await act(async () => root.render(createElement(Sidebar)));
		const door = container.querySelector('[data-testid="nav-alerts"]');
		expect(door?.getAttribute("aria-label")).toBe("Alerts 30 with no service");
		expect(
			container.querySelector('[data-testid="nav-alerts-count"]')?.textContent,
		).toBe("30");
	});

	it("names the Threads door by its word alone and puts the 3 waiting on the rail's badge", async () => {
		waiting.n = 3;
		needs.list = ["a", "b", "c"].map((id) => ({
			id,
			info: { status: "approval" },
		}));
		media.full = false;
		await act(async () => root.render(createElement(Sidebar)));
		const door = container.querySelector('[data-testid="nav-threads"]');
		expect(door?.getAttribute("aria-label")).toBe("Threads");
		expect(door?.textContent).toBe("Threads");
		const badge = container.querySelector('[data-testid="rail-needs"]');
		expect(badge?.getAttribute("aria-label")).toBe("3 waiting for you");
		expect(badge?.getAttribute("data-urgent")).toBe("approval");
		expect(badge?.textContent).toBe("3");
	});
});

// The built app's shell is prerendered at "/", so the first render must draw "/" too (#418).
describe("Sidebar before hydration", () => {
	it("draws the '/' shell on /settings: no current door, plain anchors with built hrefs", async () => {
		state.hydrated = false;
		state.pathname = "/settings";
		await act(async () => root.render(createElement(Sidebar)));
		const settings = container.querySelector('[data-testid="nav-settings"]');
		expect(settings?.getAttribute("href")).toBe("/settings#built");
		expect(settings?.getAttribute("aria-current")).toBeNull();
		expect(
			container.querySelector('[data-testid="nav-new"]')?.getAttribute("href"),
		).toBe("/new#built");
	});

	it("draws the shell on /pair until hydrated, then hides itself there", async () => {
		state.hydrated = false;
		state.pathname = "/pair";
		await act(async () => root.render(createElement(Sidebar)));
		expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
		state.hydrated = true;
		await act(async () =>
			root.render(createElement(Sidebar, { key: "after" })),
		);
		expect(container.querySelector('[data-testid="sidebar"]')).toBeNull();
	});
});

it("offers a desktop download without wrapping it in a terminal instruction", async () => {
	about.data = {
		update: { available: true, latest: "99.0.0" },
		upgradeCommand: "download the desktop app from the release page",
		updateInstruction: "Download the desktop installer.",
	};
	await act(async () => root.render(createElement(Sidebar)));
	expect(
		container
			.querySelector('[data-testid="sidebar-update-ready"]')
			?.closest("[data-hint]")
			?.getAttribute("data-hint"),
	).toBe("PrismaLens 99.0.0 is ready. Download the desktop installer.");
});

describe("Sidebar on a nightly build", () => {
	it("tags the app name Nightly when the build is nightly, whatever channel it follows", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		expect(container.querySelector('[data-testid="sidebar-nightly"]')).toBe(
			null,
		);

		// A stable build following nightly: the tag follows the build, so none.
		about.data = {
			update: { available: false },
			updateChannel: {
				current: "nightly",
				fromEnv: false,
				nightlyBlockedBy: null,
				leavingNightly: null,
				nightlyBuild: false,
			},
		};
		await act(async () => root.render(createElement(Sidebar)));
		expect(container.querySelector('[data-testid="sidebar-nightly"]')).toBe(
			null,
		);

		// A nightly build set back to stable: still tagged Nightly.
		about.data = {
			update: { available: false },
			updateChannel: {
				current: "stable",
				fromEnv: false,
				nightlyBlockedBy: null,
				leavingNightly: "You're on nightly 0.5.6-nightly.20261111.6.",
				nightlyBuild: true,
			},
		};
		await act(async () => root.render(createElement(Sidebar)));
		expect(
			container.querySelector('[data-testid="sidebar-nightly"]')?.textContent,
		).toBe("Nightly");
	});
});

describe("Sidebar on the phone", () => {
	it("opens a menu with Search and the doors, and no Home row", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		await act(async () =>
			(
				container.querySelector('[data-testid="strip-menu"]') as HTMLElement
			).click(),
		);
		const menu = document.querySelector('[data-testid="phone-menu"]');
		expect(
			Array.from(menu?.querySelectorAll("[data-testid^='menu-']") ?? [], (e) =>
				e.getAttribute("data-testid"),
			),
		).toEqual(["menu-search", "menu-incidents", "menu-settings"]);
		expect(document.querySelector('[data-testid="menu-new"]')).toBeNull();
	});
});
