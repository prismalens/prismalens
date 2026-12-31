// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Copy, FolderClosed, Globe, Undo2 } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** A call you or the mode decides: what it is, to copy, or one fact of it. */
export interface DecisionCtx {
	title: string;
	/** Told once the text is on the clipboard, so a button can say so. */
	copied?: () => void;
	/** An Always allow that answered: its own place in words, and how to change it. */
	own?: string;
	setEverywhere?: (everywhere: boolean) => Promise<unknown>;
	undo?: () => Promise<unknown>;
	facts: Facts<"everywhere">;
}

/** The decision object: the context its actions run with. */
export const decisionObject = defineObject<DecisionCtx, "everywhere">(
	"decision",
);

export const decisionCopy = defineAction({
	id: "decision.copy",
	label: "Copy the call",
	icon: Copy,
	run: async (c) => {
		if (await copyText(c.title)) c.copied?.();
	},
});

export const decisionPlace = defineAction({
	id: "decision.place",
	label: (c) =>
		c.facts.is?.everywhere ? (c.own ?? "Only here") : "In every project",
	icon: (c: DecisionCtx) => (c.facts.is?.everywhere ? FolderClosed : Globe),
	run: async (c) => {
		await c.setEverywhere?.(!c.facts.is?.everywhere);
	},
});

export const decisionUndo = defineAction({
	id: "decision.undo",
	label: "Undo",
	icon: Undo2,
	run: async (c) => {
		await c.undo?.();
	},
});
