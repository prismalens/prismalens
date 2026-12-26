// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCtx } from "@/components/shell/app.actions";
// The bindings the rows show are registered by this module.
import "@/lib/shortcuts";
import { resetFeedback, sendFeedbackTo } from "@/lib/feedback";
import { renderWithApp } from "@/test/render";
import { type OpenRow, PanelEmpty, PanelPlus } from "./PanelOpen";

beforeEach(() => {
	said.length = 0;
	sendFeedbackTo(({ title, description }) => {
		said.push({ title, description });
		return { id: "1", dismiss: () => {}, update: () => {} };
	});
});

const OFF = {
	why: "This thread has no code worktree.",
	next: "Start a thread from a project to get one.",
	short: "No code here",
};

function rows() {
	const run = { changes: vi.fn(), files: vi.fn(), browser: vi.fn() };
	const list: OpenRow[] = [
		{
			id: "changes",
			action: "app.paneChanges",
			name: "Changes",
			state: {
				count: "+7 −2",
				said: "7 lines added, 2 removed",
			},
			run: run.changes,
		},
		{
			id: "files",
			action: "app.paneFiles",
			name: "Files",
			state: { count: 9, said: "9 new" },
			unavailable: OFF,
			run: run.files,
		},
		{
			id: "browser",
			action: "app.paneBrowser",
			name: "Browser",
			state: {
				mark: <i data-testid="mark" />,
				count: 2,
				said: "2 failed",
				tone: "text-danger",
			},
			run: run.browser,
		},
	];
	return { list, run };
}

const find = (testId: string) => {
	const el = document.body.querySelector<HTMLElement>(
		`[data-testid="${testId}"]`,
	);
	if (!el) throw new Error(`nothing matches ${testId}`);
	return el;
};
const said: unknown[] = [];
afterEach(resetFeedback);
const has = (testId: string) =>
	document.body.querySelector(`[data-testid="${testId}"]`) !== null;
const load = () =>
	act(async () => {
		await vi.dynamicImportSettled();
	});
const listRows = () => [
	...find("panel-empty").querySelectorAll<HTMLButtonElement>("button"),
];
/** What a row says, wherever it is drawn: name, state, reason, keys, and whether it is off. */
const shown = (el: HTMLElement) => [
	el.querySelector('[data-slot="name"]')?.textContent,
	el.querySelector(".sr-only")?.textContent ?? null,
	el.querySelector('[data-testid$="-why"]')?.textContent ?? null,
	el.querySelector("kbd")?.textContent ?? null,
	el.getAttribute("aria-keyshortcuts"),
	el.getAttribute("aria-disabled"),
];

async function page(facts: AppCtx["facts"] = CAN) {
	const made = rows();
	await renderWithApp(
		<>
			<PanelEmpty ctx={{ facts } as AppCtx} rows={made.list} />
		</>,
	);
	await load();
	return made;
}

const key = (name: string) =>
	act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", { key: name, bubbles: true }),
		);
		// The toolbar moves focus on the next tick.
		await new Promise((r) => setTimeout(r, 10));
	});

describe("PanelEmpty", () => {
	it("lists the rows in the registered order in a vertical toolbar named Open a tab", async () => {
		await page();
		const bar = find("panel-empty").querySelector('[role="toolbar"]');
		expect(bar?.getAttribute("aria-label")).toBe("Open a tab");
		expect(bar?.getAttribute("aria-orientation")).toBe("vertical");
		expect(listRows().map((el) => el.dataset.testid)).toEqual([
			"panel-open-paneBrowser",
			"panel-open-paneChanges",
			"panel-open-paneFiles",
		]);
	});

	it("draws a state's mark, count and tone on its row, and reads only its words", async () => {
		await page();
		const said = find("panel-open-paneChanges").querySelector(".sr-only");
		const drawn = said?.previousElementSibling;
		expect(said?.textContent).toBe("7 lines added, 2 removed");
		expect(drawn?.textContent).toBe("+7 −2");
		expect(drawn?.getAttribute("aria-hidden")).toBe("true");
		expect(drawn?.classList.contains("text-text-2")).toBe(true);
		const loud = find("panel-open-paneBrowser").querySelector(
			".sr-only",
		)?.previousElementSibling;
		expect(loud?.classList.contains("text-danger")).toBe(true);
		expect(loud?.classList.contains("text-text-2")).toBe(false);
		expect(loud?.querySelector('[data-testid="mark"]')).not.toBeNull();
	});

	it("runs a pressed row and tells its keys", async () => {
		const { run } = await page();
		const row = find("panel-open-paneBrowser");
		expect(row.tagName).toBe("BUTTON");
		expect(row.getAttribute("aria-disabled")).toBe(null);
		expect(row.getAttribute("aria-keyshortcuts")).toBe("Alt+4");
		expect(find("panel-open-paneBrowser-keys").textContent).toBe("Alt+4");
		await act(async () => row.click());
		expect(run.browser.mock.calls.length).toBe(1);
		expect(run.changes.mock.calls.length).toBe(0);
	});

	it("shows why on an unavailable row, with no state or keys, and pressing it only says what to do", async () => {
		const { run } = await page();
		const row = find("panel-open-paneFiles") as HTMLButtonElement;
		expect(row.getAttribute("aria-disabled")).toBe("true");
		expect(row.disabled).toBe(false);
		expect(find("panel-open-paneFiles-why").textContent).toBe("No code here");
		expect(has("panel-open-paneFiles-keys")).toBe(false);
		expect(row.querySelector(".sr-only")).toBe(null);
		expect(said).toEqual([]);
		await act(async () => row.click());
		expect(run.files.mock.calls.length).toBe(0);
		expect(said).toEqual([{ title: OFF.why, description: OFF.next }]);
	});

	it("is one Tab stop, and Up and Down move between its rows, the unavailable one too", async () => {
		await page();
		const stops = () =>
			[find("panel-empty"), ...find("panel-empty").querySelectorAll("*")]
				.filter((el) => el.getAttribute("tabindex") === "0")
				.map((el) => el.getAttribute("data-testid") ?? el.getAttribute("role"));
		const at = () => (document.activeElement as HTMLElement).dataset.testid;
		expect(stops()).toEqual(["toolbar"]);
		await act(async () => find("panel-open-paneBrowser").focus());
		expect(stops()).toContain("panel-open-paneBrowser");
		await key("ArrowDown");
		expect(at()).toBe("panel-open-paneChanges");
		await key("ArrowDown");
		expect(at()).toBe("panel-open-paneFiles");
		expect(listRows().map((el) => el.getAttribute("tabindex"))).toEqual([
			"-1",
			"-1",
			"0",
		]);
		await key("ArrowUp");
		expect(at()).toBe("panel-open-paneChanges");
	});
});

const SIX = [
	["app.paneBrowser", "Browser"],
	["app.terminal", "Terminal"],
	["app.paneChanges", "Changes"],
	["app.paneFiles", "Files"],
	["app.panePulls", "Pull requests"],
	["app.paneSubagents", "Sub-agents"],
] as const;

describe("the list and the + menu", () => {
	it("say the same names, states, reasons and keys in the same order", async () => {
		const list: OpenRow[] = [...SIX].reverse().map(([action, name]) => ({
			id: name,
			action,
			name,
			...(name === "Changes"
				? { state: { count: 7, said: "7 lines added, 0 removed" } }
				: {}),
			...(name === "Files" ? { unavailable: OFF } : {}),
			run: () => {},
		}));
		const ctx = {
			facts: {
				is: {
					paneBrowser: true,
					terminal: true,
					paneChanges: true,
					panePulls: true,
					paneSubagents: true,
				},
			},
		} as AppCtx;
		await renderWithApp(
			<>
				<PanelEmpty ctx={ctx} rows={list} />
				<PanelPlus ctx={ctx} rows={list} open onOpenChange={() => {}} />
			</>,
		);
		await load();
		const expected = [
			["Browser", null, null, "Alt+4", "Alt+4", null],
			["Terminal", null, null, "Ctrl+`", "Ctrl+`", null],
			["Changes", "7 lines added, 0 removed", null, "Alt+2", "Alt+2", null],
			["Files", null, "No code here", null, null, "true"],
			["Pull requests", null, null, "Alt+1", "Alt+1", null],
			["Sub-agents", null, null, "Alt+5", "Alt+5", null],
		];
		const keysOff = (r: unknown[]) =>
			r[0] === "Files" ? [...r.slice(0, 4), null, r[5]] : r;
		expect(listRows().map(shown).map(keysOff)).toEqual(expected);
		expect(items().map(shown)).toEqual(listRows().map(shown));
	});
});

/** The facts of the types that can open here; an unavailable one has none. */
const CAN = { is: { paneBrowser: true, paneChanges: true } };

async function menu(list?: OpenRow[], facts: AppCtx["facts"] = CAN) {
	const made = rows();
	await renderWithApp(
		<>
			<PanelPlus
				ctx={{ facts } as AppCtx}
				rows={list ?? made.list}
				open
				onOpenChange={() => {}}
			/>
		</>,
	);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	return made;
}

const items = () => [
	...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];
const ids = () => items().map((el) => el.dataset.testid);

describe("PanelPlus", () => {
	it("lists the six types in the registered order, whatever order the rows come in", async () => {
		const six = [
			["app.paneSubagents", "Sub-agents"],
			["app.panePulls", "Pull requests"],
			["app.paneFiles", "Files"],
			["app.paneChanges", "Changes"],
			["app.terminal", "Terminal"],
			["app.paneBrowser", "Browser"],
		] as const;
		await menu(
			six.map(([action, name]) => ({
				id: name,
				action,
				name,
				run: () => {},
			})),
			{
				is: {
					paneBrowser: true,
					terminal: true,
					paneChanges: true,
					paneFiles: true,
					panePulls: true,
					paneSubagents: true,
				},
			},
		);
		expect(ids()).toEqual([
			"menu-paneBrowser",
			"menu-terminal",
			"menu-paneChanges",
			"menu-paneFiles",
			"menu-panePulls",
			"menu-paneSubagents",
		]);
		expect(
			items().map((el) => el.querySelector('[data-slot="name"]')?.textContent),
		).toEqual([
			"Browser",
			"Terminal",
			"Changes",
			"Files",
			"Pull requests",
			"Sub-agents",
		]);
	});

	it("lists the rows as a menu, with each available row's state read out", async () => {
		await menu();
		expect(ids()).toEqual([
			"menu-paneBrowser",
			"menu-paneChanges",
			"menu-paneFiles",
		]);
		expect(
			find("menu-paneChanges").querySelector(".sr-only")?.textContent,
		).toBe("7 lines added, 2 removed");
		const browser = find("menu-paneBrowser");
		const said = browser.querySelector(".sr-only");
		const drawn = said?.previousElementSibling;
		expect(said?.textContent).toBe("2 failed");
		expect(drawn?.getAttribute("aria-hidden")).toBe("true");
		expect(drawn?.querySelector('[data-testid="mark"]')).not.toBeNull();
		expect(drawn?.classList.contains("text-danger")).toBe(true);
	});

	it("shows why on an unavailable row, with no state, and pressing it says what to do", async () => {
		const { run } = await menu();
		const row = find("menu-paneFiles");
		expect(row.getAttribute("aria-disabled")).toBe("true");
		expect(find("menu-paneFiles-why").textContent).toBe("No code here");
		expect(row.querySelector(".sr-only")).toBe(null);
		expect(row.hasAttribute("data-disabled")).toBe(false);
		expect(said).toEqual([]);
		await act(async () => row.click());
		expect(run.files.mock.calls.length).toBe(0);
		expect(said).toEqual([{ title: OFF.why, description: OFF.next }]);
	});

	it("runs the row a person picks", async () => {
		const { run } = await menu();
		await act(async () => find("menu-paneChanges").click());
		expect(run.changes.mock.calls.length).toBe(1);
		expect(run.browser.mock.calls.length).toBe(0);
	});
});
