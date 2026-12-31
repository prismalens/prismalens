// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppKeys } from "@/hooks/app-keys";
import { Sidebar } from "./Sidebar";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = {
	pathname: "/threads",
	sidebarHidden: false,
	toggleSidebar: vi.fn(),
};

vi.mock("@tanstack/react-router", () => ({
	// The sidebar reads the path through `select` since 5ef099552; the mock applies it as the router does.
	useLocation: (o?: { select?: (l: { pathname: string }) => unknown }) => {
		const l = { pathname: state.pathname };
		return o?.select ? o.select(l) : l;
	},
	useMatch: () => undefined,
	useSearch: () => ({}),
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: React.ReactNode }) =>
		createElement("a", props, children),
}));

const about: { data: unknown } = { data: undefined };
// Sidebar reads useAbout from its own light module (#1101 category 12).
vi.mock("@/components/settings/use-about", () => ({
	useAbout: () => about,
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token" }),
}));

vi.mock("@/lib/api/hooks", () => ({}));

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

const waiting = { n: 0 };
const needs: { list: { id: string; info: { status: "approval" } }[] } = {
	list: [],
};
const media = { full: true };
const openSearch = vi.fn();
vi.mock("@/components/shell/ThreadList", () => ({
	ThreadList: () => null,
	useWaitingCount: () => waiting.n,
	useThreadListModel: () => ({
		model: {
			needs: needs.list,
			needsCount: needs.list.length,
			asksCount: needs.list.length,
		},
		asks: new Map(),
	}),
}));

vi.mock("@/components/shell/NewThreadIn", () => ({
	NewThreadIn: ({ trigger }: { trigger: React.ReactNode }) =>
		createElement("div", { "data-testid": "new-in-root" }, trigger),
}));

vi.mock("@/components/shell/SearchHost", () => ({
	SearchHost: ({ children }: { children: React.ReactNode }) => children,
	useOpenSearch: () => openSearch,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	about.data = undefined;
	waiting.n = 0;
	media.full = true;
	openSearch.mockClear();
	needs.list = [];
	state.pathname = "/threads";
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

	it.each(["/settings", "/projects/p1", "/schedules/s1"])(
		"draws no bar on %s and [ folds nothing, and the same bar is back on /new",
		async (managing) => {
			const draw = () =>
				act(async () =>
					root.render(
						createElement(
							Fragment,
							null,
							createElement(AppKeys),
							createElement(Sidebar),
						),
					),
				);
			const bar = () =>
				container.querySelector<HTMLElement>('[data-testid="sidebar"]');
			state.pathname = "/new";
			await draw();
			const before = bar();
			expect(before?.style.display).toBe("");

			state.pathname = managing;
			await draw();
			expect(bar()?.style.display).toBe("none");
			await act(async () => {
				window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
			});
			expect(state.toggleSidebar).not.toHaveBeenCalled();

			state.pathname = "/new";
			await draw();
			expect(bar()).toBe(before);
			expect(bar()?.style.display).toBe("");
		},
	);
});

describe("the sidebar on a page without the app's frame", () => {
	it("renders nothing at /pair", async () => {
		state.pathname = "/pair";
		await act(async () => root.render(createElement(Sidebar)));
		expect(container.innerHTML).toBe("");
	});
});

// The first client render has not read the saved prefs; the pre-paint script's mark has.
describe("a saved hidden sidebar before the prefs are read", () => {
	it("keeps the live bar hidden, leaves the phone strip, and shows the bar once the mark goes", async () => {
		const css = readFileSync(join(process.cwd(), "src/app.css"), "utf8");
		const rule = /([^{}/]*data-sidebar-hidden[^{}]*)\{\s*display:\s*none;/.exec(
			css,
		)?.[1];
		// Asked of the document: happy-dom's `matches` keeps its answer when <html> changes.
		const hidden = (testid: string) => {
			const el = container.querySelector(`[data-testid="${testid}"]`);
			if (!el) throw new Error(`no ${testid}`);
			return [...document.querySelectorAll(rule?.trim() ?? "")].includes(el);
		};
		document.documentElement.setAttribute("data-sidebar-hidden", "");
		await act(async () => root.render(createElement(Sidebar)));
		const before = [hidden("sidebar"), hidden("topbar")];
		document.documentElement.removeAttribute("data-sidebar-hidden");
		expect([...before, hidden("sidebar")]).toEqual([true, false, false]);
	});
});

describe("hiding the sidebar by its own button", () => {
	it("hands focus to the button that shows it again, and back", async () => {
		const draw = () => act(async () => root.render(createElement(Sidebar)));
		const at = () => document.activeElement?.getAttribute("data-testid");
		const press = (id: string) =>
			act(async () => {
				const b = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
				b?.focus();
				b?.click();
			});
		await draw();
		await press("sidebar-hide");
		state.sidebarHidden = true;
		await draw();
		expect(at()).toBe("sidebar-show");
		await press("sidebar-show");
		state.sidebarHidden = false;
		await draw();
		expect(at()).toBe("sidebar-hide");
	});
});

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

	it("has no Home row and no Projects or Schedules door: those are Settings pages", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const doors = Array.from(
			container.querySelectorAll(
				'[data-testid="sidebar"] nav[aria-label="Areas"] [data-testid]',
			),
			(e) => e.getAttribute("data-testid"),
		);
		expect(doors).toEqual(["nav-threads"]);
		expect(
			[
				"nav-projects",
				"nav-automation",
				"nav-triggers",
				"nav-schedules",
			].filter((id) => container.querySelector(`[data-testid="${id}"]`)),
		).toEqual([]);
	});

	it("draws Search and New thread as icon buttons with no visible text, and hands New thread to its project list as the button that opens it", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		const search = container.querySelector(
			'[data-testid="nav-search"]',
		) as HTMLButtonElement;
		expect(search.tagName).toBe("BUTTON");
		expect(search.getAttribute("aria-label")).toBe("Search");
		expect(search.textContent).toBe("");
		const fresh = container.querySelector('[data-testid="nav-new"]');
		expect(fresh?.tagName).toBe("BUTTON");
		expect(fresh?.getAttribute("aria-label")).toBe("New thread");
		// The rail draws this same button; the phone's strip has its own.
		expect(
			Array.from(
				container.querySelectorAll('[data-testid="new-in-root"] button'),
				(b) => b.getAttribute("data-testid"),
			),
		).toEqual(["nav-new", "strip-new"]);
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

	it("names the Threads door with what waits, and puts the 3 on the rail's badge", async () => {
		waiting.n = 3;
		needs.list = ["a", "b", "c"].map((id) => ({
			id,
			info: { status: "approval" },
		}));
		media.full = false;
		await act(async () => root.render(createElement(Sidebar)));
		const door = container.querySelector('[data-testid="nav-threads"]');
		expect(door?.getAttribute("aria-label")).toBe("Threads: 3 to answer");
		const badge = container.querySelector('[data-testid="rail-count"]');
		expect(badge?.textContent).toBe("3");
		// An ask is the warning colour; a failure alone is the danger one.
		expect(badge?.classList.contains("bg-warn")).toBe(true);
	});
});

it("offers a desktop download without wrapping it in a terminal instruction", async () => {
	about.data = {
		update: { available: true, latest: "99.0.0" },
		upgradeCommand: "download the desktop app from the release page",
		updateInstruction: "Download the desktop installer.",
	};
	await act(async () => root.render(createElement(Sidebar)));
	const trigger = container.querySelector(
		'[data-testid="sidebar-update-ready"]',
	);
	await act(async () => {
		trigger?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
			"PrismaLens 99.0.0 is ready. Download the desktop installer.",
		);
	});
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
	it("opens a menu with the list's search and Settings, and no New or Home row", async () => {
		await act(async () => root.render(createElement(Sidebar)));
		await act(async () =>
			(
				container.querySelector('[data-testid="strip-menu"]') as HTMLElement
			).click(),
		);
		const menu = document.querySelector('[data-testid="phone-menu"]');
		expect(
			Array.from(
				menu?.querySelectorAll(
					"[data-testid='list-search'], [data-testid^='menu-']",
				) ?? [],
				(e) => e.getAttribute("data-testid"),
			),
		).toEqual(["list-search", "menu-settings"]);
	});
});
