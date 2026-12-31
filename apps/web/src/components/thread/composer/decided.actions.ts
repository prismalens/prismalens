// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Copy } from "lucide-react";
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
	facts: Facts<never>;
}

/** The decision object: the context its actions run with. */
export const decisionObject = defineObject<DecisionCtx>("decision");

export const decisionCopy = defineAction({
	id: "decision.copy",
	label: "Copy the call",
	icon: Copy,
	run: async (c) => {
		if (await copyText(c.title)) c.copied?.();
	},
});
