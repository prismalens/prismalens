// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PanelShell } from "@/components/shell/PanelShell";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { appFacts, runAppCommand } from "@/lib/app-commands";
import { terminalStore } from "@/lib/terminal/store";
import { renderWithApp } from "@/test/render";
import { TerminalDock, TerminalPanel } from "./TerminalDock";

let fail = true;
vi.mock("./TerminalPanel", async () => {
	if (fail) throw new Error("Failed to fetch dynamically imported module");
	return {
		TerminalPanel: ({ onHide }: { onHide?: () => void }) => (
			<>
				<p data-testid="terminal-ready">Shell</p>
				<button type="button" data-testid="terminal-hide" onClick={onHide}>
					Hide
				</button>
			</>
		),
	};
});

it("a terminal whose code could not load says so with Try again, never Opening forever (#1334 L3)", async () => {
	const hide = vi.fn();
	const { container } = await renderWithApp(
		<TerminalPanel open onHide={hide} />,
	);

	await vi.waitFor(() =>
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"The terminal could not load.",
		),
	);
	const again = [...container.querySelectorAll("button")].find(
		(b) => b.textContent === "Try again",
	);
	expect(again?.textContent).toBe("Try again");
	expect(vi.mocked(hide)).not.toHaveBeenCalled();
	fail = false;
	vi.resetModules();
	await act(async () => again?.click());
	await vi.waitFor(() =>
		expect(
			container.querySelector('[data-testid="terminal-ready"]')?.textContent,
		).toBe("Shell"),
	);
});

let remember: (open: boolean) => void = () => {};
function Page({ button }: { button: boolean }) {
	const { setBottomPanel } = useLayoutPrefs();
	useEffect(() => {
		remember = setBottomPanel;
	}, [setBottomPanel]);
	return (
		<main>
			<h1 tabIndex={-1}>Project</h1>
			{button && (
				<button type="button" data-testid="asker">
					Open terminal
				</button>
			)}
		</main>
	);
}

describe("the terminal on a managing page", () => {
	beforeEach(() => {
		fail = false;
	});

	async function dock(saved: boolean, managing?: string) {
		const ui = (page?: string, button = true) => (
			<PanelShell>
				<Page button={button} />
				<TerminalDock managing={page} />
			</PanelShell>
		);
		const app = await renderWithApp(ui(managing));
		await act(async () => remember(saved));
		const find = (id: string) =>
			app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		const shown = () => !!find("panel-bottom");
		const ask = async () => {
			find("asker")?.focus();
			await act(async () => terminalStore.requestOpen());
			await vi.waitFor(() =>
				expect(find("terminal-hide")?.textContent).toBe("Hide"),
			);
		};
		const hide = () => act(async () => find("terminal-hide")?.click());
		const show = (page?: string, button = true) =>
			app.rerender(ui(page, button));
		const preference = () =>
			JSON.parse(localStorage.getItem("pl.layout") ?? "{}").bottomPanel;
		return { find, shown, ask, hide, show, preference };
	}

	it("does not show a panel remembered as open", async () => {
		const d = await dock(true, "/projects/a#");
		expect(d.preference()).toBe(true);
		expect(d.shown()).toBe(false);
	});

	it("shows it when the page asks", async () => {
		const d = await dock(false, "/projects/a#");
		expect(d.shown()).toBe(false);
		await d.ask();
		expect(d.shown()).toBe(true);
	});

	it("hides it on another managing page and does not bring it back", async () => {
		const d = await dock(false, "/projects/a#");
		await d.ask();
		await d.show("/settings#models");
		expect(d.shown()).toBe(false);
		await d.show("/projects/a#");
		expect(d.shown()).toBe(false);
	});

	it("puts focus back on the button that asked when hidden", async () => {
		const d = await dock(false, "/projects/a#");
		await d.ask();
		d.find("terminal-hide")?.focus();
		await d.hide();
		expect(d.shown()).toBe(false);
		expect(document.activeElement).toBe(d.find("asker"));
	});

	it("puts focus on the page's heading when that button is gone", async () => {
		const d = await dock(false, "/projects/a#");
		await d.ask();
		await d.show("/projects/a#", false);
		await d.hide();
		expect(d.shown()).toBe(false);
		expect(document.activeElement).toBe(document.querySelector("main h1"));
	});

	it("has no terminal command while managing, and one while not", async () => {
		const d = await dock(false, "/projects/a#");
		expect(appFacts().is.terminal).toBeUndefined();
		expect(runAppCommand("terminal")).toBe(false);
		await d.show(undefined);
		expect(appFacts().is.terminal).toBe(true);
		let ran = false;
		await act(async () => {
			ran = runAppCommand("terminal");
		});
		expect(ran).toBe(true);
		expect(d.shown()).toBe(true);
	});

	it.each([true, false])(
		"leaves a saved open=%s preference alone through asking and hiding",
		async (saved) => {
			const d = await dock(saved, "/projects/a#");
			await d.ask();
			expect(d.preference()).toBe(saved);
			await d.hide();
			expect(d.preference()).toBe(saved);
			await d.show("/settings#models");
			expect(d.preference()).toBe(saved);
		},
	);
});
