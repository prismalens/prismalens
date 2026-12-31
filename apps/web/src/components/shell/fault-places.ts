// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/wire/registry";

/**
 * Where a crash is caught: the whole app, a page, a thread, or one pane of it. `restarted`
 * is any of them when a part of the page could not load across a restart (#1334 L3). `boot`
 * is the page before any script of the app has run.
 */
export type FaultPlace =
	"app" | "page" | "thread" | "transcript" | "panel" | "restarted" | "boot";

export interface FaultView {
	/** The plain sentence's head: what stopped, never the exception. */
	title: string;
	/** What still works and the one thing to do. */
	line: string;
	/** The retry button's words. */
	retry: string;
	/** Offer Go home beside the retry. */
	home: boolean;
	/** A pane draws a bar in its own space; a page centres the notice. */
	size: "page" | "pane";
}

const FAULT_PLACES: Record<FaultPlace, FaultView> = {
	app: {
		title: "PrismaLens hit a problem",
		line: "Your threads and drafts are kept, and running agents keep going. Reload to carry on.",
		retry: "Reload",
		home: true,
		size: "page",
	},
	page: {
		title: "This page stopped working",
		line: "Nothing you saved is lost. Reload the page, or go home.",
		retry: "Reload this page",
		home: true,
		size: "page",
	},
	thread: {
		title: "This thread stopped showing",
		line: "The thread is kept and its agent keeps running. Reload it, or go home.",
		retry: "Reload this thread",
		home: true,
		size: "page",
	},
	transcript: {
		title: "The transcript stopped showing",
		line: "The agent and the box below still work.",
		retry: "Reload the transcript",
		home: false,
		size: "pane",
	},
	panel: {
		title: "This panel stopped showing",
		line: "The rest of the thread still works.",
		retry: "Reload the panel",
		home: false,
		size: "pane",
	},
	restarted: {
		title: "Part of this page could not load",
		line: "PrismaLens restarted or could not be reached. Your threads and drafts are kept; reload when it is back.",
		retry: "Reload",
		home: false,
		size: "pane",
	},
	boot: {
		title: "PrismaLens has not loaded",
		line: "It may be restarting, or part of it did not arrive. Your threads and drafts are kept. Reload to try again.",
		retry: "Reload",
		home: false,
		size: "page",
	},
};

/** Every place a crash is caught and how it is worded (#1101 cat 23: no raw exception reaches a user). */
export const faultPlaces = defineClosed(
	"faultPlace",
	Object.keys(FAULT_PLACES) as FaultPlace[],
	FAULT_PLACES,
);

/** The route's place: a thread's own page reads "this thread", any other page "this page". */
export function faultPlaceOf(pathname: string): FaultPlace {
	return /^\/(threads|threads)\/[^/]+/.test(pathname) ? "thread" : "page";
}

/** The technical detail behind Details, as one block to copy into a report. */
export function faultDetail(error: unknown, at?: string): string {
	const e =
		error instanceof Error
			? error
			: new Error(
					typeof error === "string"
						? error
						: (JSON.stringify(error) ?? String(error)),
				);
	const stack = e.stack?.includes(e.message)
		? e.stack
		: `${e.name}: ${e.message}\n${e.stack ?? ""}`;
	return [at ? `At ${at}` : null, stack.trim()].filter(Boolean).join("\n");
}
