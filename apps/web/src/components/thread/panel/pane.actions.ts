// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ChevronLeft,
	ChevronRight,
	Columns2,
	Link2,
	Pin,
	SquarePlus,
	SquareX,
	Undo2,
	X,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

type PaneState =
	| "temporary"
	| "others"
	| "first"
	| "last"
	| "single"
	| "phone"
	| "reopens"
	| "movable";

/** One tab of the thread's right panel. */
export interface PaneCtx {
	keep: () => void;
	/** Moves the tab one place left (-1) or right (1). */
	move: (by: -1 | 1) => void;
	/** Moves the tab beside its group, never above or below it. */
	split: () => void;
	/** A second view of the same thing. */
	another: () => void;
	link: string;
	/** Closes this tab; the panel closes with its last one. */
	close: () => void;
	closeOthers: () => void;
	closeRight: () => void;
	closeAll: () => void;
	reopen: () => void;
	facts: Facts<PaneState>;
}

/** The pane object: the context its actions run with and the states they test. */
export const paneObject = defineObject<PaneCtx, PaneState>("pane");

export const paneKeep = defineAction({
	id: "pane.keep",
	label: "Keep open",
	icon: Pin,
	when: (f) => !!f.is?.temporary,
	run: (c) => c.keep(),
});

export const paneAnother = defineAction({
	id: "pane.another",
	label: "Open another view",
	icon: SquarePlus,
	// A browser is one live thing with one view.
	when: (f) => !f.is?.single,
	run: (c) => c.another(),
});

export const paneSplitRight = defineAction({
	id: "pane.splitRight",
	label: "Split right",
	icon: Columns2,
	when: (f) => !!f.is?.movable && !!f.is?.others && !f.is?.phone,
	run: (c) => c.split(),
});

export const paneMoveLeft = defineAction({
	id: "pane.moveLeft",
	label: "Move left",
	icon: ChevronLeft,
	when: (f) => !!f.is?.others && !f.is?.first,
	run: (c) => c.move(-1),
});

export const paneMoveRight = defineAction({
	id: "pane.moveRight",
	label: "Move right",
	icon: ChevronRight,
	when: (f) => !!f.is?.others && !f.is?.last,
	run: (c) => c.move(1),
});

export const paneCopyLink = defineAction({
	id: "pane.copyLink",
	label: "Copy link",
	icon: Link2,
	run: (c) => void copyText(c.link),
});

export const paneCloseTab = defineAction({
	id: "pane.closeTab",
	label: "Close",
	icon: X,
	run: (c) => c.close(),
});

export const paneCloseOthers = defineAction({
	id: "pane.closeOthers",
	label: "Close others",
	icon: SquareX,
	when: (f) => !!f.is?.others,
	run: (c) => c.closeOthers(),
});

export const paneCloseRight = defineAction({
	id: "pane.closeRight",
	label: "Close to the right",
	icon: SquareX,
	when: (f) => !!f.is?.others && !f.is?.last,
	run: (c) => c.closeRight(),
});

export const paneCloseAll = defineAction({
	id: "pane.closeAll",
	label: "Close all",
	icon: SquareX,
	when: (f) => !!f.is?.others,
	run: (c) => c.closeAll(),
});

export const paneReopen = defineAction({
	id: "pane.reopen",
	label: "Reopen closed tab",
	icon: Undo2,
	when: (f) => !!f.is?.reopens,
	run: (c) => c.reopen(),
});
