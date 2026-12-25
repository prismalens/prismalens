// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RetrySends } from "@prismalens/contracts";
import {
	CreditCard,
	Gauge,
	HardDrive,
	KeyRound,
	LogIn,
	Play,
	RotateCw,
	Wrench,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";
import { RETRY_WORDS } from "@/lib/retry-words";

/**
 * A thread that needs you: each status names its one fix by id (`fix` in kit `STATUS_DEFS`),
 * and the row's card runs it.
 */
export interface NeedsCtx {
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
	/** Runs the failed turn again, before the messages that wait. */
	retryTurn: () => void;
	/** What that sends, when it isn't "Try that again.". */
	retrySends?: RetrySends;
	/** The PR whose checks failed the thread, when its number is known. */
	checksOn: number | null;
	/** Picks up a run PrismaLens's restart cut off. */
	resume: () => void;
	/** Sends on the messages a pause holds. */
	resumeLine: () => void;
	facts: Facts<NeedsState>;
}

/**
 * `key`, `credit`, `cap`: the stop cause's registered fix (`stopCause`),
 * the last two only with a known account page; `disk`: no disk left; `interrupted`: a restart cut it off;
 * `held`: messages wait behind a pause this device may lift;
 * `failed`: its run failed; `checks`: its PR's checks did; `sent`: a message to its agent went out.
 */
export type NeedsState =
	| "key"
	| "credit"
	| "cap"
	| "busy"
	| "sent"
	| "disk"
	| "signIn"
	| "interrupted"
	| "held"
	| "failed"
	| "checks";

/** The needs object: the context its actions run with and the states they test. */
export const needsObject = defineObject<NeedsCtx, NeedsState>("needs");

export const needsUpdateKey = defineAction({
	id: "needs.updateKey",
	placement: "form",
	label: "Update key",
	icon: KeyRound,
	when: (f) => !!f.is?.key,
	run: (c) => c.updateKey(),
});

export const needsAddCredit = defineAction({
	id: "needs.addCredit",
	placement: "form",
	label: (c) => c.accountLabel,
	icon: CreditCard,
	when: (f) => !!f.is?.credit,
	run: (c) => c.account(),
});

export const needsRaiseCap = defineAction({
	id: "needs.raiseCap",
	placement: "form",
	label: (c) => c.accountLabel,
	icon: Gauge,
	when: (f) => !!f.is?.cap,
	run: (c) => c.account(),
});

export const needsFreeSpace = defineAction({
	id: "needs.freeSpace",
	placement: "form",
	label: "Free space",
	icon: HardDrive,
	when: (f) => !!f.is?.disk,
	run: (c) => c.freeSpace(),
});

export const needsSignIn = defineAction({
	id: "needs.signIn",
	placement: "form",
	// Names the command, so the card says what to run in a terminal before Retry.
	label: (c) => `Copy ${c.signInCommand ?? "sign-in command"}`,
	icon: LogIn,
	when: (f) => !!f.is?.signIn,
	run: (c) => void (c.signInCommand && copyText(c.signInCommand)),
});

export const needsRetryNow = defineAction({
	id: "needs.retryNow",
	placement: "form",
	label: "Retry now",
	icon: RotateCw,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.retryNow(),
});

export const needsRetry = defineAction({
	id: "needs.retry",
	placement: "form",
	label: (c) => RETRY_WORDS[c.retrySends ?? "again"].short,
	icon: RotateCw,
	when: (f) => !!f.is?.failed,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.retryTurn(),
});

export const needsFixChecks = defineAction({
	id: "needs.fixChecks",
	placement: "form",
	label: "Fix checks",
	icon: Wrench,
	when: (f) => !!f.is?.checks,
	disabled: (f) => !!f.is?.busy,
	run: (c) =>
		c.tell(
			`Checks fail on ${c.checksOn ? `#${c.checksOn}` : "your pull request"}. Find the cause, fix it on that pull request's branch and push.`,
		),
});

export const needsResume = defineAction({
	id: "needs.resume",
	placement: "form",
	label: "Resume",
	icon: Play,
	when: (f) => !!f.is?.interrupted,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.resume(),
});

export const needsResumeLine = defineAction({
	id: "needs.resumeLine",
	placement: "form",
	label: "Continue",
	icon: Play,
	when: (f) => !!f.is?.held,
	disabled: (f) => !!f.is?.busy,
	run: (c) => c.resumeLine(),
});
