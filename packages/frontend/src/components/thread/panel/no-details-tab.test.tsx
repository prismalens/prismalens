// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { shortcuts } from "@/lib/shortcuts";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { NewTabPage } from "./PaneBodies";
import { PaneMenu } from "./PaneMenu";
import { useThreadPanes } from "./use-thread-panes";

// A thread's details are the box beside the conversation, never a tab of the right panel.
function Offers() {
	const { tools, open } = useThreadPanes({
		threadId: "t1",
		tabs: [{ id: "kind", label: "Project" }],
		workspace: true,
		onOpen: () => {},
	});
	return (
		<>
			<NewTabPage tools={tools} onOpen={open} />
			<PaneMenu
				tools={tools}
				open
				trigger={<button type="button">Add</button>}
			/>
		</>
	);
}

const offered = async () => {
	await renderWithApp(<Offers />, {
		api: { "terminal.availability": { available: true } },
	});
	await waitForUi(() =>
		expect(
			document.querySelectorAll('[data-testid="menu-terminal"]').length,
		).toBe(1),
	);
};

it("the + menu offers each tool and the New tab page, and no Details", async () => {
	await offered();
	expect(
		[...document.querySelectorAll('[role="menuitem"]')].map((e) =>
			e.getAttribute("data-testid"),
		),
	).toEqual([
		"menu-paneChanges",
		"menu-paneFiles",
		"menu-paneBrowser",
		"menu-terminal",
		"menu-paneKind",
		"menu-paneAll",
	]);
});

it("the New tab page offers each tool, and no Details", async () => {
	await offered();
	expect(
		[...document.querySelectorAll('[data-testid^="new-tab-open-"]')].map((e) =>
			e.getAttribute("data-testid"),
		),
	).toEqual([
		"new-tab-open-changes",
		"new-tab-open-files",
		"new-tab-open-browser",
		"new-tab-open-terminal",
		"new-tab-open-kind",
	]);
});

it("no shortcut opens Details, and Alt+1 opens nothing", () => {
	const keys = shortcuts();
	expect(
		keys.filter((s) => /^app\.pane[A-Z]/.test(s.id)).map((s) => [s.id, s.keys]),
	).toEqual([
		["app.paneChanges", "Alt+2"],
		["app.paneFiles", "Alt+3"],
		["app.paneBrowser", "Alt+4"],
		["app.paneKind", "Alt+5"],
	]);
	expect(keys.filter((s) => s.keys === "Alt+1")).toEqual([]);
	expect(keys.filter((s) => /details/i.test(s.label))).toEqual([]);
});
