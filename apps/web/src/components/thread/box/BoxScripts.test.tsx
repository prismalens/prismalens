// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { createTerminalStore, type TerminalStore } from "@/lib/terminal/store";
import { renderWithApp } from "@/test/render";
import type { DetailsCtx } from "../panel/details.actions";
import { ScriptRows, type ScriptRowsProps } from "./BoxScripts";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

const DEV = {
	id: "dev",
	runner: "custom" as const,
	name: "Dev server",
	command: "pnpm dev",
	line: "pnpm dev",
};
const TESTS = {
	...DEV,
	id: "tests",
	name: "Tests",
	command: "pnpm test",
	line: "pnpm test",
};

const CTX: DetailsCtx = {
	branch: null,
	host: "github",
	ask: () => {},
	openPr: () => {},
	openFolder: () => {},
	openTerminal: () => {},
	facts: {},
};

let terminal: TerminalStore;
const onAdded = vi.fn();
beforeEach(() => {
	terminal = createTerminalStore();
	onAdded.mockReset();
});
const settle = () =>
	act(async () => {
		await vi.dynamicImportSettled();
		await new Promise((r) => setTimeout(r, 0));
	});
async function show(p: Partial<ScriptRowsProps> = {}) {
	const app = await renderWithApp(
		<ScriptRows
			ctx={CTX}
			threadId="t1"
			projectId="p1"
			scripts={[DEV, TESTS]}
			owner
			terminal={terminal}
			adding={false}
			onAdded={onAdded}
			{...p}
		/>,
		// The dialog reads which repositories the project holds.
		{ api: { "projectSettings.get": { members: [] } } },
	);
	await settle();
	return app;
}
const button = (name: string) =>
	[...document.querySelectorAll<HTMLElement>("button")].find(
		(b) =>
			!b.closest("[inert]") &&
			(b.getAttribute("aria-label") ?? b.textContent) === name,
	);
const press = async (el: HTMLElement | null | undefined) => {
	await act(async () => el?.click());
	await settle();
};
const rows = () =>
	[...document.querySelectorAll<HTMLElement>("[data-part=script]")].map((r) => [
		r.textContent,
		r.dataset.is,
	]);
const titles = () => terminal.get().tabs.map((t) => t.title);
const menu = async (el: HTMLElement | null) => {
	await act(async () => {
		el?.dispatchEvent(
			new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
		);
	});
	await settle();
	return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};
const first = () => document.querySelector<HTMLElement>("[data-part=script]");

it("one press runs a script, and a second shows its terminal", async () => {
	await show();
	expect(rows()).toEqual([
		["Dev server", "idle"],
		["Tests", "idle"],
	]);
	await press(button("Run Dev server in a new terminal"));
	expect(rows()).toEqual([
		["Dev server", "running"],
		["Tests", "idle"],
	]);
	expect(titles()).toEqual(["Dev server"]);
	await press(button("Dev server runs. Open its terminal"));
	expect(titles()).toEqual(["Dev server"]);
});

it("goes back to play when the script ends", async () => {
	await show();
	await press(button("Run Dev server in a new terminal"));
	await act(async () => terminal.markExited(terminal.get().tabs[0].id, 0));
	expect(rows()[0]).toEqual(["Dev server", "idle"]);
});

it("Stop in its menu ends its terminal", async () => {
	await show();
	expect((await menu(first())).map((i) => i.textContent)).toEqual([
		"Run",
		"Add to message",
		"Copy command",
		"Edit…",
		"Remove…",
	]);
	await press(
		[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][0],
	);
	expect(titles()).toEqual(["Dev server"]);
	const items = await menu(first());
	expect(items.map((i) => i.textContent)).toEqual([
		"Open its terminal",
		"Stop",
		"Add to message",
		"Copy command",
		"Edit…",
		"Remove…",
	]);
	await press(items[1]);
	expect(titles()).toEqual([]);
	expect(rows()[0]).toEqual(["Dev server", "idle"]);
});

it("lets only the project's owner change a script", async () => {
	await show({ owner: false });
	expect((await menu(first())).map((i) => i.textContent)).toEqual([
		"Run",
		"Add to message",
		"Copy command",
	]);
});

it("offers no play where this device opens no terminal", async () => {
	await show({ terminal: null });
	expect(rows()).toEqual([
		["Dev server", "read"],
		["Tests", "read"],
	]);
	expect(document.querySelector("[data-testid=script-play]")).toBeNull();
});

it("opens the empty form from the section's +", async () => {
	await show({ adding: true });
	const name = document.querySelector<HTMLInputElement>(
		"[data-testid=script-name]",
	);
	expect(name?.value).toBe("");
});

it("runs this computer's own line, not the command it was written for", async () => {
	await show({ scripts: [{ ...DEV, line: "pnpm.cmd dev" }] });
	await press(button("Run Dev server in a new terminal"));
	expect(terminal.get().tabs.map((t) => [t.starting, t.scriptId])).toEqual([
		["pnpm.cmd dev", "dev"],
	]);
});

it("offers no play and no Run for a saved command with none for this computer", async () => {
	const { line: _none, ...elsewhere } = DEV;
	await show({ scripts: [elsewhere, TESTS] });
	expect(rows()).toEqual([
		["Dev server", "idle"],
		["Tests", "idle"],
	]);
	expect(button("Run Dev server in a new terminal")).toBeUndefined();
	expect((await menu(first())).map((i) => i.textContent)).toEqual([
		"Add to message",
		"Copy command",
		"Edit…",
		"Remove…",
	]);
});
