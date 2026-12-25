// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words around an ask (#1101 category 8 items 2 and 6): the exact thing to
 * approve, why it asked, and what Always remembers. Agent text stays plain.
 */
import type { AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type AskLeftOut,
	type PendingAsk,
} from "@prismalens/contracts";
import { relTime } from "@/components/kit/rel-time";

/** The exact command, path or input an approval is for; null when the ask names none. */
export function askSubject(ask: PendingAsk): string | null {
	const p = ask.permission;
	const input = p?.input?.trim();
	// An agent's ask carries its input only when the command or path is not all of it.
	if (input && ask.source.kind !== "tool") return input;
	return p?.command?.trim() || ask.detail?.trim() || input || null;
}

/** What a request too long to carry leaves out, and where the rest is. */
export function leftOutLine({ chars, inStep }: AskLeftOut): string {
	const some = `${chars.toLocaleString("en-US")} character${chars === 1 ? "" : "s"} of this request ${chars === 1 ? "is" : "are"} not shown here`;
	return inStep
		? `${some}. Open the agent's step in the thread to read the rest.`
		: `${some}, and PrismaLens did not keep the rest. Decline it and ask the agent for a shorter one.`;
}

/** What the agent sent, word for word: behind a card that draws the action as facts. */
export function exactInput(ask: PendingAsk): string | null {
	const p = ask.permission;
	return p?.command?.trim() || p?.input?.trim() || null;
}

/** An agent often titles an ask with its command in backticks: the command then stands alone. */
export function titleIsCommand(ask: PendingAsk): boolean {
	const command = ask.permission?.command?.trim();
	return (
		!!command &&
		ask.title
			.trim()
			.replace(/^`([\s\S]*)`$/, "$1")
			.trim() === command
	);
}

/** One line: why this asked, from the thread's mode. */
export function whyAsked(
	ask: PendingAsk,
	level: AccessLevel | null | undefined,
): string {
	// A tool that follows the thread's level says why, as an agent's own ask does.
	if (ask.source.kind === "tool" && !ask.permission?.why)
		return "PrismaLens tools always ask the host first.";
	if (ask.kind !== "permission")
		return "The agent asked you directly; no mode skips a question.";
	if (ask.permission?.variant === "plan")
		return "The agent finished planning and waits for your go.";
	// PrismaLens treats a thread with no stored level as Ask always; an agent has a mode of its own.
	const held = level ?? (ask.source.kind === "tool" ? "supervised" : null);
	const mode = held ? ACCESS_LEVEL_LABEL[held] : null;
	// The run's own reason when it kept one (#1193): the thread's mode alone can't explain a card in Full access.
	switch (ask.permission?.why) {
		case "not_an_edit":
			return `Asked because ${mode ?? "this thread's mode"} runs only file edits by itself.`;
		case "auto_passed_on":
			return "Asked because Auto's review left this action to you.";
		case "wait_for_me":
			return "Asked because Wait for me is on: every action waits for you.";
		case "unattended":
			return "Asked because this run had nobody watching, so it waits for you.";
		case "credential":
			return "Asked because the agent wants to read a file that may hold keys or passwords.";
		case "no_allow_option":
			return "Asked because the agent offered no way to allow it by itself.";
	}
	return mode
		? `Asked because this thread runs in ${mode}.`
		: "Asked because the agent's own mode asks first.";
}

/**
 * What Always would remember; null when this ask offers no Always. An agent's ask takes
 * it only when the agent offered `allow_always` (ACP); PrismaLens's own tools remember by identity.
 */
export function alwaysLine(ask: PendingAsk): string | null {
	const p = ask.permission;
	if (!p || p.variant === "plan") return null;
	if (ask.source.kind !== "tool")
		return p.options.some((o) => o.kind === "allow_always")
			? "Always allow lets the agent decide which future requests your approval covers in this session."
			: null;
	if (!p.identity) return null;
	return p.pattern
		? `Always allows ${p.pattern} in this thread from now on.`
		: "Always allows this exact action in this thread from now on.";
}

/**
 * Whether a refusal carries its reason. A PrismaLens tool answers with it; an agent's own ask
 * takes a bare no (ACP's outcome is an option id), so the words follow as the next message.
 */
const takesReason = (ask: PendingAsk) => ask.source.kind === "tool";

/** What typing in the empty box does while this ask waits. */
export const declineHint = (ask: PendingAsk) =>
	takesReason(ask)
		? "Type to decline with a reason"
		: "Type to decline and send a message";

/** What Decline does with the words already in the box. */
export const declineWords = (ask: PendingAsk) =>
	takesReason(ask)
		? "Decline sends your words as the reason."
		: "Decline also sends your words, as the next message.";

/** The hint in a reason field of its own. */
export const reasonHint = (ask: PendingAsk) =>
	takesReason(ask) ? "Reason" : "Goes as the next message";

/** False when the agent offers only a standing allow, so a once-only approval cannot be sent (#1180). */
export function onceOffered(ask: PendingAsk): boolean {
	const p = ask.permission;
	if (!p || ask.source.kind === "tool" || p.options.length === 0) return true;
	return p.options.some((o) => o.kind === "allow_once");
}

/** How long an ask has waited, in the kit's one relative format: "now", "3m". */
export function waitedFor(openedAt: string, now: number): string {
	return relTime(openedAt, now, { past: true });
}
