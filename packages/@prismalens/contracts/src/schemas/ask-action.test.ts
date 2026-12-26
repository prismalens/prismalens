// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type AskAction, AskActionSchema, askActionDoing, askActionTitle } from "./ask-action.js";
import { PendingAskSchema } from "./asks.js";

const PR = {
	host: "github",
	repository: "acme/shop",
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	base: "main",
} as const;
const MR = { ...PR, host: "gitlab", url: "https://gitlab.com/acme/shop/-/merge_requests/7" } as const;

describe("AskAction", () => {
	it.each([
		[{ kind: "merge", ...PR, method: "squash" }, "Merge PR #7", "merging PR #7"],
		[{ kind: "merge", ...MR, method: "merge" }, "Merge MR !7", "merging MR !7"],
		[{ kind: "auto_merge_on", ...PR, method: "rebase" }, "Turn on auto-merge for PR #7", "turning on auto-merge for PR #7"],
		[{ kind: "auto_merge_off", ...PR }, "Turn off auto-merge for PR #7", "turning off auto-merge for PR #7"],
		[{ kind: "mark_ready", ...PR }, "Mark PR #7 ready for review", "marking PR #7 ready for review"],
		[{ kind: "open_pr", host: "github", repository: "acme/shop", base: "main", title: "Fix the pool" }, "Open PR: Fix the pool", "opening PR: Fix the pool"],
		[{ kind: "open_pr", host: "gitlab", repository: "acme/shop", base: "main", title: "Fix the pool" }, "Open MR: Fix the pool", "opening MR: Fix the pool"],
		[{ kind: "push", host: "github", repository: "acme/shop", head: "feat" }, "Push feat", "pushing feat"],
		[{ kind: "push", host: "github", repository: "acme/shop" }, "Push commits", "pushing commits"],
		[{ kind: "push", host: "github", repository: "acme/shop", head: "feat", force: true }, "Force push feat", "force pushing feat"],
		[{ kind: "merge", host: "github", repository: "acme/shop", head: "feat", deletesBranch: true }, "Merge PR", "merging PR"],
		[{ kind: "undo_turn", turn: 3 }, "Undo turn 3", "undoing turn 3"],
		[{ kind: "undo_turn" }, "Undo a turn", "undoing a turn"],
	] as [AskAction, string, string][])("%j is whole with nothing else known, and reads as %s, then %s", (action, title, doing) => {
		expect(AskActionSchema.parse(action)).toEqual(action);
		expect(askActionTitle(action)).toBe(title);
		expect(askActionDoing(action)).toBe(doing);
	});

	it("travels on the ask with every fact it has", () => {
		const action: AskAction = {
			kind: "merge",
			...PR,
			title: "Fix the pool",
			repositoryUrl: "https://github.com/acme/shop",
			head: "feat",
			method: "squash",
			commits: 4,
			changes: { total: 2, additions: 42, deletions: 8, files: [{ path: "a.ts", additions: 42, deletions: 8 }, { path: "logo.png" }] },
			checks: { total: 13, failed: 1, running: 2, passed: 9, failing: ["build"] },
			reviews: [{ login: "ana", state: "approved" }],
		};
		const ask = {
			askId: "0b3c2f1e-1111-4222-8333-444455556666",
			threadId: "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
			kind: "permission",
			requiresHost: false,
			source: { kind: "tool", tool: "pl_pr_finish", requestId: "r1" },
			title: "Merge PR #7",
			openedAt: "2026-11-07T10:00:00.000Z",
			permission: { toolKind: "act", why: "level", options: [], action },
		};
		expect(PendingAskSchema.parse(ask)).toEqual(ask);
	});
});
