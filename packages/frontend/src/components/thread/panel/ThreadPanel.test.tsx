// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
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
import { type ApiMap, renderWithApp } from "@/test/render";
import type { PullRequestView } from "./PullRequests";
import type { FaceFacts } from "./panel-face";
import { type PanelSearch, panelSearchOf } from "./panel-model";
import { ThreadPanel } from "./ThreadPanel";
import { type Panel, usePanel } from "./use-panel";
import { useThreadPanes } from "./use-thread-panes";

// The shell is not drawn: say the panel sits beside the thread.
vi.mock("@/components/shell/PanelShell", () => ({
	useRightPanelWidth: () => ({
		can: true,
		wide: false,
		full: false,
		floating: false,
		setWide: () => {},
		setFull: () => {},
	}),
}));
vi.mock("@/components/shell/LayoutToggles", () => ({
	LayoutToggles: () => null,
}));

beforeEach(() => {
	localStorage.clear();
	// The toast list's corner, which the app's root draws.
	const slot = document.createElement("div");
	slot.id = "toast-slot";
	document.body.appendChild(slot);
	for (const [prop, px] of [
		["offsetWidth", 1200],
		["offsetHeight", 800],
		["clientWidth", 1200],
		["clientHeight", 800],
	] as const)
		vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(px);
	return () => {
		vi.restoreAllMocks();
		slot.remove();
	};
});

const WORKSPACE = {
	layout: "single",
	repos: [{ name: "repo", head: "abc" }],
} as unknown as RunWorkspace;

const API: ApiMap = {
	"terminal.availability": { available: true },
	"investigations.getTree": {
		state: "ok",
		entries: [{ path: "src/" }, { path: "src/a.ts" }, { path: "src/b.ts" }],
	},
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
}
let pageNow: PageOptions & {
	panel?: Panel;
	left: string[];
} = { left: [] };

function Page() {
	const search = useSearch({ strict: false }) as PanelSearch;
	const held = pageNow;
	const panel = usePanel({ threadId: "t1", search, glances: () => true });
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
			threadId="t1"
			panel={{
				...panel,
				leave: () => {
					held.left.push("leave");
					return held.leaves ?? false;
				},
			}}
			facts={{ ...(held.facts ?? NO_FACTS), subject: held.subject ?? null }}
			workspace={code ? WORKSPACE : null}
			tools={panes.tools}
			totals={null}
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
		type: (text: string) =>
			step(() => {
				const input = one<HTMLInputElement>(
					'[data-testid="panel-empty"] [data-testid="panel-open-search"]',
				);
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, text);
				input.dispatchEvent(new Event("input", { bubbles: true }));
			}),
	};
}

type Mounted = Awaited<ReturnType<typeof mount>>;
/** The ids of the rows the empty panel lists. */
const listed = (page: Mounted) =>
	page
		.all('[data-testid="panel-empty"] [role="option"]')
		.map((el) => el.dataset.testid?.replace("panel-open-", ""));

const OFFERED = [
	"browser",
	"terminal",
	"changes",
	"files",
	"pull-requests",
	"sub-agents",
	"details",
];

describe("ThreadPanel: the empty panel", () => {
	it("lists every offered type, without the kind tab on a thread with no subject", async () => {
		const page = await mount();
		expect(listed(page)).toEqual(OFFERED);
	});

	it("lists the kind tab after them on a thread with a subject", async () => {
		const page = await mount({ subject: "Project" });
		expect(listed(page)).toEqual([...OFFERED, "kind"]);
	});

	it("names an unavailable type with its reason, and picking it does nothing", async () => {
		const page = await mount({ worktree: false });
		const row = '[data-testid="panel-open-changes"]';
		// An option is named by its content, less what is hidden from a screen reader.
		const named = page.one(row).cloneNode(true) as HTMLElement;
		for (const hidden of named.querySelectorAll('[aria-hidden="true"]'))
			hidden.remove();
		expect(page.one(row).getAttribute("role")).toBe("option");
		expect(page.one(row).getAttribute("aria-label")).toBe(null);
		expect(page.one(row).getAttribute("aria-labelledby")).toBe(null);
		expect(named.textContent).toBe("ChangesThis thread has no code worktree.");
		await page.click(row);
		expect(page.view().tabs).toEqual([]);
		expect(page.search()).toEqual({ panel: "new" });
	});

	it("filters by name as the person types, and says No match when nothing fits", async () => {
		const page = await mount({ worktree: false });
		await page.type("brow");
		expect(listed(page)).toEqual(["browser"]);
		await page.type("zzz");
		expect(listed(page)).toEqual([]);
		expect(
			page
				.all('[data-testid="panel-empty"] [role="status"]')
				.map((e) => e.textContent),
		).toEqual(["No match"]);
	});

	it("finds a file in the worktree by path and line, and opens it at that line", async () => {
		const page = await mount();
		await page.type("src/a.ts:42");
		await step();
		expect(listed(page)).toEqual(["file:repo:src/a.ts"]);
		await page.click('[data-testid="panel-open-file:repo:src/a.ts"]');
		expect(page.search()).toEqual({
			panel: "files",
			path: "repo:src/a.ts",
			line: 42,
		});
		expect(page.view().tabs.map((t) => [t.type, t.key])).toEqual([
			["file", "repo:src/a.ts"],
		]);
		expect(page.tabs()).toEqual(["a.ts"]);
	});
});

describe("ThreadPanel: a tab's menu", () => {
	/** Four tabs, in the order Browser, Changes, Files, Details. */
	async function four() {
		const page = await mount();
		await page.show({ panel: "browser" });
		await page.show({ panel: "changes" });
		await page.show({ panel: "files" });
		await page.show({ panel: "thread" });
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
	const notice = (page: Mounted) =>
		page
			.all("li")
			.filter((el) => /^Closed \d+ tabs/.test(el.textContent ?? ""))
			.map((el) => el.textContent);
	const ALL = ["Browser", "Changes", "Files", "Details"];

	it("offers Split right and no Split below", async () => {
		const page = await four();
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
				.filter((t) => t?.startsWith("Split")),
		).toEqual(["Split right"]);
	});

	it("shows no notice when it closes one tab", async () => {
		const page = await four();
		await choose(page, "changes", "Close");
		expect(page.tabs()).toEqual(["Browser", "Files", "Details"]);
		expect(notice(page)).toEqual([]);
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
			expect(notice(page)).toEqual([`Closed ${count} tabsUndo`]);

			const undo = page.all("button").find((b) => b.textContent === "Undo");
			if (!undo) throw new Error("no Undo");
			await step(() => undo.click());
			expect(page.tabs()).toEqual(ALL);
		},
	);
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
			{ panel: "thread", section: "pull-requests:p1" },
			{ from: "plus" },
		);
		await page.show(
			{ panel: "thread", section: "sub-agent:s1" },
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

describe("ThreadPanel: a thread about a schedule or a project", () => {
	it.each(["Project", "Runs"])(
		"offers the %s tab, and an old ?panel=kind address opens it",
		async (subject) => {
			const page = await mount({ subject, url: "/t?panel=kind" });
			expect(page.view().tabs.map((t) => t.type)).toEqual(["kind"]);
			expect(page.tabs()).toEqual([subject]);
			expect(page.one('[data-testid="panel-body"]').textContent).toBe(
				"kind body",
			);
			await page.click('[data-testid="panel-tab-close"]');
			await page.show({ panel: "new" });
			expect(page.one('[data-testid="panel-open-kind"]').textContent).toBe(
				`${subject}What this thread is about`,
			);
		},
	);
});
