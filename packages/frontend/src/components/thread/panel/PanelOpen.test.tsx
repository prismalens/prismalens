// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FileCode2, FolderTree, Globe } from "lucide-react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCtx } from "@/components/shell/app.actions";
import { ToastLayer } from "@/components/ui/toast-layer";
import { renderWithApp } from "@/test/render";
import { type OpenRow, PanelEmpty, PanelPlus } from "./PanelOpen";

beforeEach(() => {
	// The toast list's corner, which the app's root draws.
	const slot = document.createElement("div");
	slot.id = "toast-slot";
	document.body.appendChild(slot);
	return () => slot.remove();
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
			icon: FileCode2,
			keys: "Alt+2",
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
			icon: FolderTree,
			keys: "Alt+3",
			state: { count: 9, word: "new", said: "9 new" },
			unavailable: OFF,
			run: run.files,
		},
		{
			id: "browser",
			action: "app.paneBrowser",
			name: "Browser",
			icon: Globe,
			keys: "Mod+B",
			state: {
				mark: <i data-testid="mark" />,
				count: 2,
				word: "failed",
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
const toasts = () => document.getElementById("toast-slot")?.textContent;
const has = (testId: string) =>
	document.body.querySelector(`[data-testid="${testId}"]`) !== null;

async function cards() {
	const made = rows();
	await renderWithApp(
		<>
			<PanelEmpty rows={made.list} />
			<ToastLayer />
		</>,
	);
	return made;
}

describe("PanelEmpty", () => {
	it("draws a card for each row in order, named by its live state", async () => {
		await cards();
		expect(
			[...find("panel-empty").querySelectorAll("button")].map((el) => [
				el.dataset.testid,
				el.getAttribute("aria-label"),
			]),
		).toEqual([
			["panel-open-changes", "Changes, 7 lines added, 2 removed"],
			[
				"panel-open-files",
				"Files, This thread has no code worktree. Start a thread from a project to get one.",
			],
			["panel-open-browser", "Browser, 2 failed"],
		]);
	});

	it("draws a state's mark, count, word and tone on its card", async () => {
		await cards();
		const plain = find("panel-open-changes-state");
		expect(plain.textContent).toBe("+7 −2");
		expect(plain.classList.contains("text-text-2")).toBe(true);
		const loud = find("panel-open-browser-state");
		expect(loud.textContent).toBe("2 failed");
		expect(loud.classList.contains("text-danger")).toBe(true);
		expect(loud.classList.contains("text-text-2")).toBe(false);
		expect(loud.querySelector('[data-testid="mark"]')).not.toBeNull();
	});

	it("runs an available card and tells its keys", async () => {
		const { run } = await cards();
		const card = find("panel-open-browser");
		expect(card.getAttribute("aria-disabled")).toBe(null);
		expect(card.getAttribute("aria-keyshortcuts")).toBe("Control+B");
		expect(card.querySelector("kbd")?.textContent).toBe("Ctrl+B");
		await act(async () => card.click());
		expect(run.browser.mock.calls.length).toBe(1);
		expect(run.changes.mock.calls.length).toBe(0);
	});

	it("shows no state or keys on an unavailable card, and pressing it only says why", async () => {
		const { run } = await cards();
		const card = find("panel-open-files");
		expect(card.getAttribute("aria-disabled")).toBe("true");
		expect(card.getAttribute("aria-keyshortcuts")).toBe(null);
		expect(card.querySelector("kbd")).toBe(null);
		expect(has("panel-open-files-state")).toBe(false);
		expect(toasts()).toBe("");
		await act(async () => card.click());
		expect(run.files.mock.calls.length).toBe(0);
		expect(toasts()).toContain(`${OFF.why}${OFF.next}`);
	});
});

/** The facts of the types that can open here; an unavailable one has none. */
const CAN = { is: { paneBrowser: true, paneChanges: true } };

async function menu(list?: OpenRow[], facts: AppCtx["facts"] = CAN) {
	const made = rows();
	await renderWithApp(
		<PanelPlus
			ctx={{ facts } as AppCtx}
			rows={list ?? made.list}
			open
			onOpenChange={() => {}}
		/>,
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
				icon: Globe,
				keys: "",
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
					reopenTab: true,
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
		expect(items().map((el) => el.querySelector("span")?.textContent)).toEqual([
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
		expect(browser.querySelector(".sr-only")?.textContent).toBe("2 failed");
		expect(browser.querySelector('[data-testid="mark"]')).not.toBeNull();
		expect(
			browser
				.querySelector(".sr-only")
				?.parentElement?.classList.contains("text-danger"),
		).toBe(true);
	});

	it("disables an unavailable row with the short reason and no state", async () => {
		const { run } = await menu();
		const row = find("menu-paneFiles");
		expect(row.getAttribute("aria-disabled")).toBe("true");
		expect(find("menu-paneFiles-why").textContent).toBe("No code here");
		expect(row.querySelector(".sr-only")).toBe(null);
		await act(async () => row.click());
		expect(run.files.mock.calls.length).toBe(0);
	});

	it("runs the row a person picks", async () => {
		const { run } = await menu();
		await act(async () => find("menu-paneChanges").click());
		expect(run.changes.mock.calls.length).toBe(1);
		expect(run.browser.mock.calls.length).toBe(0);
	});
});
