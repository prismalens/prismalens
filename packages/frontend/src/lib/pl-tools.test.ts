// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { plArgsLine, plLabel, plSummary } from "./pl-tools";
import { editStat, turnSummary } from "./turn-summary";
import { PL_TOOLS } from "@prismalens/contracts";

describe("plLabel (#1101)", () => {
	it("maps plLabel with running, done, and failed states with subject", () => {
		expect(
			plLabel("pl_thread_start", { title: "Investigate DB leak" }, "running"),
		).toBe("Starting thread “Investigate DB leak”");
		expect(
			plLabel("pl_thread_start", { title: "Investigate DB leak" }, "done"),
		).toBe("Started thread “Investigate DB leak”");
		expect(
			plLabel("pl_thread_start", { title: "Investigate DB leak" }, "failed"),
		).toBe("Started thread “Investigate DB leak”");
	});

	it("maps plLabel with running, done, and failed states without subject", () => {
		expect(plLabel("pl_usage_read", {}, "running")).toBe(
			"Read agent usage and limits, still running",
		);
		expect(plLabel("pl_usage_read", {}, "done")).toBe("Read agent usage and limits");
		expect(plLabel("pl_usage_read", {}, "failed")).toBe("Read agent usage and limits");
	});

	it("maps legacy bare name like pr_watch to the pl_ label", () => {
		expect(plLabel("pr_watch", { prId: "1088" }, "running")).toBe(
			"Starting to watch PR #1088",
		);
		expect(plLabel("pr_watch", { prId: "1088" }, "done")).toBe(
			"Watching PR #1088",
		);
		expect(plLabel("pr_watch", { prId: "https://github.com/org/repo/pull/1088" }, "done")).toBe(
			"Watching PR #1088",
		);
	});
});

describe("plLabel on the pull request tools that nest their target", () => {
	it("names the PR a pl_pr_update call changes from change.prId, in every state", () => {
		const input = { change: { action: "rerun", prId: "https://github.com/acme/api/pull/42", runId: "r1" } };
		expect(plLabel("pl_pr_update", input, "done")).toBe("Updated PR #42");
		expect(plLabel("pl_pr_update", input, "running")).toBe("Updating PR #42");
	});

	it("still names the PR a pl_pr_finish call targets from its top-level prId", () => {
		expect(plLabel("pl_pr_finish", { prId: "#42" }, "done")).toBe("Updated PR #42");
	});
});

describe("plLabel on the tools that name threads", () => {
	const id = "3f2a91c0-5b7e-4a55-9d0e-6c1f2b3a4d5e";
	it.each([
		["pl_thread_read", { thread: `/threads/${id}` }, "Read a thread"],
		["pl_thread_read", { threadId: id }, "Read a thread"],
		["pl_thread_read", { thread: "3f2a91c0" }, "Read a thread"],
		["pl_thread_stop", { threads: [id] }, "Stopped a thread"],
		["pl_thread_stop", { threads: [id, "starter"] }, "Stopped 2 threads"],
		["pl_thread_stop", { set: "s0123456789" }, "Stopped a set of threads"],
		["pl_thread_wait", {}, "Waiting for threads"],
		["pl_thread_wait", { threads: [id, "3f2a91c0"] }, "Waiting for 2 threads"],
	])("%s with %j reads as what it was about, never an id", (tool, input, label) => {
		expect(plLabel(tool, input, "done")).toBe(label);
	});

	it("a stop recorded under the tool's former name still says which thread", () => {
		expect(plLabel("pl_thread_cancel", { id: "starter" }, "done")).toBe("Stopped its starter");
		expect(plLabel("pl_thread_stop", { threads: ["starter"] }, "done")).toBe("Stopped its starter");
	});
});

describe("plArgsLine (#1101)", () => {
	it("drops requestId and long strings and formats plain arguments", () => {
		const input = {
			requestId: "req-12345",
			role: "reviewer",
			count: 3,
			enabled: true,
			tags: ["a", "b"],
			longText: "a".repeat(81),
			shortText: "keep me",
		};
		const line = plArgsLine(input);
		expect(line).toBe("role: reviewer · count: 3 · enabled: true · tags: 2 · shortText: keep me");
	});

	it("returns null when all args are dropped or input is empty", () => {
		expect(plArgsLine({})).toBeNull();
		expect(plArgsLine({ requestId: "123", long: "x".repeat(100) })).toBeNull();
	});
});

describe("plSummary (#1101)", () => {
	it("counts per bucket and reports lookups for unbucketed tools", () => {
		const names = [
			"pl_thread_start",
			"pl_thread_start",
			"pl_pr_watch",
			"pl_attachment_read",
			"pl_citation_read",
			"run_status",
		];
		expect(plSummary(names)).toBe(
			"started 2 threads, watched 1 PR, 3 lookups",
		);
	});

	it("never counts naming the thread, which the transcript leaves out of a turn's work", () => {
		expect(plSummary(["pl_thread_title", "pl_run_status"])).toBe("1 lookup");
		expect(plSummary(["pl_thread_title"])).toBe("");
	});

	it("handles singular counts correctly", () => {
		expect(plSummary(["pl_thread_start", "pl_attachment_read"])).toBe(
			"started 1 thread, 1 lookup",
		);
	});
});

describe("turn-summary editStat (#1101)", () => {
	it("calculates editStat for old_string / new_string", () => {
		const stat = editStat("file.ts", {
			old_string: "line 1\nline 2\n",
			new_string: "line 1\nline 2 modified\nline 3\n",
		});
		expect(stat).toEqual({
			path: "file.ts",
			add: 2,
			del: 1,
		});
	});

	it("calculates editStat for whole-file content", () => {
		const stat = editStat("new.ts", {
			content: "first line\nsecond line\nthird line\n",
		});
		expect(stat).toEqual({
			path: "new.ts",
			add: 3,
			del: 0,
		});
	});

	it("calculates editStat for a *** Begin Patch patch", () => {
		const patch = [
			"*** Update File: src/app.ts",
			"@@ -1,2 +1,3 @@",
			" existing",
			"-old line",
			"+new line 1",
			"+new line 2",
		].join("\n");
		const stat = editStat(null, { patch });
		expect(stat).toEqual({
			path: "src/app.ts",
			add: 2,
			del: 1,
		});
	});

	it("returns null when no edit content is present", () => {
		expect(editStat("file.ts", {})).toBeNull();
		expect(editStat(null, { patch: "not a patch" })).toBeNull();
	});
});

describe("turn-summary turnSummary (#1101)", () => {
	// Changed files moved to their own line under the summary in 880c80ec1 ("no repeated turn summary").
	it("returns turnSummary text exactly 'Ran 1 command. PrismaLens: started 2 threads, watched 1 PR.', with the changed lines in add and del", () => {
		const steps = [
			{ node: "command" },
			{
				edit: { path: "src/a.ts", add: 5, del: 2 },
			},
			{
				edit: { path: "src/b.ts", add: 10, del: 0 },
			},
			{
				pl: { name: "pl_thread_start" },
			},
			{
				pl: { name: "pl_thread_start" },
			},
			{
				pl: { name: "pl_pr_watch" },
			},
		];
		const res = turnSummary(steps);
		expect(res?.text).toBe(
			"Ran 1 command. PrismaLens: started 2 threads, watched 1 PR.",
		);
		expect(res?.add).toBe(15);
		expect(res?.del).toBe(2);
	});

	it("merges files per path", () => {
		const steps = [
			{ edit: { path: "src/a.ts", add: 2, del: 1 } },
			{ edit: { path: "src/a.ts", add: 3, del: 4 } },
			{ edit: { path: "src/b.ts", add: 1, del: 0 } },
		];
		const res = turnSummary(steps);
		expect(res?.files).toEqual([
			{ path: "src/a.ts", add: 5, del: 5 },
			{ path: "src/b.ts", add: 1, del: 0 },
		]);
		expect(res?.add).toBe(6);
		expect(res?.del).toBe(5);
	});

	it("returns null for no steps and no pl calls", () => {
		expect(turnSummary([])).toBeNull();
	});
});

describe("pl-tools and spine registry guards (#1125)", () => {
	it("plLabel contains neither pl_ nor mcp__ for every PL_TOOLS name and state", () => {
		const states = ["running", "done", "failed"] as const;
		for (const name of Object.keys(PL_TOOLS) as (keyof typeof PL_TOOLS)[]) {
			for (const state of states) {
				const label = plLabel(name, {}, state);
				expect(
					label.includes("pl_"),
					`${name} (${state}) does not contain "pl_"`,
				).toBe(false);
				expect(
					label.includes("mcp__"),
					`${name} (${state}) does not contain "mcp__"`,
				).toBe(false);
			}
		}
	});

	it("gatewayNode maps specific tools to their expected spine node kinds", async () => {
		const { gatewayNode } = await import("./spine");
		expect(gatewayNode("pl_browser_navigate")).toBe("browse");
		expect(gatewayNode("pl_run_status")).toBe("knowledge");
	});
});

