// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, and without the tools' long descriptions: the shell reads only what a tool
// shows as (its kind, labels and tally), so first paint stays small (#1130).
import { plToolName } from "./investigation-values.js";

export const TOOL_KINDS = [
	"lookup",
	"search",
	"file",
	"evidence",
	"hypothesis",
	"publish",
	"report",
	"thread",
	"ask",
	"watch",
	"schedule",
	"run",
	"browse",
] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/** How a PrismaLens tool shows: its kind, its labels by state and its tally words. */
export interface ToolFace {
	kind: ToolKind;
	label: { step: string; ask?: string; running?: string; done?: string };
	tally?: readonly [one: string, many: string, verb: string];
	/**
	 * Housekeeping: a read, or a record of PrismaLens's own that asks nothing of the person.
	 * Letting it run leaves no "Allowed at" line; a tool that does something for them has none.
	 */
	quiet?: true;
}

/** Every PrismaLens tool's face by name; `tools.ts` adds each one's description and access. */
export const PL_TOOL_FACES = {
	pl_artifact_publish: {
		kind: "publish",
		label: {
			step: "Published a page",
			ask: "Publish a page",
			running: "Publishing",
			done: "Published",
		},
		tally: ["page", "pages", "published"],
	},
	pl_ask_user: {
		kind: "ask",
		label: {
			step: "Asked you a question",
			ask: "Ask you",
			running: "Asking you",
			done: "Asked you",
		},
		tally: ["question", "questions", "asked"],
	},
	pl_secret_request: {
		kind: "ask",
		label: {
			step: "Asked you for a secret",
			ask: "Ask for a secret",
			running: "Asking you for",
			done: "Asked you for",
		},
		tally: ["secret", "secrets", "asked for"],
	},
	pl_attachments_list: {
		kind: "file",
		quiet: true,
		label: { step: "Listed attached files" },
	},
	pl_attachment_read: {
		kind: "file",
		quiet: true,
		label: {
			step: "Read an attached file",
			ask: "Read an attachment",
			running: "Reading attachment",
			done: "Read attachment",
		},
	},
	pl_cron_create: {
		kind: "schedule",
		label: {
			step: "Scheduled a recurring prompt",
			ask: "Create a schedule",
			running: "Scheduling",
			done: "Scheduled",
		},
		tally: ["prompt", "prompts", "scheduled"],
	},
	pl_cron_list: {
		kind: "schedule",
		quiet: true,
		label: { step: "Listed scheduled prompts" },
	},
	pl_usage_read: {
		kind: "lookup",
		quiet: true,
		label: { step: "Read agent usage and limits" },
	},
	pl_cron_delete: {
		kind: "schedule",
		label: { step: "Deleted a scheduled prompt" },
	},
	pl_propose_action: {
		kind: "ask",
		label: { step: "Proposed a change" },
	},
	pl_project_add: {
		kind: "ask",
		label: { step: "Asked to add a project" },
	},
	pl_run_status: {
		kind: "lookup",
		quiet: true,
		label: { step: "Checked the run" },
	},
	pl_thread_start: {
		kind: "thread",
		label: {
			step: "Started a thread",
			ask: "Start a thread",
			running: "Starting thread",
			done: "Started thread",
		},
		tally: ["thread", "threads", "started"],
	},
	pl_thread_send: {
		kind: "thread",
		label: {
			step: "Messaged a thread",
			ask: "Send a message to a thread",
			running: "Messaging",
			done: "Messaged",
		},
		tally: ["message", "messages", "sent"],
	},
	pl_thread_stop: {
		kind: "thread",
		label: {
			step: "Stopped threads",
			ask: "Stop threads",
			running: "Stopping",
			done: "Stopped",
		},
	},
	pl_thread_rewind: {
		kind: "thread",
		label: {
			step: "Rewound a thread",
			ask: "Edit a thread's message and run it again",
			running: "Rewinding",
			done: "Rewound",
		},
	},
	pl_thread_batch: {
		kind: "thread",
		label: {
			step: "Changed several threads",
			ask: "Stop, settle, archive or delete several threads",
			running: "Changing threads",
			done: "Changed threads",
		},
	},
	pl_citation_read: {
		kind: "thread",
		quiet: true,
		label: {
			step: "Read a cited message",
			ask: "Read a cited message",
			running: "Reading cited message",
			done: "Read cited message",
		},
	},
	pl_catalog: {
		kind: "lookup",
		quiet: true,
		label: { step: "Looked up agents and limits" },
	},
	pl_thread_list: {
		kind: "thread",
		quiet: true,
		label: { step: "Listed threads" },
	},
	pl_thread_wait: {
		kind: "thread",
		quiet: true,
		label: {
			step: "Waiting for threads",
			running: "Waiting for",
			done: "Waiting for",
		},
	},
	pl_thread_read: {
		kind: "thread",
		quiet: true,
		label: {
			step: "Read a thread",
			ask: "Read a thread",
			running: "Reading",
			done: "Read",
		},
	},
	pl_thread_title: {
		kind: "thread",
		quiet: true,
		label: {
			step: "Set the thread name",
			ask: "Name this thread",
			running: "Naming this thread",
			done: "Named this thread",
		},
	},
	pl_command_start: {
		kind: "run",
		label: {
			step: "Started a background command",
			ask: "Run a background command",
			running: "Starting",
			done: "Started",
		},
		tally: ["command", "commands", "started"],
	},
	pl_command_read: {
		kind: "run",
		label: { step: "Checked a command" },
		quiet: true,
	},
	pl_command_stop: {
		kind: "run",
		label: {
			step: "Stopped a command",
			ask: "Stop a command",
			running: "Stopping a command",
			done: "Stopped a command",
		},
	},
	pl_wakeup_schedule: {
		kind: "schedule",
		label: {
			step: "Scheduled a wake up",
			ask: "Schedule a wake-up",
			running: "Scheduling a wake",
			done: "Scheduled a wake",
		},
		tally: ["wake", "wakes", "scheduled"],
	},
	pl_turn_revert: {
		kind: "watch",
		label: {
			step: "Queued turn undo",
			ask: "Undo a turn",
			running: "Queuing turn undo",
			done: "Queued",
		},
		tally: ["turn", "turns", "queued"],
	},
	pl_pr_create: {
		kind: "watch",
		label: {
			step: "Created a pull request",
			ask: "Create a pull request",
			running: "Creating a pull request",
			done: "Created",
		},
		tally: ["PR", "PRs", "created"],
	},
	pl_pr_update: {
		kind: "watch",
		label: {
			step: "Updated a pull request",
			ask: "Update a pull request",
			running: "Updating",
			done: "Updated",
		},
		tally: ["PR", "PRs", "updated"],
	},
	pl_pr_finish: {
		kind: "watch",
		label: {
			step: "Updated a pull request",
			ask: "Update a pull request",
			running: "Updating",
			done: "Updated",
		},
		tally: ["PR", "PRs", "updated"],
	},
	pl_pr_link: {
		kind: "watch",
		label: {
			step: "Linked a pull request",
			ask: "Link a change request",
			running: "Linking",
			done: "Linked",
		},
		tally: ["PR", "PRs", "linked"],
	},
	pl_pr_watch: {
		kind: "watch",
		label: {
			step: "Watched a pull request",
			ask: "Watch a change request",
			running: "Starting to watch",
			done: "Watching",
		},
		tally: ["PR", "PRs", "watched"],
	},
	pl_pr_unwatch: {
		kind: "watch",
		label: {
			step: "Stopped watching a pull request",
			ask: "Stop watching a change request",
			running: "Stopping the watch on",
			done: "Stopped watching",
		},
	},
	pl_pr_subscribe: {
		kind: "watch",
		label: {
			step: "Subscribed to a pull request",
			ask: "Subscribe to a change request",
			running: "Subscribing to",
			done: "Subscribed to",
		},
		tally: ["PR", "PRs", "subscribed to"],
	},
	pl_pr_unsubscribe: {
		kind: "watch",
		label: {
			step: "Unsubscribed from a pull request",
			running: "Unsubscribing from",
			done: "Unsubscribed from",
		},
	},
	pl_pr_subscriptions: {
		kind: "watch",
		quiet: true,
		label: { step: "Read PR subscriptions" },
	},
	pl_browser_navigate: {
		kind: "browse",
		label: { step: "Went to a page", ask: "Open a page" },
	},
	pl_browser_snapshot: {
		kind: "browse",
		quiet: true,
		label: { step: "Read a page", ask: "Read the page" },
	},
	pl_browser_screenshot: {
		kind: "browse",
		quiet: true,
		label: { step: "Looked at a page" },
	},
	pl_browser_act: {
		kind: "browse",
		label: { step: "Acted on a page" },
	},
	pl_browser_tabs: {
		kind: "browse",
		label: { step: "Used browser tabs", ask: "Switch browser tabs" },
	},
	pl_browser_console: {
		kind: "browse",
		quiet: true,
		label: { step: "Read a page console" },
	},
	pl_browser_network: {
		kind: "browse",
		quiet: true,
		label: { step: "Read page requests" },
	},
	pl_browser_run_script: {
		kind: "browse",
		label: { step: "Ran a page script", ask: "Run a script on the page" },
	},
	pl_tools_search: {
		kind: "search",
		quiet: true,
		label: { step: "Searched PrismaLens tools" },
	},
	pl_tools_call: {
		kind: "run",
		quiet: true,
		label: { step: "Ran a PrismaLens tool" },
	},
} as const satisfies Record<string, ToolFace>;

export type PlToolName = keyof typeof PL_TOOL_FACES;

/** A PrismaLens tool's face by its current or legacy name; undefined for any other tool. */
export function plToolFace(name: string): ToolFace | undefined {
	const n = plToolName(name);
	return Object.hasOwn(PL_TOOL_FACES, n)
		? PL_TOOL_FACES[n as PlToolName]
		: undefined;
}

/** `browser_run_script` → "Browser run script": another server's tool, never its raw id. */
export function humanizeTool(id: string): string {
	const words = id
		.replace(/^pl_/, "")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_\-.]+/g, " ")
		.trim()
		.toLowerCase();
	return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
}
