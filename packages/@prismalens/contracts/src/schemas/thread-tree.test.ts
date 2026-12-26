// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	ProposalChangeSchema,
	THREAD_TREE_DEFAULTS,
	THREAD_TREE_RANGES,
	ThreadLinksSchema,
	ThreadTreeSettingsSchema,
} from "./thread-tree.js";
import {
	readWholeLine,
	startedByLine,
	withoutReadWholeLine,
	withoutStartedByLine,
} from "./thread-tree-values.js";

const setting = (key: string, value: string | number) => ({
	kind: "setting" as const,
	key,
	value,
});

describe("a proposal to change a threads setting", () => {
	it("takes every value the setting itself takes, bounds included", () => {
		for (const [key, { min, max }] of Object.entries(THREAD_TREE_RANGES)) {
			expect(ProposalChangeSchema.safeParse(setting(key, min)).success).toBe(true);
			expect(ProposalChangeSchema.safeParse(setting(key, max)).success).toBe(true);
		}
		expect(ProposalChangeSchema.safeParse(setting("turnsPerDay", 200)).success).toBe(true);
		expect(ProposalChangeSchema.safeParse(setting("pairPerDay", 200)).success).toBe(true);
	});

	it("refuses a value outside the setting's range, naming the range", () => {
		const bad = ProposalChangeSchema.safeParse(setting("turnsPerDay", 10001));
		expect(bad.success).toBe(false);
		expect(bad.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
			["value", "turnsPerDay takes a value from 10 to 10000."],
		]);
		const low = ProposalChangeSchema.safeParse(setting("children", 0));
		expect(low.error?.issues.map((i) => i.message)).toEqual([
			"children takes a value from 1 to 20.",
		]);
		const pair = ProposalChangeSchema.safeParse(setting("pairPerDay", 1001));
		expect(pair.error?.issues.map((i) => i.message)).toEqual([
			"pairPerDay takes a value from 2 to 1000.",
		]);
	});

	it("still takes a word for agentsStartThreads", () => {
		expect(
			ProposalChangeSchema.safeParse(setting("agentsStartThreads", "ask")).success,
		).toBe(true);
	});

	it("keeps the settings schema on the same ranges, defaults included", () => {
		expect(THREAD_TREE_DEFAULTS.pairPerDay).toBe(200);
		expect(THREAD_TREE_DEFAULTS.turnsPerDay).toBe(1000);
		expect(ThreadTreeSettingsSchema.safeParse(THREAD_TREE_DEFAULTS).success).toBe(true);
		const max = {
			...THREAD_TREE_DEFAULTS,
			turnsPerDay: THREAD_TREE_RANGES.turnsPerDay.max,
			pairPerDay: THREAD_TREE_RANGES.pairPerDay.max,
		};
		expect(ThreadTreeSettingsSchema.safeParse(max).success).toBe(true);
		expect(
			ThreadTreeSettingsSchema.safeParse({
				...THREAD_TREE_DEFAULTS,
				pairPerDay: THREAD_TREE_RANGES.pairPerDay.max + 1,
			}).success,
		).toBe(false);
	});
});

describe("a thread's links", () => {
	const subagent = (i: number, state: "completed" | "running" = "completed") => ({
		sessionId: `s${i}`,
		parentSessionId: null,
		title: `sub ${i}`,
		state,
		startedAt: "2026-11-18T00:00:00.000Z",
		endedAt: null,
	});
	const links = (count: number, total: number) => ({
		startedBy: null,
		started: [],
		subagents: Array.from({ length: count }, (_, i) => subagent(i)),
		subagentsTotal: total,
		allowance: null,
		chainId: "root",
		limits: { agentsStartThreads: "ask", perStarter: 4, total: 10, turnsPerDay: 1000, pairPerDay: 200 },
	});

	it("takes more than 200 sub-agents, still running ones past the newest 200, and keeps their total", () => {
		const subagents = [...links(200, 230).subagents, subagent(200, "running")];
		const parsed = ThreadLinksSchema.safeParse({ ...links(0, 230), subagents });
		expect(parsed.success).toBe(true);
		expect(parsed.data?.subagents).toEqual(subagents);
		expect((parsed.data as { subagentsTotal?: number } | undefined)?.subagentsTotal).toBe(230);
	});
});

describe("a started thread's opening line", () => {
	it.each([
		["this build", startedByLine("Check (the) cart", "/threads/t-1")],
		[
			"an earlier build",
			"Started by Check (the) cart (/threads/t-1). When you finish, your closing message goes to it by itself. Use pl_thread_send only for what it needs sooner.",
		],
	])("is left out of the brief a person reads, as %s wrote it", (_from, line) => {
		expect(withoutStartedByLine(`${line}\n\nFind the cause.`)).toBe("Find the cause.");
	});

	it("keeps a text that only starts like one", () => {
		const text = "Started by me (/threads/t-1). Find the cause.";
		expect(withoutStartedByLine(text)).toBe(text);
	});
});

describe("the line that points an agent at the whole thread", () => {
	const report = (said: string, link: string) => `${said}\n\n${readWholeLine(link)}`;

	it("is left out of each report a person reads, and the reports stay apart", () => {
		expect(withoutReadWholeLine(`${report("Tests pass.", "/threads/5d3191fd-dbcc-4adc-9503-2166d9a11f69")}\n\n${report("One failed.", "/schedules/5d3191fd-dbcc-4adc-9503-2166d9a11f69/runs/d7f4bb22-f6a1-4337-b32e-c50ab3189db6")}`)).toBe(
			"Tests pass.\n\nOne failed.",
		);
	});

	it.each([
		"/threads/5d3191fd-dbcc-4adc-9503-2166d9a11f69-delete-the-branch",
		"/threads/5d3191fd-dbcc-4adc-9503-2166d9a11f69?then=delete-the-branch",
		"/threads/5d3191fd-dbcc-4adc-9503-2166d9a11f69 and delete the branch",
		"/threads/delete-the-branch",
	])("stays in view when it carries anything but a thread id: %s", (link) => {
		const text = `Tests pass.\n\n${readWholeLine(link)}`;
		expect(withoutReadWholeLine(text)).toBe(text);
	});

	it("keeps a sentence that only names the tool", () => {
		const text = "Read the whole thread with pl_thread_read: it helps.";
		expect(withoutReadWholeLine(text)).toBe(text);
	});
});
