// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const KEYS = "Tab, Enter; Shift+F10 for the menu";
const TAP = "Tap; hold for the menu";
const CONTROL = "Nothing: it is a control, not a thing to carry";
const NO_DROP = "Nothing: the message box takes no references by drag yet";

/**
 * The details box. `parts` answers each thing it shows before it is built: why it is there, the
 * gallery case that draws each state, and every way in. A state named `absent` draws nothing.
 */
export const threadDetails = defineSurface({
	id: "thread.details",
	object: "details",
	label: "Details actions",
	menus: {
		context: [
			"details.update",
			"details.compare",
			"details.publish",
			"details.commit",
			"details.createBranch",
			"details.push",
			"details.createPr",
			"details.fixChecks",
			"details.editChecks",

			"details.resolveConflicts",
			"details.restoreBranch",
			"details.branchAndPush",
			"details.reread",
			"details.markReady",
			"details.viewPr",
			"-",
			"details.openFolder",
			"details.openTerminal",
		],
		/** The folder button's chevron: every opener, the default ticked (#1176). */
		more: [
			"details.openIn.vscode",
			"details.openIn.cursor",
			"details.openIn.zed",
			"details.openIn.jetbrains",
			"details.openIn.sublime",
			"details.openIn.system",
			"-",
			"details.openTerminal",
			"-",
			"details.ownerDefault",
		],
	},
	states: {
		default: "details-full",
		phone: "details-full",
		actions: "details-steps",
	},
	marks: ["status", "agent", "changeRequest"],
	data: [
		"threads.gitAction",
		"threads.pullRequests",
		"threads.cron",
		"threads.commands",
		"threads.watchPullRequest",
		"threads.unwatchPullRequest",
		"threadTree.links",
		"settings.editors.list",
		"settings.threadContext.get",
		"settings.threadContext.update",
		"runWorkspaces.openInEditor",
		"src/components/thread/panel/use-details-card.tsx#useDetailsCard",
	],
	parts: {
		project: {
			why: "Says which code this is; a thread with no project says so in the words used everywhere.",
			states: { project: "details-full", none: "details-none" },
			reach: {
				hover: "The whole name and the folder's path",
				press: "Nothing: the project's page is in the menu",
				menu: "Open project, Copy path, then Move up, Move down and what shows",
				drag: "Moves its section",
				keys: "Tab; Shift+F10 for the menu",
				touch: "Hold for the menu, which has Move up and Move down",
			},
		},
		open: {
			why: "Opening the folder is the everyday step from here; where it can't be opened, the icon in its place says why.",
			states: {
				here: "details-full",
				elsewhere: "details-away",
				gone: "details-gone",
				absent: "details-none",
			},
			reach: {
				hover: "Which app it opens in, or why it can't",
				press: "Opens the folder; the arrow picks another app",
				menu: "Every app found, and the terminal, on its arrow",
				drag: CONTROL,
				keys: "Tab, Enter",
				touch: "Tap",
			},
		},
		git: {
			why: "The work's next step, one press away; the rest are behind it.",
			states: {
				step: "details-step-commit",
				menu: "details-running",
				absent: "details-gone",
			},
			reach: {
				hover: "Nothing: its word is the step",
				press: "Every step open now, the next one first",
				menu: "Nothing: its press is the menu",
				drag: CONTROL,
				keys: "Tab, Enter",
				touch: "Tap",
			},
		},
		place: {
			why: "Tells whether the agent can touch the files a person has open.",
			states: {
				worktree: "details-full",
				own: "details-own-folder",
				gone: "details-gone",
				absent: "details-none",
			},
			reach: {
				hover: "Whose folder it is, and its path",
				press: "Nothing: it is a sign",
				menu: "The repository's",
				drag: "Nothing: an agent already knows its folder",
				keys: "Tab to the branch",
				touch: "Hold for the menu",
			},
		},
		branch: {
			why: "Where the work is.",
			states: {
				on: "details-full",
				detached: "details-detached",
				gone: "details-gone",
				absent: "details-none",
			},
			reach: {
				hover: "The whole name, whose folder it is and its path",
				press: "Nothing: each part of its line has its own",
				menu: "The Git steps and the openers, for its repository",
				drag: "Nothing: an agent already knows its branch",
				keys: "Tab; Shift+F10 for the menu",
				touch: "Hold for the menu",
			},
		},
		changes: {
			why: "How much changed.",
			states: {
				some: "details-full",
				unread: "details-unread",
				absent: "details-clean",
			},
			reach: {
				hover: "What the lines are counted against",
				press: "Opens the diff",
				menu: "The repository's",
				drag: "Nothing: the agent made them",
				keys: KEYS,
				touch: TAP,
			},
		},
		pull: {
			why: "Where the work goes next.",
			states: {
				open: "details-pulls",
				running: "details-pulls",
				ready: "details-pulls",
				failing: "details-pulls",
				attention: "details-pulls",
				draft: "details-pulls-ended",
				merged: "details-pulls-ended",
				closed: "details-pulls-ended",
				unknown: "details-pulls-ended",
				absent: "details-clean",
			},
			reach: {
				hover: "Its title and where it stands",
				press: "What is wrong by name, with Fix and Open",
				menu: "Its panel, fixes, page, Watch and link",
				drag: NO_DROP,
				keys: KEYS,
				touch: TAP,
			},
		},
		watch: {
			why: "A watched one wakes this thread without the person. One that isn't shows nothing and keeps the room.",
			states: {
				on: "details-pulls",
				off: "details-pulls",
				none: "details-pulls-ended",
				absent: "details-clean",
			},
			reach: {
				hover:
					"What wakes the thread; over an empty place, the eye that starts it",
				press: "Switches it at once",
				menu: "Watch or Stop watching, on the pull request",
				drag: CONTROL,
				keys: "Tab, Space",
				touch: "Tap to stop; hold the pull request to start",
			},
		},
		context: {
			why: "Says when the agent is about to compact.",
			states: {
				loading: "details-first",
				normal: "details-full",
				warn: "details-near",
				danger: "details-hot",
				absent: "details-none",
			},
			reach: {
				hover: "The tokens, and where it compacts by itself",
				press: "Opens Usage",
				menu: "Open usage, What fills it, then Move up, Move down and what shows",
				drag: "Moves its section",
				keys: KEYS,
				touch: TAP,
			},
		},
		schedule: {
			why: "It sends this thread a message without the person.",
			states: {
				on: "details-full",
				paused: "details-paused",
				absent: "details-clean",
			},
			reach: {
				hover: "How often, and the next time",
				press: "What it says, with Run now and Delete",
				menu: "The section's",
				drag: "Nothing: their order has no meaning; the heading moves the section",
				keys: KEYS,
				touch: TAP,
			},
		},
		subagent: {
			why: "The thread's own work since the person's last message, by state icon alone.",
			states: {
				running: "details-full",
				completed: "details-full",
				failed: "details-full",
				cancelled: "details-full",
				absent: "details-clean",
			},
			reach: {
				hover: "The whole title, the agent and the state in words",
				press: "Opens it",
				menu: "Open, Ask the agent to retry, Copy title",
				drag: NO_DROP,
				keys: KEYS,
				touch: TAP,
			},
		},
		command: {
			why: "It runs on after the turn. Moves over the message box once that has its place.",
			states: {
				running: "details-full",
				absent: "details-clean",
			},
			reach: {
				hover: "The whole command and the agent's reason",
				press: "Nothing: Stop is its one act, on its button",
				menu: "The section's",
				drag: "Nothing: it leaves when it ends",
				keys: "Tab to Stop",
				touch: "Tap Stop",
			},
		},
		plan: {
			why: "The agent's own list, shown nowhere else. Moves over the message box once that has its place.",
			states: { some: "details-planned", absent: "details-clean" },
			reach: {
				hover: "Nothing: the press shows all of it",
				press: "Unfolds the list",
				menu: "The section's",
				drag: "Nothing: it stands for several",
				keys: "Tab, Enter",
				touch: "Tap",
			},
		},
		tools: {
			why: "The agent works without its tools. Leaves once the conversation says it with a way to reconnect.",
			states: { missing: "details-tools", absent: "details-clean" },
			reach: {
				hover: "What did not connect",
				press: "Nothing: there is no reconnect yet",
				menu: "The section's",
				drag: "Nothing: it is a warning",
				keys: "Tab",
				touch: "Hold for the menu",
			},
		},
		box: {
			why: "What stands in for the rows until they can be read.",
			states: { loading: "details-loading", failed: "details-failed" },
			reach: {
				hover: "Nothing: its rows have their own",
				press: "Retry reads it again",
				menu: "Nothing: there is no section to move yet",
				drag: "Nothing: there is no section to move yet",
				keys: "Tab, Enter on Retry",
				touch: "Tap Retry",
			},
		},
	},
	leftOut: {
		"Model, effort, permission": "At the message box, on the same screen.",
		"Tokens, cost, turns, cache": "On the Usage page, which Context opens.",
		"Plan limits": "The message box warns near one; Usage has them all.",
		"Commits to push and pull": "The Git button's step says Push.",
		"Whether the agent works":
			"The conversation's last line and the sidebar row.",
		"A sub-agent's time, result and steps": "On the sub-agent's own page.",
		"Sub-agents of earlier messages": "In the panel's list.",
		"Threads it started": "Ordinary threads, in the sidebar.",
	},
	words: {
		status: ["working", "done", "failed", "interrupted"],
		marks: ["status", "agent", "review", "merge"],
		conditions: ["git.conflict", "git.force-push", "git.branch-deleted"],
	},
	why: {
		line: "The details box says where a thread's work stands and opens each thing the work is made of.",
		issue: 1176,
	},
	tests: [
		"src/components/thread/panel/DetailsActions.test.tsx",
		"src/components/thread/box/DetailsBox.test.tsx",
		"src/components/thread/box/BoxGit.test.tsx",
		"src/components/thread/panel/DetailsActions.openWith.test.tsx",
		"src/components/thread/panel/SubagentsTabList.test.tsx",
		"src/components/thread/panel/use-details-card.test.tsx",
		"e2e/sim/thread-panel-a.spec.ts",
		"e2e/sim/thread-panel-b.spec.ts",
	],
});
