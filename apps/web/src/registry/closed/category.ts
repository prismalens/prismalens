// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/wire/registry";

interface Category {
	title: string;
	area: string;
	/**
	 * The survey folder of reference screens a judge compares it with, or "none" when the
	 * survey has no shot of it; `judge-pack` refuses a kit that has neither (#1101 Scores).
	 */
	reference: string;
}

/** #1101's scored categories, by number; `pnpm registry render bar` writes its index from here. */
export const categories = defineClosed(
	"category",
	[
		"1",
		"2",
		"3",
		"4",
		"5",
		"6",
		"7",
		"8",
		"9",
		"10",
		"11",
		"12",
		"13",
		"14",
		"15",
		"16",
		"17",
		"18",
		"19",
		"20",
		"21",
		"22",
		"23",
	] as const,
	{
		"1": {
			title: "Thread list",
			area: "Threads and attention",
			reference: "01-thread-list",
		},
		"2": {
			title: "Thread statuses",
			area: "Threads and attention",
			reference: "01-thread-list",
		},
		"3": {
			title: "Away view and catching up",
			area: "Threads and attention",
			reference: "10-away-and-notifications",
		},
		"4": {
			title: "Notifications",
			area: "Threads and attention",
			reference: "10-away-and-notifications",
		},
		"5": {
			title: "Phone (web page at 390 px)",
			area: "Threads and attention",
			reference: "none",
		},
		"6": {
			title: "Composer menus",
			area: "Composer and asks",
			reference: "02-composer-menus",
		},
		"7": {
			title: "Chips, attachments and editing keys",
			area: "Composer and asks",
			reference: "02-composer-menus",
		},
		"8": {
			title: "Asks and approvals, including from another thread",
			area: "Composer and asks",
			reference: "09-asks-approvals",
		},
		"9": {
			title: "Tool rows",
			area: "Transcript",
			reference: "03-tool-rows",
		},
		"10": {
			title: "Sub-agents, threads that start threads, and messages",
			area: "Transcript",
			reference: "04-subagents",
		},
		"11": {
			title: "Context",
			area: "Transcript",
			reference: "06-context",
		},
		"12": {
			title: "Long threads on a patchy network",
			area: "Transcript",
			reference: "13-extras",
		},
		"13": {
			title: "Transcript find",
			area: "Transcript",
			reference: "13-extras",
		},
		"14": {
			title: "Transcript rail",
			area: "Transcript",
			reference: "13-extras",
		},
		"15": {
			title: "PR and checks",
			area: "Work products",
			reference: "07-pr-and-checks",
		},
		"16": {
			title: "Diff and files",
			area: "Work products",
			reference: "08-diff-and-files",
		},
		"17": {
			title: "Usage and limits, including API-key failures",
			area: "Limits, settings and the rest",
			reference: "05-limits-and-usage",
		},
		"18": {
			title: "Settings",
			area: "Limits, settings and the rest",
			reference: "12-settings",
		},
		"19": {
			title: "Command palette",
			area: "Limits, settings and the rest",
			reference: "13-extras",
		},
		"20": {
			title: "Thread menu",
			area: "Limits, settings and the rest",
			reference: "13-extras",
		},
		"21": {
			title: "Terminal, browser and files panes",
			area: "Limits, settings and the rest",
			reference: "08-diff-and-files",
		},
		"22": {
			title: "Scheduled tasks",
			area: "Limits, settings and the rest",
			reference: "13-extras",
		},
		"23": {
			title: "Error notices",
			area: "Limits, settings and the rest",
			reference: "05-limits-and-usage",
		},
	} satisfies Record<string, Category>,
);

export type CategoryId = (typeof categories.members)[number];
