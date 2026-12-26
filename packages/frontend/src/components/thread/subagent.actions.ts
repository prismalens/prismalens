// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Copy,
	MessageSquarePlus,
	PanelRightOpen,
	RotateCw,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** A sub-agent's node in the transcript, whose click is Open, or its pane. */
export interface SubagentCtx {
	title: string;
	/** The sub-agent this runs on, so a second click opens no second thread. */
	target?: string;
	onOpen?: () => void;
	/** Opens a new thread that holds its work. */
	onContinue?: () => Promise<void>;
	/** Asks the thread's agent to try a failed one again. */
	onRetry?: () => void;
	facts: Facts<"openable" | "retryable">;
}

/** The subagent object: the context its actions run with and the states they test. */
export const subagentObject = defineObject<
	SubagentCtx,
	"openable" | "retryable"
>("subagent");

export const subagentOpen = defineAction({
	id: "subagent.open",
	label: "Open",
	icon: PanelRightOpen,
	when: (f) => !!f.is?.openable,
	run: (c) => c.onOpen?.(),
});

export const subagentRetry = defineAction({
	id: "subagent.retry",
	executor: "agent",
	label: "Ask the agent to retry",
	icon: RotateCw,
	when: (f) => !!f.is?.retryable,
	run: (c) => c.onRetry?.(),
});

export const subagentCopyTitle = defineAction({
	id: "subagent.copyTitle",
	label: "Copy title",
	icon: Copy,
	run: (c) => void copyText(c.title),
});

export const subagentContinue = defineAction({
	id: "subagent.continue",
	label: "Continue as thread",
	icon: MessageSquarePlus,
	target: (c) => c.target ?? "",
	run: (c) => c.onContinue?.(),
});
