// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactElement } from "react";
import { ToastAction } from "@/components/ui/toast";
import { showing, toast } from "@/hooks/use-toast";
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
	key?: string;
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
	/** How long it shows, when an Undo has its own deadline. */
	duration?: number;
}

type Shown = {
	kind: "failure" | "confirmation";
	key?: string;
	dismiss: () => void;
};
let shown: Shown | null = null;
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
	key: string | undefined,
	props: Parameters<typeof toast>[0],
) {
	shown?.dismiss();
	const mine: Shown = { kind, key, dismiss: () => {} };
	const handle = sink({
		...props,
		onOpenChange: (open) => {
			if (!open && shown === mine) shown = null;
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
	const description = [f.why, f.next].filter(Boolean).join(" ");
	show("failure", f.key, {
		title: f.what,
		...(description ? { description } : {}),
		variant: "destructive",
		duration: Number.POSITIVE_INFINITY,
		...(f.action ? { action: button(f.action) } : {}),
	});
}

/**
 * A brief result for an action whose outcome isn't visible where it happened. It never
 * evicts a failure, except that same action's own, which it replaces.
 */
export function confirmed(c: Confirmation): void {
	if (shown?.kind === "failure" && (!c.key || shown.key !== c.key)) return;
	show("confirmation", c.key, {
		title: c.what,
		...(c.detail ? { description: c.detail } : {}),
		...(c.action ? { action: button(c.action) } : {}),
		...(c.duration !== undefined ? { duration: c.duration } : {}),
	});
}

/** Whether these words are on screen now, so a cause that fails many saves is told once. */
export const isShown = (what: string): boolean => showing(what);

/** Clears a shown failure of this action, when it succeeded with a visible result. */
export function resolved(key: string): void {
	if (shown?.kind !== "failure" || shown.key !== key) return;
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
export function notice(n: {
	key?: string;
	title: string;
	description?: string;
	variant?: "default" | "destructive" | "neutral";
	action?: FeedbackAction | ReactElement;
	duration?: number;
}): void {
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
			action: n.action,
			duration: n.duration,
		});
}

/** For tests: forget the shown notice and draw to the real toast store again. */
export function resetFeedback(): void {
	shown = null;
	sink = toast;
}

/** For tests: where notices go; the presenter loads before a test file's mocks apply. */
export function sendFeedbackTo(to: typeof toast): void {
	sink = to;
}
