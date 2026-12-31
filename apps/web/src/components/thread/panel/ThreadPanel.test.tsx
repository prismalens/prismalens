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
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastLayer } from "@/components/ui/toast-layer";
import { runAppCommand } from "@/lib/app-commands";
import { toaster } from "@/lib/toast";
import { type ApiMap, renderWithApp } from "@/test/render";
import type { PullRequestView } from "./PullRequests";
import type { FaceFacts } from "./panel-face";
import { type PanelSearch, panelSearchOf } from "./panel-model";
import { ThreadPanel } from "./ThreadPanel";
import { type Panel, usePanel } from "./use-panel";
import { useThreadPanes } from "./use-thread-panes";

const setWide = vi.hoisted(() => vi.fn());
// The shell is not drawn: say the panel sits beside the thread.
vi.mock("@/components/shell/PanelShell", () => ({
	useRightPanelWidth: () => ({
		can: true,
		wide: false,
		full: false,
		floating: false,
		setWide,
		setFull: () => {},
	}),
}));
vi.mock("@/components/shell/LayoutToggles", () => ({
	LayoutToggles: () => null,
}));

/** The words of every notice on screen, by part. */
const slot = (part: "title" | "description") =>
	[
		...document.querySelectorAll(
			`[data-float="toast"] [data-slot="toast-${part}"]`,
		),
	].map((el) => el.textContent);

beforeEach(() => {
	localStorage.clear();
	for (const [prop, px] of [
		["offsetWidth", 1200],
		["offsetHeight", 800],
		["clientWidth", 1200],
		["clientHeight", 800],
	] as const)
		vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(px);
	return () => {
		toaster.dismiss();
		vi.restoreAllMocks();
	};
});

const API: ApiMap = {
	"terminal.availability": { available: true },
};

const FACTS: FaceFacts = {
	prs: [
		{
			id: "p1",
			number: 331,
			title: "Roll the pool back",
			repo: "repo",
			tone: "failing",
			checks: { passing: 0, failing: 0, running: 0, skipped: 0 },
		} as unknown as PullRequestView,
	],
	subagents: [
		{ sessionId: "s1", title: "Read the pool settings", state: "running" },
	],
	subject: null,
};
const NO_FACTS: FaceFacts = { prs: [], subagents: [], subject: null };

interface PageOptions {
	facts?: FaceFacts;
	subject?: string | null;
	/** False for a thread with no code worktree. */
	worktree?: boolean;
	phone?: boolean;
	leaves?: boolean;
	/** The person turned on moving and splitting tabs. */
	movable?: boolean;
}
let pageNow: PageOptions & {
	panel?: Panel;
	left: string[];
} = { left: [] };

function Page() {
	const search = useSearch({ strict: false }) as PanelSearch;
	const held = pageNow;
	const panel = usePanel({
		threadId: "t1",
		search,
		glances: () => true,
		movable: () => pageNow.movable ?? false,
	});
	const code = held.worktree ?? true;
	const panes = useThreadPanes({
		subject: held.subject ?? null,
		workspace: code,
		folder: code,
		show: panel.show,
	});
	held.panel = panel;
	if (!panel.open) return <p data-testid="closed">closed</p>;
	return (
		<ThreadPanel
			panel={{
				...panel,
				leave: () => {
					held.left.push("leave");
					return held.leaves ?? false;
				},
			}}
			facts={{ ...(held.facts ?? NO_FACTS), subject: held.subject ?? null }}
			tools={panes.tools}
			onOpenTool={panes.open}
			body={(t) => (
				<div>
					<p>{t.type} body</p>
					<input data-testid={`field-${t.type}`} />
				</div>
			)}
			phone={held.phone ?? false}
			linkOf={() => "https://example.test/link"}
			onLeave={() => held.left.push("onLeave")}
		/>
	);
}

async function step(run: () => unknown = () => {}) {
	await act(async () => {
		run();
		await new Promise((r) => setTimeout(r, 30));
	});
}

async function mount({ url, ...options }: PageOptions & { url?: string } = {}) {
	const held: typeof pageNow = { ...options, left: [] };
	pageNow = held;
	const root = createRootRoute();
	const route = createRoute({
		getParentRoute: () => root,
		path: "/t",
		validateSearch: panelSearchOf,
		component: Page,
	});
	const router = createRouter({
		routeTree: root.addChildren([route]),
		history: createMemoryHistory({
			initialEntries: [url ?? "/t?panel=new"],
		}),
	});
	await act(async () => {
		await router.load();
	});
	const app = await renderWithApp(
		<>
			<RouterProvider router={router} />
			<ToastLayer />
		</>,
		{ api: API },
	);
	await step();
	const panel = () => {
		if (!held.panel) throw new Error("the page did not mount");
		return held.panel;
	};
	const view = () => panel().dock.view();
	const one = <T extends Element = HTMLElement>(selector: string) => {
		const el = document.body.querySelector<T & Element>(selector);
		if (!el) throw new Error(`nothing matches ${selector}`);
		return el as T;
	};
	return {
		app,
		held,
		panel,
		view,
		one,
		all: (selector: string) => [
			...document.body.querySelectorAll<HTMLElement>(selector),
		],
		search: () => router.state.location.search as PanelSearch,
		show: (search: PanelSearch, how?: Parameters<Panel["show"]>[1]) =>
			step(() => panel().show(search, how)),
		click: (selector: string) => step(() => one(selector).click()),
		/** The accessible names of the drawn tabs, in row order. */
		tabs: () =>
			[...app.container.querySelectorAll('[role="tab"]')].map((el) =>
				el.getAttribute("aria-label"),
			),
	};
}

type Mounted = Awaited<ReturnType<typeof mount>>;
/** The ids of the rows the empty panel lists. */
const listed = (page: Mounted) =>
	page
		.all('[data-testid="panel-empty"] button')
		.map((el) => el.dataset.testid?.replace("panel-open-", ""));

const OFFERED = [
	"paneBrowser",
	"terminal",
	"paneChanges",
	"paneFiles",
	"panePulls",
	"paneSubagents",
];

describe("ThreadPanel: the empty panel", () => {
	it.each([null, "Project"])(
		"lists the six offered types and no kind row on a thread about %s",
		async (subject) => {
			const page = await mount({ subject });
			expect(listed(page)).toEqual(OFFERED);
		},
	);

	it("lists each row by name and key, with no count, on a thread with a failing pull request and a working sub-agent", async () => {
		const page = await mount({ facts: FACTS });
		expect(
			page
				.all('[data-testid="panel-empty"] button')
				.map((el) => el.textContent),
		).toEqual([
			"BrowserAlt+4",
			"TerminalCtrl+`",
			"ChangesAlt+2",
			"FilesAlt+3",
			"Pull requestsAlt+1",
			"Sub-agentsAlt+5",
		]);
	});

	it("opens the type of a pressed row", async () => {
		const page = await mount();
		await page.click('[data-testid="panel-open-paneFiles"]');
		expect(page.view().tabs.map((t) => t.type)).toEqual(["files"]);
		expect(page.search()).toEqual({ panel: "files" });
	});

	it("keeps an unavailable row shut and says why in a toast", async () => {
		const page = await mount({ worktree: false });
		const row = '[data-testid="panel-open-paneChanges"]';
		expect(page.one(row).getAttribute("aria-disabled")).toBe("true");
		expect(
			page.one('[data-testid="panel-open-paneChanges-why"]').textContent,
		).toBe("No code here");
		await page.click(row);
		expect(page.view().tabs).toEqual([]);
		expect(page.search()).toEqual({ panel: "new" });
		expect([slot("title"), slot("description")]).toEqual([
			["This thread has no code worktree."],
			["Start a thread from a project to get one."],
		]);
	});
});

describe("ThreadPanel: the + menu", () => {
	const items = (page: Mounted) =>
		page.all('[role="menuitem"]').map((el) => el.dataset.testid);
	const SIX = [
		"menu-paneBrowser",
		"menu-terminal",
		"menu-paneChanges",
		"menu-paneFiles",
		"menu-panePulls",
		"menu-paneSubagents",
	];
	const press = (page: Mounted, type: "pointerdown" | "contextmenu") =>
		step(async () => {
			page
				.one('[data-testid="panel-plus"]')
				.dispatchEvent(
					type === "pointerdown"
						? new PointerEvent(type, { bubbles: true, button: 0 })
						: new MouseEvent(type, { bubbles: true, cancelable: true }),
				);
			await vi.dynamicImportSettled();
		});

	it("lists each row by name and key, with no count and no Details", async () => {
		const page = await mount({ facts: FACTS });
		await page.show({ panel: "browser" });
		await press(page, "pointerdown");
		expect(page.all('[role="menuitem"]').map((el) => el.textContent)).toEqual([
			"BrowserAlt+4",
			"TerminalCtrl+`",
			"ChangesAlt+2",
			"FilesAlt+3",
			"Pull requestsAlt+1",
			"Sub-agentsAlt+5",
		]);
	});

	it("lists the six types, and those with no code say so", async () => {
		const page = await mount({ worktree: false });
		await page.show({ panel: "browser" });
		await press(page, "pointerdown");
		expect(items(page)).toEqual(SIX);
		expect(page.one('[data-testid="menu-paneChanges-why"]').textContent).toBe(
			"No code here",
		);
		expect(page.one('[data-testid="menu-paneFiles-why"]').textContent).toBe(
			"No code here",
		);
	});

	it.each([
		["pointerdown", "leaves Reopen closed tab out of the menu", SIX],
		[
			"contextmenu",
			"offers Reopen closed tab on a right-click",
			[...SIX, "menu-reopenTab"],
		],
	] as const)("%s after a closed tab %s", async (type, _, expected) => {
		const page = await mount({ movable: true });
		await page.show({ panel: "browser" });
		await page.show({ panel: "files" });
		await page.click('[data-testid="panel-tab-close"]');
		await press(page, type);
		expect(items(page)).toEqual(expected);
	});
});

describe("ThreadPanel: a tab's menu", () => {
	/** Four tabs, in the order Browser, Changes, Files, Pull requests. */
	async function four(movable = false) {
		const page = await mount({ movable });
		await page.show({ panel: "browser" });
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		await page.show({ panel: "pull-requests" });
		return page;
	}
	const choose = async (page: Mounted, type: string, label: string) => {
		await step(() =>
			page
				.one(`[data-testid="panel-tab-${type}"]`)
				.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				),
		);
		const item = page
			.all('[role="menuitem"]')
			.find((el) => el.textContent?.startsWith(label));
		if (!item) throw new Error(`no menu row ${label}`);
		await step(() => item.click());
	};
	const ALL = ["Browser", "Changes", "Files", "Pull requests"];

	it.each([
		[
			"Split right and Reopen closed tab",
			"on",
			["Split right", "Reopen closed tab"],
		],
		["neither a split nor a reopen", "off", []],
	])("offers %s with movable tabs %s", async (_, movable, offered) => {
		const page = await four(movable === "on");
		await choose(page, "pull-requests", "Close");
		await step(() =>
			page
				.one('[data-testid="panel-tab-changes"]')
				.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				),
		);
		expect(
			page
				.all('[role="menuitem"]')
				.map((el) => el.textContent)
				.filter((t) => /^(Split|Reopen)/.test(t ?? "")),
		).toEqual(offered);
	});

	it("widens the panel when a tab is split off", async () => {
		const page = await mount({ movable: true });
		await page.show({ panel: "browser" });
		await page.show({ panel: "files" });
		setWide.mockClear();
		await choose(page, "files", "Split right");
		expect(setWide.mock.calls).toEqual([[true]]);
	});

	it("shows no notice when it closes one tab", async () => {
		const page = await four();
		await choose(page, "changes", "Close");
		expect(page.tabs()).toEqual(["Browser", "Files", "Pull requests"]);
		expect(slot("title")).toEqual([]);
	});

	it.each([
		["Close others", "changes", ["Changes"], 3],
		["Close to the right", "changes", ["Browser", "Changes"], 2],
		["Close all", "changes", [], 4],
	])(
		"%s closes exactly those tabs, and Undo brings exactly them back",
		async (label, type, left, count) => {
			const page = await four();
			expect(page.tabs()).toEqual(ALL);
			await choose(page, type, label);
			expect(page.tabs()).toEqual(left);
			expect(slot("title")).toEqual([`Closed ${count} tabs`]);

			const undo = page.all("button").find((b) => b.textContent === "Undo");
			if (!undo) throw new Error("no Undo");
			await step(() => undo.click());
			expect(page.tabs()).toEqual(ALL);
		},
	);
});

describe("ThreadPanel: tab commands", () => {
	const STEPS = ["closeTab", "nextTab", "previousTab"] as const;
	it("runs none of them with movable tabs off", async () => {
		const page = await mount();
		await page.show({ panel: "browser" });
		await page.show({ panel: "files" });
		const before = page.view();
		let ran: boolean[] = [];
		await step(() => {
			ran = STEPS.map(runAppCommand);
		});
		expect(ran).toEqual([false, false, false]);
		expect(page.view()).toBe(before);
	});

	it("closes the shown tab and steps to the next with movable tabs on", async () => {
		const page = await mount({ movable: true });
		await page.show({ panel: "browser" });
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		const shown = () =>
			page.view().tabs.find((t) => t.id === page.view().active)?.type;
		await step(() => runAppCommand("nextTab"));
		expect(shown()).toBe("browser");
		await step(() => runAppCommand("previousTab"));
		expect(shown()).toBe("files");
		await step(() => runAppCommand("closeTab"));
		expect(page.tabs()).toEqual(["Browser", "Changes"]);
	});
});

describe("ThreadPanel: Escape", () => {
	const pressEscape = (el: Element) =>
		step(() =>
			el.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			),
		);

	it("leaves a field inside a tab and closes nothing", async () => {
		const page = await mount();
		await page.show({ panel: "changes" });
		const field = page.one<HTMLInputElement>('[data-testid="field-changes"]');
		await step(() => field.focus());
		expect(document.activeElement).toBe(field);

		await pressEscape(field);
		expect(document.activeElement).toBe(page.one('[data-testid="panel-body"]'));
		expect(page.held.left).toEqual([]);
		expect(page.tabs()).toEqual(["Changes"]);
		expect(page.search()).toEqual({ panel: "changes" });
	});

	it.each([
		[
			"calls leave, then onLeave when leave has nowhere to go",
			false,
			["leave", "onLeave"],
		],
		["calls only leave when it goes back", true, ["leave"]],
	])("outside a field %s", async (_, leaves, calls) => {
		const page = await mount({ leaves });
		await page.show({ panel: "changes" });
		await pressEscape(page.one('[data-testid="panel-body"]'));
		expect(page.held.left).toEqual(calls);
		expect(page.tabs()).toEqual(["Changes"]);
	});
});

describe("ThreadPanel: a phone", () => {
	it("names the shown tab and the count, and lists, shows and closes tabs", async () => {
		const page = await mount({ phone: true });
		await page.show({ panel: "browser" });
		await page.show({ panel: "changes" });
		const button = '[data-testid="panel-tab-list"]';
		expect(page.one(button).getAttribute("aria-label")).toBe(
			"Changes, 2 open tabs",
		);
		const rows = () =>
			page.all('[data-testid="panel-tab-list-row"]').map((e) => e.textContent);

		await page.click(button);
		expect(rows()).toEqual(["Browser", "Changes"]);
		await page.click('[data-testid="panel-tab-list-row"]');
		expect(page.search()).toEqual({ panel: "browser" });
		expect(page.one(button).getAttribute("aria-label")).toBe(
			"Browser, 2 open tabs",
		);

		await page.click(button);
		// The list's own button, not the × on a drawn tab.
		await page.click('li button[aria-label="Close Changes"]');
		expect(rows()).toEqual(["Browser"]);
		expect(page.one(button).getAttribute("aria-label")).toBe(
			"Browser, 1 open tab",
		);
	});
});

describe("ThreadPanel: tab names", () => {
	it("names a pull request, a sub-agent and a file", async () => {
		const page = await mount({ facts: FACTS });
		await page.show(
			{ panel: "pull-requests", section: "pull-requests:p1" },
			{ from: "plus" },
		);
		await page.show(
			{ panel: "sub-agents", section: "sub-agent:s1" },
			{ from: "plus" },
		);
		await page.show({ panel: "files", path: "repo:src/deep/pool.ts" });
		expect(page.tabs()).toEqual([
			"#331, Failing",
			"Read the pool settings, Working",
			"pool.ts",
		]);
	});
});

describe("ThreadPanel: a thread about a project", () => {
	it("opens the Project tab at ?panel=kind, and draws no row for it", async () => {
		const page = await mount({ subject: "Project", url: "/t?panel=kind" });
		expect(page.view().tabs.map((t) => t.type)).toEqual(["kind"]);
		expect(page.tabs()).toEqual(["Project"]);
		expect(page.one('[data-testid="panel-body"]').textContent).toBe(
			"kind body",
		);
		await page.click('[data-testid="panel-tab-close"]');
		await page.show({ panel: "new" });
		expect(listed(page)).toEqual(OFFERED);
	});
});
