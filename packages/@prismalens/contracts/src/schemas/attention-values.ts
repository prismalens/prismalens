// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).
import type {
	AttentionEvent,
	AttentionKind,
	NoticeGroup,
	NoticePolicy,
	NotifyPrefs,
} from "./attention.js";

export function threadNoticeBody(
	kind: AttentionKind,
	status?: string | null,
): string {
	return kind === "finished" && status === "stopped"
		? "A thread stopped."
		: THREAD_NOTICES[kind].body;
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
	mode: "notifications",
	events: { needsYou: true, finished: true, failed: true },
	when: "unfocused",
};

export function noticeGroups(
	prefs: NotifyPrefs,
): Record<NoticeGroup, NoticePolicy> {
	if (prefs.mode === "off")
		return { threads: "off", pullRequests: "off", projects: "off", app: "off" };
	return (
		prefs.groups ?? {
			threads: prefs.when === "always" ? "always" : "background",
			pullRequests: "background",
			projects: "background",
			app: "always",
		}
	);
}

export const ATTENTION_PREFS_KEY = "attention.prefs";

const automatic = {
	group: "threads",
	origin: "automatic",
	lifetime: "until-resolved",
	action: "open",
	channels: ["app", "native", "push"],
} as const;

export const THREAD_NOTICES = {
	needs_you: {
		...automatic,
		choice: "needs_you",
		severity: "request",
		channels: [...automatic.channels, "sound"],
		body: "A thread needs your answer.",
	},
	limited: {
		...automatic,
		choice: "needs_you",
		severity: "warning",
		body: "A thread reached a limit.",
	},
	blocked: {
		...automatic,
		choice: "needs_you",
		severity: "warning",
		body: "A thread is blocked.",
	},
	failed: {
		...automatic,
		choice: "failed",
		severity: "error",
		body: "A thread failed.",
	},
	finished: {
		...automatic,
		choice: "finished",
		severity: "info",
		channels: ["native", "push"],
		body: "A thread finished.",
	},
	started: {
		...automatic,
		choice: null,
		severity: "info",
		channels: [],
		body: "A thread started.",
	},
	// pl_tell_user: Home lists it until read; it announces nothing of its own.
	note: {
		...automatic,
		choice: null,
		severity: "info",
		channels: ["app"],
		body: "A thread left you a note.",
	},
} as const satisfies Record<
	AttentionKind,
	{
		choice: import("./attention.js").AttentionGroup | null;
		body: string;
		severity: string;
		channels: readonly string[];
		group: NoticeGroup;
		origin: string;
		lifetime: string;
		action: string;
	}
>;
export interface TabFacts {
	/** The tab is visible and its window has focus. */
	focused: boolean;
	/** The thread this tab shows, when it shows one. */
	viewing: string | null;
	permission: "default" | "denied" | "granted" | "unsupported";
}

export interface Decision {
	toast: boolean;
	os: boolean;
	sound: boolean;
}

const NONE: Decision = { toast: false, os: false, sound: false };

export type AttentionSignal = Pick<
	AttentionEvent,
	| "kind"
	| "id"
	| "threadId"
	| "readAt"
	| "silenced"
	| "notify"
	| "detail"
	| "resetsAt"
> & {
	thread: { follow: string | null };
	account?: string;
	occurredAt?: number;
};

export function eligibleNotice(e: AttentionSignal, prefs: NotifyPrefs) {
	const group = THREAD_NOTICES[e.kind].choice;
	const policy = noticeGroups(prefs).threads;
	if (
		!group ||
		policy === "off" ||
		!e.notify ||
		e.silenced ||
		e.readAt ||
		e.thread.follow === "mute"
	)
		return false;
	const chosen =
		group === "needs_you"
			? prefs.events.needsYou
			: group === "finished"
				? prefs.events.finished
				: prefs.events.failed;
	return chosen;
}

export function decideAttention(
	e: AttentionSignal,
	prefs: NotifyPrefs,
	tab: TabFacts,
): Decision {
	if (!eligibleNotice(e, prefs) || (e.threadId === tab.viewing && tab.focused))
		return NONE;
	const policy = noticeGroups(prefs).threads;
	const group = THREAD_NOTICES[e.kind].choice;
	if (tab.focused)
		return {
			toast: policy === "always" && group !== "finished",
			os: false,
			sound: false,
		};
	const os =
		(prefs.mode === "notifications" || prefs.mode === "both") &&
		tab.permission === "granted";
	// Sound is for needs-you only.
	const sound =
		e.kind === "needs_you" && (prefs.mode === "sound" || prefs.mode === "both");
	return { toast: false, os, sound };
}
