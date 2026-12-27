// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactElement } from "react";
import { ToastAction } from "@/components/ui/toast-action";
import { onToastsClosed, showing, toast } from "@/hooks/use-toast";
import { getErrorMessage } from "@/lib/get-error-message";

/** A button on a notice: Retry, Open, Undo, Save as a file. */
export interface FeedbackAction {
	label: string;
	onClick: () => void;
	testId?: string;
}

/** A failed action in three parts (#1069): what happened, why, and what to do next. */
export interface Failure {
	/** The action and its target, e.g. `copy:<path>`: the same action succeeding clears it. */
	key: string;
	what: string;
	/** Omitted only when PrismaLens doesn't know. */
	why?: string;
	next?: string;
	action?: FeedbackAction | ReactElement;
}

export interface Confirmation {
	key?: string;
	what: string;
	detail?: string;
	action?: FeedbackAction | ReactElement;
	/** Nothing was done yet: the plain mark, not a success's. */
	neutral?: boolean;
	/** How long it shows, when an Undo has its own deadline. */
	duration?: number;
}

type Shown = { kind: "failure" | "confirmation"; dismiss: () => void };
let shown: Shown | null = null;
/** The failure not yet dismissed or resolved: shown, or waiting under a confirmation. */
let standing: Failure | null = null;
let sink: typeof toast = toast;

const button = (a: FeedbackAction | ReactElement) =>
	"label" in a ? (
		<ToastAction altText={a.label} onClick={a.onClick} data-testid={a.testId}>
			{a.label}
		</ToastAction>
	) : (
		a
	);

function show(
	kind: Shown["kind"],
	props: Parameters<typeof toast>[0],
	/** It closed on its own time, by its button or by the person; not when another took its place. */
	closed: () => void,
) {
	shown?.dismiss();
	const mine: Shown = { kind, dismiss: () => {} };
	const handle = sink({
		...props,
		onOpenChange: (open) => {
			if (open || shown !== mine) return;
			shown = null;
			closed();
		},
	});
	mine.dismiss = handle.dismiss;
	shown = mine;
}

/**
 * The one way an action the person started reports a failure (NOTIFY): it stays until
 * dismissed or until the same action succeeds, and never moves focus.
 */
export function failed(f: Failure): void {
	standing = f;
	const description = [f.why, f.next].filter(Boolean).join(" ");
	show(
		"failure",
		{
			title: f.what,
			...(description ? { description } : {}),
			variant: "destructive",
			duration: Number.POSITIVE_INFINITY,
			...(f.action ? { action: button(f.action) } : {}),
		},
		() => {
			standing = null;
		},
	);
}

/**
 * A brief result for an action whose outcome isn't visible where it happened. It always
 * shows; another action's failure comes back once it closes, and its own is cleared.
 */
export function confirmed(c: Confirmation): void {
	if (c.key && standing?.key === c.key) standing = null;
	show(
		"confirmation",
		{
			title: c.what,
			...(c.detail ? { description: c.detail } : {}),
			...(c.neutral ? { variant: "neutral" as const } : {}),
			...(c.action ? { action: button(c.action) } : {}),
			...(c.duration !== undefined ? { duration: c.duration } : {}),
		},
		() => {
			if (standing) failed(standing);
		},
	);
}

/** Whether these words are on screen now, so a cause that fails many saves is told once. */
export const isShown = (what: string): boolean => showing(what);

// A toast raised without the presenter takes the one slot: the failure comes back when it is empty again.
onToastsClosed(() => {
	if (standing) failed(standing);
});

/** Clears a failure of this action, when it succeeded with a visible result. */
export function resolved(key: string): void {
	if (standing?.key !== key) return;
	standing = null;
	if (shown?.kind !== "failure") return;
	shown.dismiss();
	shown = null;
}

/** An error's own words for the why, and a next step that fits most refusals. */
export function failedWith(
	error: unknown,
	f: Omit<Failure, "why"> & { why?: string },
): void {
	failed({ ...f, why: f.why ?? getErrorMessage(error) });
}

/** A notice in the older title/description shape: destructive is a failure, else a confirmation. */
export function notice(
	n: {
		title: string;
		description?: string;
		action?: FeedbackAction | ReactElement;
		duration?: number;
	} & (
		| { variant: "destructive"; key: string }
		| { variant?: "default" | "neutral"; key?: string }
	),
): void {
	if (n.variant === "destructive")
		failed({
			key: n.key,
			what: n.title,
			why: n.description,
			action: n.action,
		});
	else
		confirmed({
			key: n.key,
			what: n.title,
			detail: n.description,
			neutral: n.variant === "neutral",
			action: n.action,
			duration: n.duration,
		});
}

/** For tests: forget the shown notice and draw to the real toast store again. */
export function resetFeedback(): void {
	shown = null;
	standing = null;
	sink = toast;
}

/** For tests: where notices go; the presenter loads before a test file's mocks apply. */
export function sendFeedbackTo(to: typeof toast): void {
	sink = to;
}
