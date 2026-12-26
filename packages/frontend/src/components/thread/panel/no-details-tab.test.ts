// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { shortcuts } from "@/lib/shortcuts";

// A thread's details are the box beside the conversation, never a tab of the right panel.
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
