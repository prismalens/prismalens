// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type AskAction, askActionDoing, askActionTitle, withDoing } from "./ask-action.js";

const PR = { host: "github", number: 7 } as const;

describe("AskAction", () => {
	it.each([
		[{ kind: "merge", ...PR }, "Merge PR #7", "merging PR #7"],
		[{ kind: "merge", host: "gitlab", number: 7 }, "Merge MR !7", "merging MR !7"],
		[{ kind: "auto_merge_on", ...PR }, "Turn on auto-merge for PR #7", "turning on auto-merge for PR #7"],
		[{ kind: "auto_merge_off", ...PR }, "Turn off auto-merge for PR #7", "turning off auto-merge for PR #7"],
		[{ kind: "mark_ready", ...PR }, "Mark PR #7 ready for review", "marking PR #7 ready for review"],
		[{ kind: "open_pr", host: "gitlab", title: "Fix the pool" }, "Open MR: Fix the pool", "opening MR: Fix the pool"],
		[{ kind: "undo_turn", turn: 3 }, "Undo turn 3", "undoing turn 3"],
		[{ kind: "undo_turn" }, "Undo a turn", "undoing a turn"],
	] as [AskAction, string, string][])("%j reads as %s, then %s", (action, title, doing) => {
		expect(askActionTitle(action)).toBe(title);
		expect(askActionDoing(action)).toBe(doing);
	});
});

describe("withDoing", () => {
	it("words an approval stored with its action and no doing", () => {
		const stored = { title: "Merge PR #7", action: { kind: "merge", host: "github", number: 7 } };
		expect(withDoing<{ title: string; doing?: string }>(stored).doing).toBe("merging PR #7");
	});
});
