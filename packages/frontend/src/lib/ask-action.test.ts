// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAction, AskActionChecks, PullRequest } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	actionButton,
	actionHeading,
	checksCount,
	checksState,
	isRisky,
	openOnHost,
	withRequest,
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
			"Squash and merge when ready",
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

	it("pushing over what others hold is a risk, and says so", () => {
		const push = { kind: "push", ...work, commits: 2 } as const;
		expect(isRisky(push)).toBe(false);
		expect(isRisky({ ...push, force: true })).toBe(true);
		expect(actionButton({ ...push, force: true })).toBe("Force push");
		expect(actionHeading({ ...push, force: true })).toBe("Force push 2 commits");
	});

	describe("a merge asked before its host answered", () => {
		const mine = {
			number: 7,
			repo: "Acme/Shop",
			url: "https://github.com/acme/shop/pull/7",
			title: "Round totals",
			headRef: "fix/totals",
			baseRef: "main",
			state: "open",
		} as PullRequest;
		const other = { ...mine, number: 8, title: "Another", headRef: "fix/other" };
		const bare = { kind: "merge", host: "github", repository: "acme/shop" } as const;
		const filled = {
			...bare,
			number: 7,
			url: mine.url,
			title: "Round totals",
			head: "fix/totals",
			base: "main",
		};

		it("takes its title and branches from the thread's pull request of that number", () => {
			expect(withRequest({ ...bare, number: 7 }, [other, mine])).toEqual(filled);
		});

		it("finds the request by its branch when the command names none", () => {
			expect(withRequest({ ...bare, head: "fix/totals" }, [other, mine])).toEqual(filled);
		});

		it("stays as it was when no request fits: another number, repository or branch, or none read", () => {
			const ask = { ...bare, number: 7 };
			expect(withRequest(ask, [other])).toEqual(ask);
			expect(withRequest(ask, [{ ...mine, repo: "acme/till" }])).toEqual(ask);
			expect(withRequest(bare, [mine])).toEqual(bare);
			expect(withRequest(ask, undefined)).toEqual(ask);
		});

		it("keeps what the host said over the thread's list", () => {
			const told = { ...filled, title: "Said by the host" };
			expect(withRequest(told, [mine])).toEqual(told);
		});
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
