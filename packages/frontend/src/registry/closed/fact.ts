// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/registry";

/**
 * Where on a screen a fact can show. `match` is the CSS an element's nearest region answers
 * to, tried in this order; `facts` is what the region declares it shows. `pnpm sim
 * judge-evidence` reads both from the manifest (#1101, one fact one place).
 */
export type FactPlace =
	| "sidebar.row"
	| "sidebar.card"
	| "home.card"
	| "list.row"
	| "thread.header"
	| "thread.box"
	| "thread.panel"
	| "strip"
	| "composer"
	| "transcript"
	| "page";

export type FactId =
	| "title"
	| "status"
	| "agent"
	| "model"
	| "effort"
	| "speed"
	| "access"
	| "host"
	| "folder"
	| "project"
	| "branch"
	| "changes"
	| "pr"
	| "cause"
	| "next"
	| "context"
	| "cost"
	| "usage"
	| "startedBy"
	| "schedule"
	| "activity";

interface Place {
	title: string;
	match: string;
	facts: readonly FactId[];
}

export const factPlaces = defineClosed(
	"factPlace",
	[
		"sidebar.row",
		"sidebar.card",
		"home.card",
		"list.row",
		"thread.header",
		"thread.box",
		"thread.panel",
		"strip",
		"composer",
		"transcript",
		"page",
	] as const,
	{
		"sidebar.row": {
			title: "A thread's row in the sidebar",
			match: '[data-testid="thread-row-wrap"]',
			facts: [
				"title",
				"status",
				"agent",
				"cause",
				"startedBy",
				"activity",
				"project",
				"branch",
				"pr",
			],
		},
		"sidebar.card": {
			title:
				"The card beside a sidebar row the pointer rests on, and its PR list",
			match: '[data-testid="row-rest-card"], [data-testid="row-pr-list"]',
			facts: ["status", "agent", "project", "branch", "pr"],
		},
		"home.card": {
			title: "A card or row on Home, and the Needs you badge with its list",
			match:
				'[data-testid="home-needs-card"], [data-needs-badge], [data-testid="needs-popover"], [data-testid="home"]',
			facts: ["title", "status", "agent", "cause", "activity", "project"],
		},
		"list.row": {
			title: "A row on the changes page",
			match: '[data-testid="event-row"]',
			facts: ["title", "status", "cause", "activity", "project"],
		},
		"thread.header": {
			title: "The thread page's top bar",
			match: "header[data-title-row]",
			facts: ["title", "status", "pr", "project"],
		},
		"thread.box": {
			title: "The thread page's top-right box",
			match: '[data-testid="details-card"]',
			facts: [
				"host",
				"folder",
				"branch",
				"changes",
				"pr",
				"schedule",
				"context",
				"cost",
				"usage",
			],
		},
		"thread.panel": {
			title: "The thread page's right panel",
			match: '[data-testid="thread-panel"]',
			facts: ["pr", "branch", "changes", "agent", "model", "host", "folder"],
		},
		strip: {
			title: "A status strip over the box (limit, blocked, failed)",
			match: "[data-strip]",
			facts: ["status", "cause", "usage", "next"],
		},
		composer: {
			title: "The message box and its pickers",
			match:
				'[data-testid="thread-composer"], [data-testid="docked-composer"], form:has([data-testid="agent-picker"])',
			facts: ["agent", "model", "effort", "speed", "access", "context"],
		},
		transcript: {
			title: "The transcript",
			match: '[data-testid="transcript"], [data-testid="windowed-transcript"]',
			facts: ["startedBy", "cause", "next", "status"],
		},
		page: {
			title: "Anywhere else on the page",
			match: "body",
			facts: [],
		},
	} satisfies Record<FactPlace, Place>,
);

interface Fact {
	label: string;
	/** The region it lives in best when two show it; a fix moves it there, never out of the transcript's own words. */
	home: FactPlace;
	/** Repeats kept on purpose: the pair of places, and why both show it. */
	repeats?: readonly { places: readonly [FactPlace, FactPlace]; why: string }[];
}

const LIST_NAMES_ITS_ROWS =
	"A list page names and marks its own rows; the sidebar stays the same on every page.";

/** The card has no link, so on Home its facts read as Home's own. */
const CARD_SPELLS_ROW =
	"The resting card spells out the row under the pointer, and closes when the pointer leaves.";

const ROW_MIRRORS_PAGE =
	"The active row reads like its siblings while you move between threads; the page names what is open.";

/** The facts a screen shows; each element that renders one carries `data-fact` through the kit. */
export const facts = defineClosed(
	"fact",
	[
		"title",
		"status",
		"agent",
		"model",
		"effort",
		"speed",
		"access",
		"host",
		"folder",
		"project",
		"branch",
		"changes",
		"pr",
		"cause",
		"next",
		"context",
		"cost",
		"usage",
		"startedBy",
		"schedule",
		"activity",
	] as const,
	{
		title: {
			label: "Thread title",
			home: "thread.header",
			repeats: [
				{ places: ["sidebar.row", "thread.header"], why: ROW_MIRRORS_PAGE },
				{
					places: ["sidebar.row", "home.card"],
					why: "A Needs-you card names the thread its action acts on; its other facts stay in the row.",
				},
				{ places: ["sidebar.row", "list.row"], why: LIST_NAMES_ITS_ROWS },
			],
		},
		status: {
			label: "Status",
			home: "thread.header",
			repeats: [
				{ places: ["sidebar.row", "thread.header"], why: ROW_MIRRORS_PAGE },
				{
					places: ["sidebar.row", "strip"],
					why: "A strip is the status's action; the row keeps the list scannable.",
				},
				{ places: ["sidebar.row", "list.row"], why: LIST_NAMES_ITS_ROWS },
				{ places: ["sidebar.row", "sidebar.card"], why: CARD_SPELLS_ROW },
				{ places: ["sidebar.card", "home.card"], why: CARD_SPELLS_ROW },
				{
					places: ["thread.header", "transcript"],
					why: "The transcript records how a turn ended; the header says where the thread stands now, and the two can differ.",
				},
				{
					places: ["thread.header", "home.card"],
					why: "The Needs you badge shows the most urgent status waiting across threads; the header says where this thread stands.",
				},
			],
		},
		agent: {
			label: "Agent",
			home: "composer",
			repeats: [
				{ places: ["sidebar.row", "composer"], why: ROW_MIRRORS_PAGE },
				{ places: ["sidebar.row", "sidebar.card"], why: CARD_SPELLS_ROW },
				{ places: ["sidebar.card", "composer"], why: CARD_SPELLS_ROW },
				{
					places: ["composer", "thread.box"],
					why: "The Context row wears the mark of the agent it measures; the composer's names the agent the next message goes to.",
				},
			],
		},
		model: { label: "Model", home: "composer" },
		effort: { label: "Effort", home: "composer" },
		speed: { label: "Speed", home: "composer" },
		access: { label: "Permission mode", home: "composer" },
		host: { label: "Host", home: "thread.box" },
		folder: { label: "Folder or worktree", home: "thread.box" },
		project: {
			label: "Project",
			home: "thread.header",
			repeats: [
				{ places: ["sidebar.row", "thread.header"], why: ROW_MIRRORS_PAGE },
				{ places: ["sidebar.row", "sidebar.card"], why: CARD_SPELLS_ROW },
			],
		},
		branch: {
			label: "Branch",
			home: "thread.box",
			repeats: [
				{ places: ["sidebar.row", "sidebar.card"], why: CARD_SPELLS_ROW },
			],
		},
		changes: { label: "Changes", home: "thread.box" },
		pr: {
			label: "PR or MR",
			home: "thread.box",
			repeats: [
				{ places: ["sidebar.row", "sidebar.card"], why: CARD_SPELLS_ROW },
			],
		},
		cause: {
			label: "Cause",
			home: "transcript",
			repeats: [{ places: ["sidebar.row", "strip"], why: ROW_MIRRORS_PAGE }],
		},
		next: { label: "Next step", home: "transcript" },
		context: {
			label: "Context window",
			home: "composer",
			repeats: [
				{
					places: ["thread.box", "composer"],
					why: "The meter warns where a message is written; the box holds the numbers and opens it.",
				},
			],
		},
		cost: { label: "Cost", home: "thread.box" },
		usage: {
			label: "Usage limit",
			home: "strip",
			repeats: [
				{
					places: ["thread.box", "strip"],
					why: "The strip is the limit's action once it is reached; the box shows how much is left before.",
				},
			],
		},
		startedBy: { label: "Started by", home: "sidebar.row" },
		schedule: { label: "Schedule", home: "thread.box" },
		activity: { label: "Last activity", home: "sidebar.row" },
	} satisfies Record<FactId, Fact>,
);
