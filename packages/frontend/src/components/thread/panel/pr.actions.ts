// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ChevronsDownUp,
	ChevronsUpDown,
	Link2,
	MessageSquare,
	PanelRight,
	RefreshCw,
	Reply,
	RotateCw,
	ScrollText,
	SquareArrowOutUpRight,
	Wrench,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** The thread's change request in its header chip. */
export interface PrCtx {
	url: string;
	openPanel: () => void;
	refresh: () => void;
	/** Sends the request in this thread, or opens it for editing. */
	draftFix: (edit?: boolean) => void;
	/** Opens its failing checks, where a new thread can fix them. */
	fixChecks: () => void;
	/** Opens its open review comments, where a new thread can address them. */
	fixComments: () => void;
	facts: Facts<"hasUrl" | "refreshable" | "failing" | "own" | "comments">;
}

declare module "@/components/kit/actions" {
	interface IntegrationCapabilities {
		/** The host's adapter runs a check or job again (`PullRequest.can`). */
		rerunCheck: true;
	}
}

/** One check or pipeline job in the change-request view. */
export interface CheckCtx {
	url: string;
	toggleLog: () => void;
	/** Shows the whole log in the panel. */
	showFull: () => void;
	draftFix: (edit?: boolean) => void;
	/** Previews a new thread that fixes it (#1176). */
	fixThread: () => void;
	/** Asks to re-run it on the host, behind a confirm. */
	rerun: () => void;
	facts: Facts<CheckFact>;
}

type CheckFact =
	| "hasUrl"
	| "failing"
	| "running"
	| "hasLog"
	| "logOpen"
	| "canFull"
	| "fixable"
	| "own"
	| "rerunnable"
	| "rerunWait"
	| "rerunOff";

/** One review thread in the change-request view: a person replies; the agent is asked to fix. */
export interface ReviewCtx {
	resolution?: { key: string; resolved: boolean; run: () => Promise<void> };
	url: string;
	reply: () => void;
	draftFix: (edit?: boolean) => void;
	fixThread: () => void;
	facts: Facts<"hasUrl" | "open" | "own" | "canResolve">;
}

export const reviewObject = defineObject<
	ReviewCtx,
	"hasUrl" | "open" | "own" | "canResolve"
>("review");

/** Opens and focuses the thread's Reply box; the post itself is the box's button. */
export const reviewReply = defineAction({
	id: "review.reply",
	feature: "pull-requests",
	label: "Reply",
	icon: Reply,
	when: (f) => !!f.is?.open,
	run: (c) => c.reply(),
});

export const reviewResolve = defineAction({
	id: "review.resolve",
	feature: "pull-requests",
	label: (c: ReviewCtx) => (c.resolution?.resolved ? "Reopen" : "Resolve"),
	icon: MessageSquare,
	when: (f) => !!f.is?.canResolve,
	target: (c) => c.resolution?.key ?? c.url,
	run: (c) => c.resolution?.run(),
});

export const reviewFixThread = defineAction({
	id: "review.fixThread",
	feature: "pull-requests",
	label: "Fix in a new thread",
	icon: Wrench,
	when: (f) => !!f.is?.open,
	run: (c) => c.fixThread(),
});

/** Only a thread on the PR's branch can push the fix it is asked for (#1176 D5). */
export const reviewDraftFix = defineAction({
	id: "review.draftFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Ask the agent to fix",
	icon: MessageSquare,
	when: (f) => !!f.is?.open && !!f.is?.own,
	run: (c) => c.draftFix(),
});
export const reviewEditFix = defineAction({
	id: "review.editFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Edit first",
	icon: MessageSquare,
	when: (f) => !!f.is?.open && !!f.is?.own,
	run: (c) => c.draftFix(true),
});

export const reviewOpenHost = defineAction({
	id: "review.openHost",
	feature: "pull-requests",
	label: "Reply on the host",
	icon: SquareArrowOutUpRight,
	when: (f) => !!f.is?.hasUrl,
	run: (c) => void window.open(c.url, "_blank", "noreferrer"),
});

/** The pr object: the context its actions run with and the states they test. */
export const prObject = defineObject<
	PrCtx,
	"hasUrl" | "refreshable" | "failing" | "own" | "comments"
>("pr");

/** The check object: the context its actions run with and the states they test. */
export const checkObject = defineObject<CheckCtx, CheckFact>("check");

export const prOpenPanel = defineAction({
	id: "pr.openPanel",
	feature: "pull-requests",
	label: "Open in the panel",
	icon: PanelRight,
	run: (c) => c.openPanel(),
});

export const prDraftFix = defineAction({
	id: "pr.draftFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Ask the agent to fix",
	icon: MessageSquare,
	when: (f) => !!f.is?.failing && !!f.is?.own,
	run: (c) => c.draftFix(),
});
export const prEditFix = defineAction({
	id: "pr.editFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Edit first",
	icon: MessageSquare,
	when: (f) => !!f.is?.failing && !!f.is?.own,
	run: (c) => c.draftFix(true),
});

export const prFixChecks = defineAction({
	id: "pr.fixChecks",
	feature: "pull-requests",
	label: "Fix checks in a new thread",
	icon: Wrench,
	when: (f) => !!f.is?.failing,
	run: (c) => c.fixChecks(),
});

export const prFixComments = defineAction({
	id: "pr.fixComments",
	feature: "pull-requests",
	label: "Fix comments in a new thread",
	icon: Wrench,
	when: (f) => !!f.is?.comments,
	run: (c) => c.fixComments(),
});

export const prOpenHost = defineAction({
	id: "pr.openHost",
	feature: "pull-requests",
	label: "Open on the host",
	icon: SquareArrowOutUpRight,
	when: (f) => !!f.is?.hasUrl,
	run: (c) => void window.open(c.url, "_blank", "noreferrer"),
});

export const prCopyLink = defineAction({
	id: "pr.copyLink",
	feature: "pull-requests",
	label: "Copy link",
	icon: Link2,
	when: (f) => !!f.is?.hasUrl,
	run: (c) => void copyText(c.url),
});

export const prRefresh = defineAction({
	id: "pr.refresh",
	feature: "pull-requests",
	label: "Refresh",
	icon: RefreshCw,
	when: (f) => !!f.is?.refreshable,
	target: (c) => c.url,
	run: (c) => c.refresh(),
});

export const checkToggleLog = defineAction({
	id: "check.toggleLog",
	feature: "pull-requests",
	label: (c: CheckCtx) => (c.facts.is?.logOpen ? "Hide the log" : "Open log"),
	icon: (c: CheckCtx) =>
		c.facts.is?.logOpen ? ChevronsDownUp : ChevronsUpDown,
	when: (f) => !!f.is?.hasLog,
	run: (c) => c.toggleLog(),
});

/** Listed on every check, so the menu reads the same; only a failing one has something to fix. */
export const checkFixThread = defineAction({
	id: "check.fixThread",
	feature: "pull-requests",
	label: "Fix in a new thread",
	icon: Wrench,
	disabled: (f) =>
		f.is?.fixable
			? false
			: f.is?.failing
				? "Cancelled"
				: f.is?.running
					? "Running"
					: "Passed",
	run: (c) => c.fixThread(),
});

/** Only a thread on the PR's branch can push the fix it is asked for (#1176 D5). */
export const checkDraftFix = defineAction({
	id: "check.draftFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Ask the agent to fix",
	icon: MessageSquare,
	when: (f) => !!f.is?.failing && !!f.is?.own,
	run: (c) => c.draftFix(),
});
export const checkEditFix = defineAction({
	id: "check.editFix",
	feature: "pull-requests",
	executor: "agent",
	label: "Edit first",
	icon: MessageSquare,
	when: (f) => !!f.is?.failing && !!f.is?.own,
	run: (c) => c.draftFix(true),
});

export const checkRerun = defineAction({
	id: "check.rerun",
	feature: "pull-requests",
	label: "Re-run",
	icon: RotateCw,
	when: (f) => !!f.is?.failing && !!f.can?.rerunCheck,
	disabled: (f) =>
		f.is?.rerunWait
			? "Its workflow is still running"
			: !f.is?.rerunnable
				? "Can't re-run this one"
				: f.is?.rerunOff
					? "Re-run is off"
					: false,
	run: (c) => c.rerun(),
});

/** The whole log in the panel, so reading CI never sends the person to the host (#1101 parity). */
export const checkFullLog = defineAction({
	id: "check.fullLog",
	feature: "pull-requests",
	label: "Show the full log",
	icon: ScrollText,
	when: (f) => !!f.is?.canFull,
	run: (c) => c.showFull(),
});

export const checkOpenLog = defineAction({
	id: "check.openLog",
	feature: "pull-requests",
	label: "Open on the host",
	icon: SquareArrowOutUpRight,
	when: (f) => !!f.is?.hasUrl,
	run: (c) => void window.open(c.url, "_blank", "noreferrer"),
});
