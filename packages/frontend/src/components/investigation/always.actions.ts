// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FolderClosed, Globe, Undo2 } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

/** An answer in the conversation that still allows more than its one call. */
export interface AlwaysCtx {
	/** "Only in this project", or in this thread outside one. */
	own: string;
	setEverywhere: (everywhere: boolean) => void;
	undo: () => void;
	facts: Facts<"everywhere">;
}

/** The always object: the context its actions run with and the states they test. */
export const alwaysObject = defineObject<AlwaysCtx, "everywhere">("always");

export const alwaysPlace = defineAction({
	id: "always.place",
	label: (c) => (c.facts.is?.everywhere ? c.own : "In every project"),
	icon: (c: AlwaysCtx) => (c.facts.is?.everywhere ? FolderClosed : Globe),
	run: (c) => c.setEverywhere(!c.facts.is?.everywhere),
});

export const alwaysUndo = defineAction({
	id: "always.undo",
	label: "Undo",
	icon: Undo2,
	run: (c) => c.undo(),
});
