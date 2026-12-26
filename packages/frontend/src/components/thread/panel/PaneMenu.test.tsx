// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { SquareTerminal } from "lucide-react";
import { act, useEffect } from "react";
import { expect, it, vi } from "vitest";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { keyAppCommand, useAppCommand } from "@/lib/app-commands";
import { TERMINAL_WHY } from "@/lib/terminal/why";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { PaneMenu, type PaneTool } from "./PaneMenu";

const terminal = (unavailable?: PaneTool["unavailable"]): PaneTool => ({
	id: "terminal",
	label: "Terminal",
	icon: SquareTerminal,
	detail: "A shell on the host",
	keys: ["Ctrl", "`"],
	unavailable,
});

const el = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function terminalRow(): Promise<HTMLElement> {
	await waitForUi(() => expect(el("menu-terminal")).not.toBe(null));
	return el("menu-terminal") as HTMLElement;
}

function Page({ tool, toggle }: { tool: PaneTool; toggle: () => void }) {
	useAppCommand("terminal", toggle);
	return (
		<PaneMenu
			tools={[tool]}
			open
			trigger={<button type="button">Add</button>}
		/>
	);
}

it("the + menu's Terminal row runs the command its shortcut runs", async () => {
	const toggle = vi.fn();
	await renderWithApp(<Page tool={terminal()} toggle={toggle} />);

	const row = await terminalRow();
	expect(row.textContent).toBe("Open TerminalCtrl+`");
	expect(row.getAttribute("aria-disabled")).toBe(null);
	await act(async () => {
		row.click();
	});
	expect(toggle).toHaveBeenCalledTimes(1);

	await act(async () => {
		expect(keyAppCommand("terminal")).toBe(true);
	});
	expect(toggle).toHaveBeenCalledTimes(2);
});

it("the row says Hide while the terminal is open", async () => {
	function Dock() {
		const { setBottomPanel } = useLayoutPrefs();
		useEffect(() => {
			setBottomPanel(true);
			return () => setBottomPanel(false);
		}, [setBottomPanel]);
		return <Page tool={terminal()} toggle={vi.fn()} />;
	}
	await renderWithApp(<Dock />);

	await waitForUi(() =>
		expect(el("menu-terminal")?.textContent).toBe("Hide TerminalCtrl+`"),
	);
});

it.each([
	["not-host", "The terminal opens only on the host."],
	["no-key", "This browser has no terminal key."],
	["unsupported", "The terminal module did not load here."],
] as const)(
	"a terminal refused for %s keeps its row, off, with the reason",
	async (reason, why) => {
		const toggle = vi.fn();
		await renderWithApp(
			<Page
				tool={terminal({ ...TERMINAL_WHY[reason], reason })}
				toggle={toggle}
			/>,
		);

		const row = await terminalRow();
		expect(row.getAttribute("aria-disabled")).toBe("true");
		expect(el("menu-terminal-why")?.textContent).toBe(why);
		await act(async () => {
			row.click();
		});
		expect(toggle).not.toHaveBeenCalled();
	},
);
