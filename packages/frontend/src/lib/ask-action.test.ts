// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAction, AskActionChecks } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	actionButton,
	actionHeading,
	checksCount,
	checksState,
	isRisky,
	openOnHost,
} from "./ask-action";

const pr = {
	host: "github",
	repository: "acme/shop",
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	base: "main",
} as const;
const work = { host: "github", repository: "acme/shop" } as const;
const checks = (over: Partial<AskActionChecks>): AskActionChecks => ({
	total: 12,
	failed: 0,
	running: 0,
	failing: [],
	...over,
});

describe("ask action words", () => {
	it.each<[AskAction, string, string]>([
		[{ kind: "merge", ...pr, method: "squash" }, "Squash and merge", "Merge PR #7"],
		[{ kind: "merge", ...pr, method: "merge" }, "Merge", "Merge PR #7"],
		[{ kind: "merge", ...pr, method: "rebase" }, "Rebase and merge", "Merge PR #7"],
		[
			{ kind: "auto_merge_on", ...pr, method: "squash", title: "Round totals" },
			"Merge when ready",
			"Round totals",
		],
		[
			{ kind: "auto_merge_off", ...pr },
			"Turn off auto-merge",
			"Turn off auto-merge for PR #7",
		],
		[{ kind: "mark_ready", ...pr }, "Mark ready", "Mark PR #7 ready for review"],
		[
			{ kind: "open_pr", ...work, title: "Round totals", base: "main" },
			"Open PR",
			"Round totals",
		],
		[
			{ kind: "open_pr", ...work, host: "gitlab", title: "Round totals", base: "main" },
			"Open MR",
			"Round totals",
		],
		[{ kind: "push", ...work, commits: 4 }, "Push", "Push 4 commits"],
		[{ kind: "push", ...work, commits: 1 }, "Push", "Push 1 commit"],
		[{ kind: "push", ...work }, "Push", "Push commits"],
		[
			{ kind: "undo_turn", turn: 3, changes: { total: 2, files: [] } },
			"Undo 2 files",
			"Turn 3",
		],
		[{ kind: "undo_turn" }, "Undo turn", "Undo a turn"],
	])("%o is answered by %s under the heading %s", (a, button, heading) => {
		expect(actionButton(a)).toBe(button);
		expect(actionHeading(a)).toBe(heading);
	});

	it.each<[string, AskActionChecks | undefined, string | null, string | null]>([
		["not read", undefined, null, null],
		["none", checks({ total: 0 }), null, null],
		["all passed", checks({ passed: 12 }), "passing", "12"],
		["done, some skipped", checks({ passed: 9 }), "passing", "9"],
		["done, passes not kept", checks({}), "passing", null],
		["three running", checks({ running: 3 }), "running", "9/12"],
		["two failed, one running", checks({ failed: 2, running: 1 }), "failing", "2"],
	])("checks %s", (_name, c, state, count) => {
		expect(checksState(c)).toBe(state);
		expect(c ? checksCount(c) : null).toBe(count);
	});

	it("only merging past a failed check is a risk", () => {
		const failed = checks({ failed: 1 });
		expect(isRisky({ kind: "merge", ...pr, method: "merge", checks: failed })).toBe(true);
		expect(isRisky({ kind: "merge", ...pr, method: "merge", checks: checks({}) })).toBe(false);
		expect(isRisky({ kind: "merge", ...pr, method: "merge" })).toBe(false);
		expect(isRisky({ kind: "auto_merge_on", ...pr, method: "merge", checks: failed })).toBe(false);
	});

	it("names each host", () => {
		expect((["github", "gitlab", "bitbucket", "other"] as const).map(openOnHost)).toEqual([
			"Open on GitHub",
			"Open on GitLab",
			"Open on Bitbucket",
			"Open on the host",
		]);
	});
});
