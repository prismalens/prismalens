// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Copy, PanelRightOpen, RotateCw, Text } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** A sub-agent's node in the transcript; Open is also the node's click. */
export interface SubagentCtx {
	title: string;
	onOpen?: () => void;
	/** Asks the main agent to run it again. */
	onRetry?: () => void;
	onCopyResult?: () => void;
	facts: Facts<SubagentState>;
}

export type SubagentState = "openable" | "retryable" | "running" | "hasResult";

/** The subagent object: the context its actions run with and the states they test. */
export const subagentObject = defineObject<SubagentCtx, SubagentState>("subagent");

export const subagentOpen = defineAction({
	id: "subagent.open",
	label: "Open",
	icon: PanelRightOpen,
	when: (f) => !!f.is?.openable,
	run: (c) => c.onOpen?.(),
});

export const subagentCopyTitle = defineAction({
	id: "subagent.copyTitle",
	label: "Copy title",
	icon: Copy,
	run: (c) => void copyText(c.title),
});

export const subagentRetry = defineAction({
	id: "subagent.retry",
	label: "Retry",
	icon: RotateCw,
	when: (f) => !!f.is?.retryable,
	disabled: (f) => (f.is?.running ? "Still running" : false),
	run: (c) => c.onRetry?.(),
});

export const subagentCopyResult = defineAction({
	id: "subagent.copyResult",
	label: "Copy result",
	icon: Text,
	when: (f) => !!f.is?.retryable,
	disabled: (f) => (f.is?.hasResult ? false : "No result"),
	run: (c) => c.onCopyResult?.(),
});
