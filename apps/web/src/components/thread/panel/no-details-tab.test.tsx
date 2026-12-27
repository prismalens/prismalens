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
	const of = { tools, onOpen: open };
	return (
		<>
			<ThreadEmpty {...of} />
			<ThreadPlus {...of} open />
		</>
	);
}

/** Each row whole: its name and its key, with no count or state between them. */
const texts = async (rows: string) => {
	await renderWithApp(<Offers />, {
		api: { "terminal.availability": { available: true } },
	});
	const drawn = () => [...document.querySelectorAll(rows)];
	await waitForUi(() => expect(drawn().length).toBeGreaterThan(0));
	return drawn().map((e) => e.textContent);
};

const SIX = [
	"BrowserAlt+4",
	"TerminalCtrl+`",
	"ChangesAlt+2",
	"FilesAlt+3",
	"Pull requestsAlt+1",
	"Sub-agentsAlt+5",
];

it("the + menu offers the six things a panel opens, in order by name and key, with no counts and no Details", async () => {
	expect(await texts('[role="menuitem"]')).toEqual(SIX);
});

it("the empty panel offers the same six, with no counts and no Details", async () => {
	expect(await texts('[data-testid="panel-empty"] button')).toEqual(SIX);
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
