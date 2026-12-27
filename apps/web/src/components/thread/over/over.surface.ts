// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const KEYS = "Tab, Enter; Shift+F10 for the menu";
const TAP = "Tap; hold for the menu";
const SEVERAL = "Nothing: it stands for several";
const SHOWS = "Nothing: the press shows it all";

/**
 * The line over the message box: what goes on beside the conversation. Each part has a place of
 * its own in room that is always kept, so one coming or going moves nothing.
 */
export const threadOver = defineSurface({
	id: "thread.over",
	object: "details",
	label: "What goes on beside the conversation",
	menus: {
		context: [
			"details.showCommands",
			"details.copyCommand",
			"details.showWatches",
			"details.unwatchAll",
			"details.showPlan",
			"details.copyPlan",
		],
	},
	states: {
		default: "over-all",
		phone: "over-all",
	},
	marks: [],
	data: [
		"threads.commands",
		"threads.stopCommand",
		"threads.watchPullRequest",
		"threads.unwatchPullRequest",
	],
	parts: {
		tools: {
			why: "The agent works without PrismaLens's tools, and one press starts it with them again.",
			states: { missing: "over-tools", absent: "over-all" },
			reach: {
				hover: "What did not connect, and what the press does",
				press: "Starts a turn, which connects them again",
				menu: "Nothing: its press is its one act",
				drag: "Nothing: it is a warning",
				keys: "Tab, Enter",
				touch: "Tap",
			},
		},
		commands: {
			why: "They run on after the turn. Shows the newest, and how many more.",
			states: {
				one: "over-one",
				several: "over-all",
				unread: "over-unread",
				absent: "over-none",
			},
			reach: {
				hover: SHOWS,
				press:
					"Each in full with the agent's reason, how long it has run, and Stop",
				menu: "Show commands, Copy the newest",
				drag: SEVERAL,
				keys: KEYS,
				touch: TAP,
			},
		},
		watches: {
			why: "The thread may start again by itself, also while it rests.",
			states: { some: "over-all", absent: "over-none" },
			reach: {
				hover: SHOWS,
				press: "The open pull requests, each with its eye",
				menu: "Show watches, Stop watching all",
				drag: SEVERAL,
				keys: KEYS,
				touch: TAP,
			},
		},
		plan: {
			why: "The agent's own list, shown nowhere else.",
			states: { some: "over-all", absent: "over-none" },
			reach: {
				hover: SHOWS,
				press: "The list",
				menu: "Show plan, Copy plan",
				drag: SEVERAL,
				keys: KEYS,
				touch: TAP,
			},
		},
	},
	leftOut: {
		"A command's last lines":
			"PrismaLens keeps them on disk and has no way to ask for them yet.",
		"A command that ended": "It is in the conversation.",
		"Waiting messages": "In the conversation, where they will be read.",
		Schedules: "In the details box: they hold still between turns.",
	},
	words: { status: [], marks: [], conditions: [] },
	why: {
		line: "What an agent keeps going beside the conversation stands over the message box, where a person acts on it.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/over/OverLine.test.tsx",
		"src/components/thread/over/over.parts.test.tsx",
	],
});
