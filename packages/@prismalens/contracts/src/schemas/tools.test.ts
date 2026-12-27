// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	humanizeTool,
	PL_TOOL_DEFS,
	PL_TOOLS,
	plTool,
	TOOL_KINDS,
} from "./tools.js";

describe("tool registry guard tests (#1125)", () => {
	it("no two entries in PL_TOOL_DEFS share a name, and PL_TOOLS keys match PL_TOOL_DEFS names", () => {
		const names = PL_TOOL_DEFS.map((d) => d.name);
		expect(new Set(names).size).toBe(PL_TOOL_DEFS.length);
		expect(Object.keys(PL_TOOLS).sort()).toEqual([...names].sort());
	});

	it("every entry's kind is in TOOL_KINDS, label.step matches the step format, and no label contains raw tool prefixes", () => {
		const stepPattern = /^[A-Z][a-z]+( [A-Za-z]+){1,4}$/;
		const validKinds = new Set<string>(TOOL_KINDS);

		for (const def of PL_TOOL_DEFS) {
			expect(validKinds.has(def.kind), `${def.name} kind in TOOL_KINDS`).toBe(
				true,
			);
			expect(
				stepPattern.test(def.label.step),
				`${def.name} label.step "${def.label.step}" matches pattern`,
			).toBe(true);

			for (const [key, val] of Object.entries(def.label)) {
				expect(val, `${def.name} label.${key} has no raw tool id`).not.toMatch(
					/pl_|mcp__/,
				);
			}

		}
	});

	it("says who allows every tool that acts, and only those: merging, opening a pull request, stopping threads and undoing a turn follow the thread's level", () => {
		const rules = Object.fromEntries(PL_TOOL_DEFS.flatMap((d) => (d.rule ? [[d.name, d.rule]] : [])));
		expect(Object.keys(rules).sort()).toEqual(PL_TOOL_DEFS.filter((d) => d.access === "act").map((d) => d.name).sort());
		expect(Object.keys(rules).filter((n) => rules[n] === "level").sort()).toEqual(["pl_pr_create", "pl_pr_finish", "pl_thread_stop", "pl_turn_revert"]);
		expect(Object.keys(rules).filter((n) => rules[n] === "agent").sort()).toEqual(["pl_browser_run_script", "pl_pr_update"]);
	});

	it("names what a connected app must be let do for every tool served outside, and serves no other", () => {
		expect(Object.fromEntries(PL_TOOL_DEFS.flatMap((d) => (d.outside ? [[d.name, d.outside.action]] : [])))).toEqual({
			pl_catalog: "read",
			pl_thread_list: "read",
			pl_thread_read: "read",
			pl_thread_wait: "read",
			pl_thread_start: "start",
			pl_thread_send: "send",
			pl_thread_stop: "stop",
		});
	});

	it("only reads and PrismaLens's own records are quiet: a tool that acts for the person or asks them never is", () => {
		const quiet = (access: string) =>
			PL_TOOL_DEFS.filter((d) => d.access === access && d.quiet).map((d) => d.name);
		expect(quiet("read")).toEqual(
			PL_TOOL_DEFS.filter((d) => d.access === "read").map((d) => d.name),
		);
		expect(quiet("record")).toEqual(["pl_cron_list", "pl_thread_title"]);
		expect(quiet("ask")).toEqual([]);
		expect(quiet("act")).toEqual([]);
	});

	it("registers adding a project as a record whose step says it was asked for", () => {
		expect(plTool("pl_project_add")?.access).toBe("record");
		expect(plTool("pl_project_add")?.label.step).toBe("Asked to add a project");
	});

	it("says who allows every tool that acts, and only those: merging, opening a pull request, stopping threads and undoing a turn follow the thread's level", () => {
		const rules = Object.fromEntries(PL_TOOL_DEFS.flatMap((d) => (d.rule ? [[d.name, d.rule]] : [])));
		expect(Object.keys(rules).sort()).toEqual(PL_TOOL_DEFS.filter((d) => d.access === "act").map((d) => d.name).sort());
		expect(Object.keys(rules).filter((n) => rules[n] === "level").sort()).toEqual(["pl_pr_create", "pl_pr_finish", "pl_thread_stop", "pl_turn_revert"]);
		expect(Object.keys(rules).filter((n) => rules[n] === "agent").sort()).toEqual(["pl_browser_run_script", "pl_pr_update"]);
	});

	it("names what a connected app must be let do for every tool served outside, and serves no other", () => {
		expect(Object.fromEntries(PL_TOOL_DEFS.flatMap((d) => (d.outside ? [[d.name, d.outside.action]] : [])))).toEqual({
			pl_catalog: "read",
			pl_thread_list: "read",
			pl_thread_read: "read",
			pl_thread_wait: "read",
			pl_thread_start: "start",
			pl_thread_send: "send",
			pl_thread_stop: "stop",
		});
	});

	it("plTool resolves legacy names like tools_call to pl_tools_call and returns undefined for foreign tools like Bash", () => {
		expect(plTool("tools_call")?.name).toBe("pl_tools_call");
		expect(plTool("Bash")).toBeUndefined();
	});

	it("humanizeTool capitalizes words and strips pl_ prefix", () => {
		expect(humanizeTool("browser_run_script")).toBe("Browser run script");
		expect(humanizeTool("pl_thread_start")).toBe("Thread start");
	});
});
