// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	CreditCard,
	Gauge,
	HardDrive,
	KeyRound,
	LogIn,
	MessageSquareReply,
	Play,
	RotateCw,
	SquareArrowOutUpRight,
	Wrench,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/**
 * A thread that needs you, on a Home card or in the list: each status names its
 * one fix by id (`fix` in kit `STATUS_DEFS`), so every surface offers the same one.
 */
export interface NeedsCtx {
	/** Opens the ask beside the card, answerable in place. */
	answer: () => void;
	/** Settings, Agent, at the thread's agent. */
	updateKey: () => void;
	/** The provider's billing or limits page. */
	account: () => void;
	/** That page's name, "Open Anthropic limits": PrismaLens can't change the cap itself. */
	accountLabel: string;
	/** Settings, Runs, where workspaces are listed by size and removed. */
	freeSpace: () => void;
	/** The agent's own sign-in command, e.g. `opencode auth login`. */
	signInCommand: string | null;
	retryNow: () => void;
	/** Queues a message to the thread's own agent. */
	tell: (text: string) => void;
	/** The PR whose checks failed the thread, when its number is known. */
	checksOn: number | null;
	/** Picks up a run PrismaLens's restart cut off. */
	resume: () => void;
	open: () => void;
	facts: Facts<NeedsState>;
}

/**
 * `ask`: an ask waits here; `key`, `credit`, `cap`: the stop cause's registered fix (`stopCause`),
 * the last two only with a known account page; `disk`: no disk left; `interrupted`: a restart cut it off;
 * `failed`: its run failed; `checks`: its PR's checks did.
 */
export type NeedsState =
	| "ask"
	| "key"
	| "credit"
	| "cap"
	| "busy"
	| "disk"
	| "signIn"
	| "interrupted"
	| "failed"
	| "checks";

/** The needs object: the context its actions run with and the states they test. */
export const needsObject = defineObject<NeedsCtx, NeedsState>("needs");

export const needsAnswer = defineAction({
	id: "needs.answer",
	label: "Answer",
	icon: MessageSquareReply,
	when: (f) => !!f.is?.ask,
	run: (c) => c.answer(),
});

export const needsUpdateKey = defineAction({
	id: "needs.updateKey",
	label: "Update key",
	icon: KeyRound,
	when: (f) => !!f.is?.key,
	run: (c) => c.updateKey(),
});

export const needsAddCredit = defineAction({
	id: "needs.addCredit",
	label: (c) => c.accountLabel,
	icon: CreditCard,
	when: (f) => !!f.is?.credit,
	run: (c) => c.account(),
});

export const needsRaiseCap = defineAction({
	id: "needs.raiseCap",
	label: (c) => c.accountLabel,
	icon: Gauge,
	when: (f) => !!f.is?.cap,
	run: (c) => c.account(),
});

export const needsFreeSpace = defineAction({
	id: "needs.freeSpace",
	label: "Free space",
	icon: HardDrive,
	when: (f) => !!f.is?.disk,
	run: (c) => c.freeSpace(),
});

export const needsSignIn = defineAction({
	id: "needs.signIn",
	// Names the command, so the card says what to run in a terminal before Retry.
	label: (c) => `Copy ${c.signInCommand ?? "sign-in command"}`,
	icon: LogIn,
	when: (f) => !!f.is?.signIn,
	run: (c) => void (c.signInCommand && copyText(c.signInCommand)),
});

export const needsRetryNow = defineAction({
	id: "needs.retryNow",
	label: "Retry now",
	icon: RotateCw,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.retryNow(),
});

export const needsRetry = defineAction({
	id: "needs.retry",
	label: "Retry",
	icon: RotateCw,
	when: (f) => !!f.is?.failed,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.tell("Try that again."),
});

export const needsFixChecks = defineAction({
	id: "needs.fixChecks",
	label: "Fix checks",
	icon: Wrench,
	when: (f) => !!f.is?.checks,
	disabled: (f) => !!f.is?.busy,
	run: (c) =>
		c.tell(
			`Checks fail on ${c.checksOn ? `#${c.checksOn}` : "your pull request"}. Find the cause, fix it on this branch and push.`,
		),
});

export const needsResume = defineAction({
	id: "needs.resume",
	label: "Resume",
	icon: Play,
	when: (f) => !!f.is?.interrupted,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.resume(),
});

export const needsOpen = defineAction({
	id: "needs.open",
	label: "Open",
	icon: SquareArrowOutUpRight,
	run: (c) => c.open(),
});
