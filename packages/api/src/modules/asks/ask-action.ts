// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PrHost, prHostTerms, prLabel } from "@prismalens/contracts";

/** What one of PrismaLens's own tools asks to do, named from the call it was given. */
export type AskAction =
	| {
			kind: "merge" | "auto_merge_on" | "auto_merge_off" | "mark_ready";
			host: PrHost;
			number: number;
	  }
	| { kind: "open_pr"; host: PrHost; title: string }
	/** `turn` is its number in the Changes panel. */
	| { kind: "undo_turn"; turn?: number };

/** The action in one plain line, as the ask's title. */
export function askActionTitle(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return `Merge ${prLabel(a.host, a.number)}`;
		case "auto_merge_on":
			return `Turn on auto-merge for ${prLabel(a.host, a.number)}`;
		case "auto_merge_off":
			return `Turn off auto-merge for ${prLabel(a.host, a.number)}`;
		case "mark_ready":
			return `Mark ${prLabel(a.host, a.number)} ready for review`;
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
			return `merging ${prLabel(a.host, a.number)}`;
		case "auto_merge_on":
			return `turning on auto-merge for ${prLabel(a.host, a.number)}`;
		case "auto_merge_off":
			return `turning off auto-merge for ${prLabel(a.host, a.number)}`;
		case "mark_ready":
			return `marking ${prLabel(a.host, a.number)} ready for review`;
		case "open_pr":
			return `opening ${prHostTerms(a.host).short}: ${a.title}`;
		case "undo_turn":
			return a.turn ? `undoing turn ${a.turn}` : "undoing a turn";
	}
}
