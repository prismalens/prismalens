// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PrHost, prHostTerms, prLabel } from "@prismalens/contracts";

/** What one of PrismaLens's own tools asks to do, named from the call it was given. */
export type AskAction =
	| {
			kind: "merge" | "auto_merge_on" | "auto_merge_off" | "mark_ready";
			host: PrHost;
			number: number;
			/** `owner/name`: a number alone repeats across repositories. */
			repo?: string;
	  }
	| { kind: "open_pr"; host: PrHost; title: string }
	/** `turn` is its number in the Changes panel. */
	| { kind: "undo_turn"; turn?: number };

const named = (a: { host: PrHost; number: number; repo?: string }) =>
	`${prLabel(a.host, a.number)}${a.repo ? ` in ${a.repo}` : ""}`;

/** An approval stored before `doing` carries the action itself. */
export function withDoing<T extends { doing?: string }>(asked: T): T {
	const { action } = asked as T & { action?: AskAction };
	return asked.doing || !action
		? asked
		: { ...asked, doing: askActionDoing(action) };
}

/** The action in one plain line, as the ask's title. */
export function askActionTitle(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return `Merge ${named(a)}`;
		case "auto_merge_on":
			return `Turn on auto-merge for ${named(a)}`;
		case "auto_merge_off":
			return `Turn off auto-merge for ${named(a)}`;
		case "mark_ready":
			return `Mark ${named(a)} ready for review`;
		case "open_pr":
			return `Open ${prHostTerms(a.host).short}: ${a.title}`;
		case "undo_turn":
			return a.turn ? `Undo turn ${a.turn}` : "Undo a turn";
	}
}

/** The action as it reads after "You approved" or "You declined". */
export function askActionDoing(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return `merging ${named(a)}`;
		case "auto_merge_on":
			return `turning on auto-merge for ${named(a)}`;
		case "auto_merge_off":
			return `turning off auto-merge for ${named(a)}`;
		case "mark_ready":
			return `marking ${named(a)} ready for review`;
		case "open_pr":
			return `opening ${prHostTerms(a.host).short}: ${a.title}`;
		case "undo_turn":
			return a.turn ? `undoing turn ${a.turn}` : "undoing a turn";
	}
}
