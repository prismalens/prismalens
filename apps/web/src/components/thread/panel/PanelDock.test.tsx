// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { createDock, type DockStore, GROUP_MIN, roomFor } from "./dock-store";
import { foldsTabs, PanelDock, type TabFace } from "./PanelDock";
import {
	type DockNode,
	type DockTab,
	type PanelLayout,
	readLayout,
	writeLayout,
} from "./panel-layout";

// happy-dom lays nothing out: every element reports the size of a roomy panel.
beforeEach(() => {
	localStorage.clear();
	for (const [prop, px] of [
		["offsetWidth", 1200],
		["offsetHeight", 800],
		["clientWidth", 1200],
		["clientHeight", 800],
	] as const)
		vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(px);
	return () => vi.restoreAllMocks();
});

const nameOf = (t: DockTab) => `N-${t.key ?? t.type}`;
const face = (t: DockTab): TabFace => ({
	name: nameOf(t),
	icon: "i",
	state: "idle",
});

const makeDock = (threadId = "thread-1", movable = true) =>
	createDock({
		threadId,
		glances: () => true,
		movable: () => movable,
		title: nameOf,
	});

function ui(
	dock: DockStore,
	o: {
		face?: (t: DockTab) => TabFace;
		body?: (t: DockTab) => React.ReactNode;
		focus?: { id: string };
	} = {},
) {
	return (
		<PanelDock
			dock={dock}
			focus={o.focus}
			face={o.face ?? face}
			body={o.body ?? ((t) => <p>body of {nameOf(t)}</p>)}
			plus={
				<button type="button" data-testid="plus">
					plus
				</button>
			}
			corner={
				<button type="button" data-testid="corner">
					corner
				</button>
			}
			empty={<p data-testid="empty">nothing here</p>}
		/>
	);
}

/** Runs `run` and lets the dock's batched events and frames pass. */
async function step<T>(run: () => T): Promise<T> {
	let out: T | undefined;
	await act(async () => {
		out = run();
		await new Promise((r) => setTimeout(r, 20));
	});
	return out as T;
}

async function draw(dock: DockStore, o?: Parameters<typeof ui>[1]) {
	const app = await renderWithApp(ui(dock, o));
	await step(() => {});
	return app;
}

type App = Awaited<ReturnType<typeof draw>>;

const stays = (dock: DockStore, type: "changes" | "files" | "browser") =>
	step(() => dock.open({ type, from: "plus" }));
const file = (dock: DockStore, key: string, from: "list" | "key" = "key") =>
	step(() => dock.open({ type: "file", key, from }));

const nameFor = (dock: DockStore, id: string) => {
	const tab = dock.view().tabs.find((t) => t.id === id);
	return tab ? nameOf(tab) : id;
};
/** The tab names each group draws, in the order they stand. */
const drawn = (app: App, dock: DockStore) =>
	[...app.container.querySelectorAll('[role="tablist"]')].map((list) =>
		[...list.querySelectorAll("[data-dock-tab]")].map((el) =>
			nameFor(dock, el.getAttribute("data-dock-tab") ?? ""),
		),
	);
const rowNames = (dock: DockStore, id: string) =>
	dock.row(id).map((x) => nameFor(dock, x));
const tabNames = (dock: DockStore) => dock.view().tabs.map(nameOf).sort();
const activeName = (dock: DockStore) =>
	nameFor(dock, dock.view().active ?? "none");

const faceEl = (app: App, id: string) => {
	const el = app.container.querySelector<HTMLElement>(
		`[data-dock-tab="${id}"]`,
	);
	if (!el) throw new Error(`tab ${id} is not drawn`);
	return el;
};
const tabOf = (app: App, id: string) => {
	const el = faceEl(app, id).closest<HTMLElement>('[role="tab"]');
	if (!el) throw new Error(`tab ${id} has no tab element`);
	return el;
};
const press = (app: App, id: string, key: string) =>
	step(() => {
		tabOf(app, id).focus();
		tabOf(app, id).dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
const closeButton = (app: App, id: string) => {
	const el = faceEl(app, id).querySelector<HTMLElement>(
		'[data-testid="panel-tab-close"]',
	);
	if (!el) throw new Error(`tab ${id} has no close button`);
	return el;
};
const bodies = (app: App) =>
	[...app.container.querySelectorAll('[data-testid="panel-body"]')].map(
		(el) => el.textContent,
	);
const has = (app: App, testid: string) =>
	app.container.querySelector(`[data-testid="${testid}"]`) !== null;

describe("PanelDock: a narrow split", () => {
	it.each([
		["one tab", 256, 1, true, false],
		["three that fit without the corner", 256, 3, false, false],
		["three beside the corner", 256, 3, true, true],
		["four", 256, 4, false, true],
		["four in a roomy group", 420, 4, true, false],
		["a group not measured yet", 0, 4, true, false],
	])("folds its other tabs or not: %s", (_what, width, tabs, corner, folds) => {
		expect(foldsTabs(width, tabs, corner)).toBe(folds);
	});

	it("lists the folded tabs behind their count, and shows the one pressed", async () => {
		for (const prop of ["offsetWidth", "clientWidth"] as const)
			vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(256);
		const dock = makeDock();
		const app = await draw(dock);
		await stays(dock, "browser");
		await file(dock, "a");
		await file(dock, "b");
		await file(dock, "c");
		const count = app.container.querySelector<HTMLElement>(
			'[data-testid="panel-tabs-folded"]',
		);
		expect(count?.textContent).toBe("4");
		await step(() => count?.click());
		const rows = [
			...document.querySelectorAll<HTMLElement>(
				'[data-testid="panel-tab-list-row"]',
			),
		];
		expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual([
			null,
			null,
			null,
			"true",
		]);
		await step(() => rows[1]?.click());
		expect(activeName(dock)).toBe("N-a");
	});
});

describe("PanelDock: empty", () => {
	it("shows the empty page, plus and corner with no tabs, and draws the first tab's body", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		expect([has(app, "empty"), has(app, "plus"), has(app, "corner")]).toEqual([
			true,
			true,
			true,
		]);
		expect(bodies(app)).toEqual([]);

		await stays(dock, "changes");
		expect(bodies(app)).toEqual(["body of N-changes"]);
		expect(has(app, "empty")).toBe(false);
	});
});

describe("PanelDock: glances", () => {
	it("puts a second glance from a list in the first one's place in the row", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		await stays(dock, "browser");
		await file(dock, "one", "list");
		await stays(dock, "changes");
		const two = await file(dock, "two", "list");

		expect(rowNames(dock, two)).toEqual(["N-browser", "N-two", "N-changes"]);
		expect(drawn(app, dock)).toEqual([["N-browser", "N-two", "N-changes"]]);
		expect(tabNames(dock)).toEqual(["N-browser", "N-changes", "N-two"]);
	});

	it("keeps a double-clicked tab, and opens the next glance beside it", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		await stays(dock, "browser");
		const one = await file(dock, "one", "list");
		expect(dock.view().tabs.map((t) => t.temporary)).toEqual([undefined, true]);

		await step(() =>
			faceEl(app, one).dispatchEvent(
				new MouseEvent("dblclick", { bubbles: true }),
			),
		);
		expect(dock.view().tabs.map((t) => t.temporary)).toEqual([
			undefined,
			undefined,
		]);
		await file(dock, "two", "list");
		expect(drawn(app, dock)).toEqual([["N-browser", "N-one", "N-two"]]);
	});
});

describe("PanelDock: closing", () => {
	async function three() {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		const b = await file(dock, "b");
		const c = await file(dock, "c");
		return { dock, app, a, b, c };
	}

	it("closes the focused tab once on Delete, keeps the shown tab shown and leaves focus on a tab", async () => {
		const { dock, app, a, c } = await three();
		expect(dock.view().active).toBe(c);

		await press(app, a, "Delete");
		expect(drawn(app, dock)).toEqual([["N-b", "N-c"]]);
		expect(dock.view().active).toBe(c);
		expect(dock.view().shown).toEqual([c]);
		expect(document.activeElement?.getAttribute("role")).toBe("tab");

		// One close was recorded: one undo restores it and a second has nothing left.
		await step(() => dock.undo());
		await step(() => dock.undo());
		expect(tabNames(dock)).toEqual(["N-a", "N-b", "N-c"]);
		expect(dock.view().closes).toEqual([]);
	});

	it("closes nothing on Backspace", async () => {
		const { dock, app, a } = await three();
		await press(app, a, "Backspace");
		expect(drawn(app, dock)).toEqual([["N-a", "N-b", "N-c"]]);
		expect(dock.view().closes).toEqual([]);
	});

	it("leaves focus on a button in the dock when Delete closes the last tab", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		await press(app, a, "Delete");
		expect(dock.view().tabs).toEqual([]);
		expect(document.activeElement?.tagName).toBe("BUTTON");
		expect(app.container.contains(document.activeElement)).toBe(true);
	});

	it("closes the middle-clicked tab, not the shown one", async () => {
		const { dock, app, a, c } = await three();
		await step(() =>
			faceEl(app, a).dispatchEvent(
				new MouseEvent("auxclick", { button: 1, bubbles: true }),
			),
		);
		expect(drawn(app, dock)).toEqual([["N-b", "N-c"]]);
		expect(dock.view().active).toBe(c);
	});

	it("closes the tab whose × is clicked, in a group without the focus", async () => {
		const { dock, app, a, b, c } = await three();
		await step(() => dock.split(c));
		expect(drawn(app, dock)).toEqual([["N-a", "N-b"], ["N-c"]]);
		expect(dock.view().active).toBe(c);
		const shownAbove = dock.view().shown.find((id) => id !== c);
		expect(shownAbove).toBe(b);

		await step(() => closeButton(app, b).click());
		expect(drawn(app, dock)).toEqual([["N-a"], ["N-c"]]);
		expect(dock.view().tabs.map((t) => t.id)).toEqual([a, c]);
	});

	it("makes the next tab in the row active after the active one closes", async () => {
		const { dock, a, b } = await three();
		await file(dock, "d");
		await step(() => dock.show(a));
		await step(() => dock.show(b));
		await step(() => dock.close([b]));
		expect(activeName(dock)).toBe("N-c");
	});

	it("makes the previous tab active after the active last tab closes", async () => {
		const { dock, a } = await three();
		const d = await file(dock, "d");
		await step(() => dock.show(a));
		await step(() => dock.show(d));
		await step(() => dock.close([d]));
		expect(activeName(dock)).toBe("N-c");
	});
});

describe("PanelDock: undo", () => {
	it("brings back exactly the 12 tabs of one close, in their old order, beside a newer tab", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		await file(dock, "anchor");
		const early = await file(dock, "early");
		await step(() => dock.close([early]));
		const ids: string[] = [];
		for (let i = 1; i <= 12; i++) ids.push(await file(dock, `k${i}`));
		await step(() => dock.move(ids[11] as string, -1));
		const old = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 11].map((i) => `N-k${i}`);
		expect(drawn(app, dock)).toEqual([["N-anchor", ...old]]);

		await step(() => dock.close([...ids].reverse()));
		expect(drawn(app, dock)).toEqual([["N-anchor"]]);
		await file(dock, "newer");
		await step(() => dock.undo());

		expect(drawn(app, dock)).toEqual([["N-anchor", ...old, "N-newer"]]);
		expect(dock.view().tabs.length).toBe(14);
	});
});

describe("PanelDock: saved layout", () => {
	it("draws a split again for the same thread with the same groups, order and shown tabs", async () => {
		const first = makeDock();
		const app = await draw(first);
		await file(first, "a");
		const b = await file(first, "b");
		const c = await file(first, "c");
		const d = await file(first, "d");
		await step(() => first.split(c));
		await step(() => first.split(d));
		await step(() => first.move(b, -1));
		await step(() => first.show(b));

		const groups = drawn(app, first);
		expect(groups.length).toBe(3);
		const shown = (x: App) =>
			[...x.container.querySelectorAll('[role="tab"][aria-selected="true"]')]
				.map((el) => el.getAttribute("aria-label"))
				.sort();
		const before = shown(app);
		expect(before).toEqual(["N-b, idle", "N-c, idle", "N-d, idle"]);
		await app.unmount();

		const second = makeDock();
		const again = await draw(second);
		expect(drawn(again, second)).toEqual(groups);
		expect(shown(again)).toEqual(before);
		expect(second.view().split).toBe(true);
	});

	it("draws a stored split as one row in its order, and splits nothing, with movable tabs off", async () => {
		const first = makeDock();
		const app = await draw(first);
		await file(first, "a");
		const b = await file(first, "b");
		await file(first, "c");
		await step(() => first.split(b));
		expect(drawn(app, first)).toEqual([["N-a", "N-c"], ["N-b"]]);
		await app.unmount();

		const second = makeDock("thread-1", false);
		const again = await draw(second);
		expect(drawn(again, second)).toEqual([["N-a", "N-c", "N-b"]]);
		expect(activeName(second)).toBe("N-b");
		await step(() => second.split(b));
		expect(drawn(again, second)).toEqual([["N-a", "N-c", "N-b"]]);
		await step(() => second.move(b, -1));
		expect(drawn(again, second)).toEqual([["N-a", "N-b", "N-c"]]);
	});

	it("shows the same tab again in a new dock for the same thread", async () => {
		const first = makeDock();
		const app = await draw(first);
		await file(first, "a");
		await file(first, "b");
		expect(bodies(app).length).toBe(2);
		await app.unmount();

		const second = makeDock();
		await draw(second);
		expect(activeName(second)).toBe("N-b");
		expect(second.view().shown.map((id) => nameFor(second, id))).toEqual([
			"N-b",
		]);
	});

	it("stores two groups side by side after a split", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		const b = await file(dock, "b");
		await step(() => dock.split(b));
		expect(drawn(app, dock)).toEqual([["N-a"], ["N-b"]]);

		const leaves = (n: DockNode): string[][] =>
			"split" in n ? n.split.flatMap(leaves) : [n.tabs];
		const saved = readLayout("thread-1").dock;
		if (!saved) throw new Error("no places stored");
		expect(leaves(saved.root)).toEqual([[a], [b]]);
		// One level, running across: neither group is above the other.
		expect(saved.across).toBe(true);
		expect("split" in saved.root && saved.root.split.map(leaves)).toEqual([
			[[a]],
			[[b]],
		]);
	});

	it("draws every valid tab of a stored layout with an unknown type, an empty place and a tab with no place", async () => {
		writeLayout("thread-1", {
			v: 1,
			tabs: [
				{ id: "c", type: "changes" },
				{ id: "x", type: "from-the-future" },
				{ id: "f", type: "files" },
				{ id: "b", type: "browser" },
			],
			dock: {
				across: true,
				width: 1200,
				height: 800,
				root: {
					size: 800,
					split: [
						{ size: 600, tabs: ["c", "ghost", "x"], shown: "x" },
						{ size: 600, tabs: ["f"], shown: "f" },
					],
				},
			},
		} as unknown as PanelLayout);
		const dock = makeDock();
		const app = await draw(dock);
		expect(drawn(app, dock)).toEqual([["N-changes", "N-browser"], ["N-files"]]);
		expect(bodies(app).sort()).toEqual([
			"body of N-browser",
			"body of N-changes",
			"body of N-files",
		]);
	});

	it("draws the tabs opened and left open before any dock was drawn", async () => {
		const dock = makeDock();
		await file(dock, "a");
		const b = await file(dock, "b");
		await file(dock, "c");
		await step(() => dock.close([b]));
		const app = await draw(dock);
		expect(drawn(app, dock)).toEqual([["N-a", "N-c"]]);
	});
});

describe("PanelDock: names", () => {
	const label = (app: App, id: string) =>
		tabOf(app, id).getAttribute("aria-label");

	it("names a tab by its face's name and state, and follows a new face on the next render", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		expect(label(app, a)).toBe("N-a, idle");

		await app.rerender(
			ui(dock, {
				face: () => ({
					name: "Renamed",
					icon: "i",
					state: "working",
					unseen: true,
				}),
			}),
		);
		await step(() => {});
		expect(label(app, a)).toBe("Renamed, working, new");
	});

	it("announces an opened and a closed tab by name", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const spoken = () =>
			app.container.querySelector('[role="status"][aria-live="polite"]')
				?.textContent;
		const a = await file(dock, "a");
		expect(spoken()).toBe("N-a opened");
		await file(dock, "b");
		await step(() => dock.close([a]));
		expect(spoken()).toBe("N-a, idle closed");
	});
});

const running = new Set<string>();
const log: string[] = [];
function Live({ name }: { name: string }) {
	useEffect(() => {
		running.add(name);
		log.push(`start ${name}`);
		return () => {
			running.delete(name);
			log.push(`stop ${name}`);
		};
	}, [name]);
	return <p>{name}</p>;
}

describe("PanelDock: hidden tabs", () => {
	it("stops a hidden body's effects and starts them again when its tab is shown", async () => {
		const dock = makeDock();
		await draw(dock, { body: (t) => <Live name={nameOf(t)} /> });
		const a = await file(dock, "a");
		expect([...running]).toEqual(["N-a"]);
		const b = await file(dock, "b");
		expect([...running]).toEqual(["N-b"]);

		log.length = 0;
		await step(() => dock.show(a));
		expect([...running]).toEqual(["N-a"]);
		await step(() => dock.show(b));
		expect([...running]).toEqual(["N-b"]);
		expect(log).toEqual(["stop N-b", "start N-a", "stop N-a", "start N-b"]);
	});
});

describe("PanelDock: moving", () => {
	it("swaps a tab with its neighbour either way and changes nothing past the ends", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		await file(dock, "b");
		const c = await file(dock, "c");

		await step(() => dock.move(a, 1));
		expect(drawn(app, dock)).toEqual([["N-b", "N-a", "N-c"]]);
		await step(() => dock.move(c, -1));
		expect(drawn(app, dock)).toEqual([["N-b", "N-c", "N-a"]]);

		const first = dock.row(a)[0] as string;
		await step(() => dock.move(first, -1));
		await step(() => dock.move(a, 1));
		expect(drawn(app, dock)).toEqual([["N-b", "N-c", "N-a"]]);
		expect(rowNames(dock, a)).toEqual(["N-b", "N-c", "N-a"]);
	});
});

describe("PanelDock: a narrow panel", () => {
	/** Two groups side by side, the left one twice as wide as the right. */
	async function sideBySide() {
		writeLayout("thread-1", {
			v: 1,
			tabs: [
				{ id: "a", type: "changes" },
				{ id: "b", type: "files" },
			],
			dock: {
				across: true,
				width: 900,
				height: 700,
				root: {
					size: 700,
					split: [
						{ size: 600, tabs: ["a"], shown: "a" },
						{ size: 300, tabs: ["b"], shown: "b" },
					],
				},
			},
			active: "a",
		});
		const dock = makeDock();
		const app = await draw(dock);
		await step(() => dock.resize(900, 700));
		return { dock, app };
	}

	/** The bodies a person can see. */
	const onScreen = (app: App) =>
		[
			...app.container.querySelectorAll<HTMLElement>(
				'[data-testid="panel-body"]',
			),
		]
			.filter((el) => el.style.display !== "none")
			.map((el) => el.textContent)
			.sort();
	const widths = (app: App) =>
		[...app.container.querySelectorAll('[role="tablist"]')].map((list) =>
			Number.parseFloat(
				list.closest(".dv-groupview")?.closest<HTMLElement>(".dv-view")?.style
					.width ?? "",
			),
		);
	/** The library rounds to whole pixels, so a share is held to under 1%. */
	const expectOldShares = (app: App) => {
		const [left = 0, right = 0] = widths(app);
		expect(left + right).toBe(900);
		expect(left / 900).toBeCloseTo(2 / 3, 2);
	};
	const storedGroups = () => {
		const root = readLayout("thread-1").dock?.root;
		if (!root || !("split" in root)) throw new Error("no split stored");
		const all = root.split.reduce((n, c) => n + c.size, 0);
		return {
			tabs: root.split.map((c) => ("tabs" in c ? c.tabs : null)),
			shares: root.split.map((c) => Math.round((c.size / all) * 100)),
		};
	};
	const BOTH = ["body of N-changes", "body of N-files"];

	it("shows one group when too narrow and both again, at their old shares, when widened", async () => {
		const { dock, app } = await sideBySide();
		expect(onScreen(app)).toEqual(BOTH);
		expect(widths(app)).toEqual([600, 300]);

		await step(() => dock.resize(400, 700));
		expect(onScreen(app)).toEqual(["body of N-changes"]);
		expect(dock.view().shown).toEqual(["a"]);
		expect(dock.view().split).toBe(true);

		await step(() => dock.resize(900, 700));
		expect(onScreen(app)).toEqual(BOTH);
		expect(dock.view().shown).toEqual(["a", "b"]);
		expectOldShares(app);
	});

	it("keeps the shares through several resizes while folded", async () => {
		const { dock, app } = await sideBySide();
		for (const width of [400, 380, 420]) {
			await step(() => dock.resize(width, 700));
			expect(dock.view().shown).toEqual(["a"]);
		}
		await step(() => dock.resize(900, 700));
		expectOldShares(app);
	});

	it("stores both groups and their shares while folded", async () => {
		const { dock } = await sideBySide();
		const kept = { tabs: [["a"], ["b"]], shares: [67, 33] };
		await step(() => dock.resize(400, 700));
		expect(storedGroups()).toEqual(kept);
		await step(() => dock.resize(380, 700));
		await step(() => dock.keep("a"));
		expect(dock.view().shown).toEqual(["a"]);
		expect(storedGroups()).toEqual(kept);
	});

	it("brings the folded-away group on screen when one of its tabs is shown", async () => {
		const { dock, app } = await sideBySide();
		await step(() => dock.resize(400, 700));
		await step(() => dock.show("b"));
		expect(onScreen(app)).toEqual(["body of N-files"]);
		expect(dock.view().shown).toEqual(["b"]);
		expect(dock.view().active).toBe("b");
		expect(dock.view().split).toBe(true);
	});

	it.each([
		["unfolded", 900, BOTH],
		["folded", 400, ["body of N-changes"]],
	])(
		"changes nothing on a size of 0 while %s",
		async (_, width, bodiesSeen) => {
			const { dock, app } = await sideBySide();
			await step(() => dock.resize(width, 700));
			const state = () => ({
				seen: onScreen(app),
				widths: widths(app),
				view: dock.view(),
				stored: readLayout("thread-1"),
			});
			const before = state();
			expect(before.seen).toEqual(bodiesSeen);
			await step(() => dock.resize(0, 0));
			expect(state()).toEqual(before);
		},
	);
});

/** Counts its effect's runs, so a test knows StrictMode replayed them. */
let mounts = 0;
function Probe() {
	useEffect(() => {
		mounts += 1;
	}, []);
	return null;
}

describe("PanelDock: under React.StrictMode", () => {
	it("still splits into two groups when the split was asked for before the dock had a size", async () => {
		const dock = makeDock();
		await file(dock, "a");
		const b = await file(dock, "b");
		await step(() => dock.split(b));

		mounts = 0;
		// Outermost, as the app's entry has it: nested under providers it replays no effect here.
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await step(() =>
			root.render(
				<StrictMode>
					<Probe />
					{ui(dock)}
				</StrictMode>,
			),
		);
		await step(() => dock.resize(1200, 800));

		expect(mounts).toBe(2);
		expect(drawn({ container } as App, dock)).toEqual([["N-a"], ["N-b"]]);
		expect(dock.view().split).toBe(true);
		expect(dock.view().shown).toEqual([b, dock.view().tabs[0]?.id]);

		await act(async () => root.unmount());
		container.remove();
	});
});

describe("PanelDock: a drag", () => {
	it.each([
		["on", true, false],
		["off", false, true],
	])(
		"with movable tabs %s, the library's own drag is disabled: %#",
		async (_, movable, disabled) => {
			const dock = makeDock("thread-1", movable);
			const attach = dock.attach;
			let library: unknown;
			dock.attach = (api) => {
				library = api;
				return attach(api);
			};
			await draw(dock);
			const { component } = library as {
				component: { options: { disableDnd?: boolean } };
			};
			expect(component.options.disableDnd).toBe(disabled);
		},
	);

	// happy-dom gives a drag no geometry, so the library's own drop-preview event is fired.
	it.each([
		["top", true],
		["bottom", true],
		["left", false],
		["right", false],
		["center", false],
	])("over a group's %s is refused: %s", async (position, refused) => {
		const dock = makeDock();
		const attach = dock.attach;
		let library: unknown;
		dock.attach = (api) => {
			library = api;
			return attach(api);
		};
		await draw(dock);
		await file(dock, "a");

		const preventDefault = vi.fn();
		const { component } = library as {
			component: { _onWillShowOverlay: { fire: (e: unknown) => void } };
		};
		await step(() =>
			component._onWillShowOverlay.fire({ position, preventDefault }),
		);
		expect(preventDefault.mock.calls.length).toBe(refused ? 1 : 0);
	});
});

describe("PanelDock: focus for an opened tab", () => {
	it("gives the body focus once it can take it, once per opened tab", async () => {
		const dock = makeDock();
		const app = await draw(dock);
		const a = await file(dock, "a");
		const b = await file(dock, "b");

		// The library keeps a new body hidden for a while: its first focus() calls do nothing.
		let refusals = 3;
		const took: string[] = [];
		const focus = HTMLElement.prototype.focus;
		vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
			this: HTMLElement,
			options?: FocusOptions,
		) {
			if (this.dataset.testid !== "panel-body")
				return focus.call(this, options);
			if (refusals > 0) {
				refusals -= 1;
				return;
			}
			took.push(this.textContent ?? "");
			focus.call(this, options);
		});
		const open = async (id: string) => {
			await app.rerender(ui(dock, { focus: { id } }));
			await step(() => new Promise((r) => setTimeout(r, 0)));
			await step(() => {});
		};

		await open(b);
		expect(refusals).toBe(0);
		expect(document.activeElement?.textContent).toBe("body of N-b");
		expect(took).toEqual(["body of N-b"]);

		// Hidden and shown again, it does not take focus a second time.
		(document.activeElement as HTMLElement).blur();
		await step(() => dock.show(a));
		await step(() => dock.show(b));
		expect(took).toEqual(["body of N-b"]);
		expect(document.activeElement).toBe(document.body);

		await step(() => dock.show(a));
		await open(a);
		expect(document.activeElement?.textContent).toBe("body of N-a");
		expect(took).toEqual(["body of N-b", "body of N-a"]);
	});
});

describe("roomFor", () => {
	const { width: w, height: h } = GROUP_MIN;
	const leaf = (size = 1): DockNode => ({ size, tabs: ["t"], shown: "t" });
	const split = (...of: DockNode[]): DockNode => ({ size: 1, split: of });

	it.each([
		["one group at the least size", leaf(), true, w, h, true],
		["one group a pixel too narrow", leaf(), true, w - 1, h, false],
		["one group a pixel too low", leaf(), true, w, h - 1, false],
		["two side by side", split(leaf(), leaf()), true, 2 * w, h, true],
		[
			"two side by side, a pixel short",
			split(leaf(), leaf()),
			true,
			2 * w - 1,
			h,
			false,
		],
		["two stacked", split(leaf(), leaf()), false, w, 2 * h, true],
		[
			"two stacked, a pixel short",
			split(leaf(), leaf()),
			false,
			w,
			2 * h - 1,
			false,
		],
		[
			"a quarter share at the least width",
			split(leaf(1), leaf(3)),
			true,
			4 * w,
			h,
			true,
		],
		[
			"a quarter share a pixel under",
			split(leaf(1), leaf(3)),
			true,
			4 * w - 1,
			h,
			false,
		],
		[
			"a split inside a split",
			split(leaf(), split(leaf(), leaf())),
			true,
			2 * w,
			2 * h,
			true,
		],
		[
			"a split inside a split, too low",
			split(leaf(), split(leaf(), leaf())),
			true,
			2 * w,
			2 * h - 1,
			false,
		],
		[
			"a split inside a split, too narrow",
			split(leaf(), split(leaf(), leaf())),
			true,
			2 * w - 1,
			2 * h,
			false,
		],
	])("%s", (_, node, across, width, height, fits) => {
		expect(roomFor(node, across, width, height)).toBe(fits);
	});
});
