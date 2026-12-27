// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
	useSearch,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHostQueryClient } from "@/lib/host/query-client";
import { renderWithApp } from "@/test/render";
import { PanelDock } from "./PanelDock";
import { type PanelLayout, readLayout, writeLayout } from "./panel-layout";
import { type PanelSearch, panelSearchOf } from "./panel-model";
import { type Panel, usePanel } from "./use-panel";

const HOST = createHostQueryClient();

/** The dock's size observers, fired by hand: happy-dom lays nothing out. */
const observers = new Set<() => void>();

beforeEach(() => {
	localStorage.clear();
	observers.clear();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			private targets = new Map<Element, () => void>();
			constructor(private seen: (entries: unknown[]) => void) {}
			observe(target: Element) {
				const fire = () =>
					this.seen([{ target, contentRect: { width: 1200, height: 800 } }]);
				this.targets.set(target, fire);
				observers.add(fire);
			}
			unobserve(target: Element) {
				const fire = this.targets.get(target);
				if (fire) observers.delete(fire);
			}
			disconnect() {
				for (const fire of this.targets.values()) observers.delete(fire);
			}
		},
	);
	for (const [prop, px] of [
		["offsetWidth", 1200],
		["offsetHeight", 800],
		["clientWidth", 1200],
		["clientHeight", 800],
	] as const)
		vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(px);
	return () => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	};
});

/** Runs `run` and lets the router's and the dock's batched updates pass. */
async function step(run: () => unknown = () => {}) {
	await act(async () => {
		run();
		await new Promise((r) => setTimeout(r, 20));
	});
}

interface PageOptions {
	glances?: boolean;
	/** False until the test draws the dock, as a panel that has not loaded yet. */
	drawn?: boolean;
}
/** The page on screen, and what a test reads from it. */
let pageNow: PageOptions & { panel?: Panel; draw?: () => void } = {};

function Page() {
	const search = useSearch({ strict: false }) as PanelSearch;
	const panel = usePanel({
		host: HOST,
		threadId: "t1",
		search,
		glances: () => pageNow.glances ?? true,
	});
	const [drawn, setDrawn] = useState(pageNow.drawn ?? true);
	pageNow.panel = panel;
	pageNow.draw = () => setDrawn(true);
	return drawn ? (
		<PanelDock
			dock={panel.dock}
			face={(t) => ({ name: t.key ?? t.type, icon: "i" })}
			body={(t) => <p>{t.type}</p>}
			plus={null}
			corner={null}
			empty={null}
		/>
	) : null;
}

async function mount({ url, ...options }: PageOptions & { url?: string } = {}) {
	const held: typeof pageNow = { ...options };
	pageNow = held;
	const root = createRootRoute();
	const route = createRoute({
		getParentRoute: () => root,
		path: "/t",
		validateSearch: panelSearchOf,
		component: Page,
	});
	const history = createMemoryHistory({ initialEntries: [url ?? "/t"] });
	const router = createRouter({
		routeTree: root.addChildren([route]),
		history,
	});
	await act(async () => {
		await router.load();
	});
	const app = await renderWithApp(<RouterProvider router={router} />);
	await step();
	const panel = () => {
		if (!held.panel) throw new Error("the page did not mount");
		return held.panel;
	};
	const view = () => panel().dock.view();
	return {
		app,
		panel,
		view,
		entries: () => history.length,
		search: () => router.state.location.search as PanelSearch,
		/** Types of the open tabs, in the order they were opened. */
		types: () => view().tabs.map((t) => t.type),
		active: () => view().tabs.find((t) => t.id === view().active)?.type,
		idOf: (type: string) => {
			const tab = view().tabs.find((t) => t.type === type);
			if (!tab) throw new Error(`no ${type} tab`);
			return tab.id;
		},
		show: (search: PanelSearch, how?: Parameters<Panel["show"]>[1]) =>
			step(() => panel().show(search, how)),
		back: () => step(() => history.back()),
		draw: () => step(() => held.draw?.()),
		sized: () =>
			step(() => {
				for (const seen of observers) seen();
			}),
		/** A press on the drawn tab, as a person picks it. */
		pick: (id: string) =>
			step(() => {
				const el = app.container
					.querySelector(`[data-dock-tab="${id}"]`)
					?.closest('[role="tab"]');
				if (!el) throw new Error(`tab ${id} is not drawn`);
				el.dispatchEvent(
					new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
				);
			}),
	};
}

const AGENT: PanelSearch = { panel: "sub-agents", section: "sub-agent:s1" };
const FILE: PanelSearch = { panel: "files", path: "repo:src/a.ts", line: 42 };

describe("usePanel: an address that arrives", () => {
	const saved: PanelLayout = {
		v: 1,
		tabs: [
			{ id: "c", type: "changes" },
			{ id: "f", type: "files" },
		],
		dock: null,
		active: "c",
	};

	it("opens at the thing it names, not the saved layout's last used tab", async () => {
		writeLayout("t1", saved);
		const page = await mount({ url: "/t?panel=files" });
		expect(page.active()).toBe("files");
		expect(page.types()).toEqual(["changes", "files"]);
		expect(page.search()).toEqual({ panel: "files" });
	});

	it("opens a thing the saved layout does not hold", async () => {
		writeLayout("t1", saved);
		const page = await mount({
			url: "/t?panel=sub-agents&section=sub-agent%3As1",
		});
		expect(page.active()).toBe("sub-agent");
		expect(page.types()).toEqual(["changes", "files", "sub-agent"]);
		expect(page.search()).toEqual(AGENT);
	});
});

describe("usePanel: history", () => {
	it("adds an entry for a new thing and replaces it for an open one", async () => {
		const page = await mount();
		expect(page.entries()).toBe(1);
		await page.show({ panel: "changes" });
		expect(page.entries()).toBe(2);
		await page.show({ panel: "files" });
		expect(page.entries()).toBe(3);

		await page.show({ panel: "changes" });
		expect(page.entries()).toBe(3);
		await step(() =>
			page.panel().moveTo(page.idOf("changes"), {
				panel: "changes",
				scope: "uncommitted",
			}),
		);
		expect(page.search()).toEqual({ panel: "changes", scope: "uncommitted" });
		expect(page.entries()).toBe(3);
		await step(() => page.panel().dock.close([page.idOf("changes")]));
		expect(page.search()).toEqual({ panel: "files" });
		expect(page.entries()).toBe(3);
	});

	it("goes Back to the thing before, reopening its closed tab", async () => {
		const page = await mount();
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		await page.show({ panel: "browser" });
		await step(() => page.panel().dock.close([page.idOf("files")]));
		expect(page.types()).toEqual(["changes", "browser"]);

		await page.back();
		expect(page.search()).toEqual({ panel: "files" });
		expect(page.types()).toEqual(["changes", "browser", "files"]);
		expect(page.active()).toBe("files");
	});
});

describe("usePanel: picking in the dock", () => {
	it("puts the picked tab's own path, line and scope in the address", async () => {
		const page = await mount();
		await page.show(FILE);
		await page.show({ panel: "changes", scope: "uncommitted" });
		await page.show({ panel: "browser" });
		const entries = page.entries();

		await page.pick(page.idOf("file"));
		expect(page.search()).toEqual(FILE);
		await page.pick(page.idOf("changes"));
		expect(page.search()).toEqual({ panel: "changes", scope: "uncommitted" });
		await page.pick(page.idOf("browser"));
		expect(page.search()).toEqual({ panel: "browser" });
		expect(page.entries()).toBe(entries);
	});
});

describe("usePanel: closing and toggling", () => {
	it("closes the panel with its last tab", async () => {
		const page = await mount();
		await page.show({ panel: "changes" });
		await step(() => page.panel().dock.close([page.idOf("changes")]));
		expect(page.search()).toEqual({});
		expect(page.panel().open).toBe(false);
	});

	it("toggles to the empty page with no tabs", async () => {
		const page = await mount();
		await step(() => page.panel().toggle());
		expect(page.search()).toEqual({ panel: "new" });
		expect(page.panel().open).toBe(true);
		expect(page.types()).toEqual([]);
	});

	it("toggles shut and back to the last used tab", async () => {
		const page = await mount();
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		await page.show({ panel: "changes" });
		await step(() => page.panel().toggle());
		expect(page.search()).toEqual({});
		await step(() => page.panel().toggle());
		expect(page.search()).toEqual({ panel: "changes" });
	});
});

describe("usePanel: views of Changes", () => {
	const scopes = (page: Awaited<ReturnType<typeof mount>>) =>
		page.view().tabs.map((t) => page.panel().placeOf(t).search.scope);

	it("opens a second view for another scope, reuses one for the same, and shows the last used when asked plainly", async () => {
		const page = await mount();
		await page.show(
			{ panel: "changes", scope: "uncommitted" },
			{ from: "link" },
		);
		await page.show({ panel: "changes", scope: "outside" }, { from: "link" });
		expect(page.types()).toEqual(["changes", "changes"]);
		expect(scopes(page)).toEqual(["uncommitted", "outside"]);

		await page.show(
			{ panel: "changes", scope: "uncommitted" },
			{ from: "link" },
		);
		expect(scopes(page)).toEqual(["uncommitted", "outside"]);
		expect(page.view().active).toBe(page.view().tabs[0]?.id);

		await page.show({ panel: "files" });
		await page.show({ panel: "changes" }, { from: "key" });
		expect(scopes(page).slice(0, 2)).toEqual(["uncommitted", "outside"]);
		expect(page.types()).toEqual(["changes", "changes", "files"]);
		expect(page.view().active).toBe(page.view().tabs[0]?.id);
		expect(page.search()).toEqual({ panel: "changes", scope: "uncommitted" });
	});
});

describe("usePanel: glances", () => {
	const temporary = (page: Awaited<ReturnType<typeof mount>>) =>
		page.view().tabs.map((t) => t.temporary);

	it("stays temporary over a reload, and is kept for good when asked for again", async () => {
		const first = await mount();
		await first.show(AGENT, { from: "list" });
		expect(temporary(first)).toEqual([true]);
		await first.app.unmount();

		const again = await mount({
			url: "/t?panel=sub-agents&section=sub-agent%3As1",
		});
		expect(temporary(again)).toEqual([true]);

		await again.show(AGENT, { from: "list" });
		expect(temporary(again)).toEqual([undefined]);
		await again.show(FILE, { from: "list" });
		expect(again.types()).toEqual(["sub-agent", "file"]);
		expect(readLayout("t1").tabs.map((t) => t.temporary)).toEqual([
			undefined,
			true,
		]);
	});

	it("opens nothing temporary with glances off", async () => {
		const page = await mount({ glances: false });
		await page.show(AGENT, { from: "list" });
		await page.show(FILE, { from: "link" });
		expect(page.types()).toEqual(["sub-agent", "file"]);
		expect(temporary(page)).toEqual([undefined, undefined]);
	});
});

describe("usePanel: reveal", () => {
	it("opens a closed panel at its active tab, and does nothing to an open one", async () => {
		const page = await mount();
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		await page.show({ panel: "changes" });

		const entries = page.entries();
		await step(() => page.panel().reveal());
		expect(page.search()).toEqual({ panel: "changes" });
		expect(page.entries()).toBe(entries);

		await step(() => page.panel().close());
		expect(page.search()).toEqual({});
		await step(() => page.panel().reveal());
		expect(page.search()).toEqual({ panel: "changes" });
		expect(page.panel().open).toBe(true);
	});
});

describe("usePanel: an old split address", () => {
	it("opens both as tabs of one group with Changes shown and no split left", async () => {
		const page = await mount({
			url: "/t?panel=changes&split=files",
			drawn: false,
		});
		expect(page.types()).toEqual(["changes", "files"]);
		expect(page.search()).toEqual({ panel: "changes" });

		await page.draw();
		await page.sized();
		const groups = [
			...page.app.container.querySelectorAll('[role="tablist"]'),
		].map((list) =>
			[...list.querySelectorAll('[role="tab"]')].map((tab) => [
				tab.querySelector("[data-dock-tab]")?.getAttribute("data-testid"),
				tab.getAttribute("aria-selected"),
			]),
		);
		expect(groups).toEqual([
			[
				["panel-tab-changes", "true"],
				["panel-tab-files", "false"],
			],
		]);
		expect(page.active()).toBe("changes");
		expect(page.search()).toEqual({ panel: "changes" });
	});
});
