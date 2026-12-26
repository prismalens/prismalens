// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { shortcuts } from "@/lib/shortcuts";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadEmpty, ThreadPlus } from "./PanelOpen";
import { useThreadPanes } from "./use-thread-panes";

// A thread's details are the box beside the conversation, never a tab of the right panel.
function Offers() {
	const { tools, open } = useThreadPanes({
		threadId: "t1",
		tabs: [{ id: "kind", label: "Project" }],
		workspace: true,
		onOpen: () => {},
	});
	const of = {
		tools,
		facts: { prs: [], subagents: [] },
		totals: null,
		onOpen: open,
	};
	return (
		<>
			<ThreadEmpty {...of} />
			<ThreadPlus {...of} open />
		</>
	);
}

const names = async (rows: string) => {
	await renderWithApp(<Offers />, {
		api: { "terminal.availability": { available: true } },
	});
	const drawn = () => [...document.querySelectorAll(rows)];
	await waitForUi(() => expect(drawn().length).toBeGreaterThan(0));
	return drawn().map((e) => e.querySelector('[data-slot="name"]')?.textContent);
};

const SIX = [
	"Browser",
	"Terminal",
	"Changes",
	"Files",
	"Pull requests",
	"Sub-agents",
];

it("the + menu offers the six things a panel opens, in order, and no Details", async () => {
	expect(await names('[role="menuitem"]')).toEqual(SIX);
});

it("the empty panel offers the same six, and no Details", async () => {
	expect(await names('[data-testid="panel-empty"] button')).toEqual(SIX);
});

it("no shortcut opens Details, and Alt+1 opens Pull requests", () => {
	const keys = shortcuts();
	expect(
		keys.filter((s) => /^app\.pane[A-Z]/.test(s.id)).map((s) => [s.keys, s.id]),
	).toEqual([
		["Alt+2", "app.paneChanges"],
		["Alt+3", "app.paneFiles"],
		["Alt+4", "app.paneBrowser"],
		["Alt+1", "app.panePulls"],
		["Alt+5", "app.paneSubagents"],
	]);
	expect(keys.filter((s) => /details/i.test(s.label))).toEqual([]);
});
