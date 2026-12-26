// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words around an ask (#1101 category 8 items 2 and 6): the exact thing to
 * approve, why it asked, and what Always remembers. Agent text stays plain.
 */
import type { AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type AskAllowance,
	type PendingAsk,
} from "@prismalens/contracts";
import { relTime } from "@/components/kit/rel-time";
import { actionHeading } from "@/lib/ask-action";

/** The exact command, path or input an approval is for; null when the ask names none. */
export function askSubject(ask: PendingAsk): string | null {
	const p = ask.permission;
	const input = p?.input?.trim();
	// An agent's ask carries its input only when the command or path is not all of it.
	if (input && ask.source.kind !== "tool") return input;
	return p?.command?.trim() || ask.detail?.trim() || input || null;
}

/** A script's line that only opens, closes or steers, sets a name, or says something to its reader. */
const STEERS =
	/^(?:#.*|(?:while|for|if|elif|until|case)\b.*|(?:do|then|else|fi|done|esac)\b.*|[{}()'"@;]+|\$?[\w:]+\s*=.*|(?:set|export|cd|source|import|from)\s.*|function\s.*|[\w-]+\s*\(\)\s*\{?|try:|"use strict";?)$/;

/** The first line of a long command that does something, where its opening line only sets it up. */
function firstDoing(command: string): string {
	const lines = command.trim().split(/\r?\n/);
	if (lines.length < 2 || !STEERS.test(lines[0]?.trim() ?? "")) return command;
	return (
		lines.map((l) => l.trim()).find((l) => l && !STEERS.test(l)) ?? command
	);
}

/** What a waiting row says it asks for, on one line: the command or path, else the question. */
export function askLine(ask: PendingAsk | undefined): string | null {
	if (!ask) return null;
	const act = ask.source.kind === "tool" ? ask.permission?.action : undefined;
	const subject = askSubject(ask);
	const text = act
		? actionHeading(act)
		: subject && ask.permission?.command
			? firstDoing(subject)
			: (subject ?? ask.title);
	return text.trim().replace(/\s+/g, " ") || null;
}

/** What the agent sent, word for word: behind a card that draws the action as facts. */
export function exactInput(ask: PendingAsk): string | null {
	const p = ask.permission;
	return p?.input?.trim() || p?.command?.trim() || null;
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

/** Why this asked, when the thread's mode alone does not say it; null when the mode asks every time. */
export function whyAsked(
	ask: PendingAsk,
	level: AccessLevel | null | undefined,
): string | null {
	// A thread with no stored level asks as Ask always does.
	const always = !level || level === "supervised";
	// A tool that follows the thread's level says why, as an agent's own ask does.
	if (ask.source.kind === "tool" && !ask.permission?.why)
		return always ? null : "PrismaLens tools always ask the host first.";
	if (ask.kind !== "permission") return null;
	if (ask.permission?.variant === "plan")
		return "The agent finished planning and waits for your go.";
	const mode = level ? ACCESS_LEVEL_LABEL[level] : null;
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
	return always ? null : `Asked because this thread runs in ${mode}.`;
}

const COVERS: Record<AskAllowance["kind"], (label: string) => string> = {
	command: (label) => `Every ${label} command`,
	exact: () => "This exact command",
	file: (label) => `Edits to ${label}`,
	tool: (label) => `Every ${label} call`,
	site: (label) => `Every read from ${label}`,
};
export const allowanceLine = (a: Pick<AskAllowance, "kind" | "label">) =>
	COVERS[a.kind](a.label);

/** Where Settings holds one Always allow; a link's hash lands on it. */
export const allowanceAnchor = (id: string) => `allowance-${id}`;

/** A yes to one commit, merge or new pull request never fits the next one. */
const ONCE_ONLY = new Set(["commit", "merge", "open_pr", "mark_ready"]);

/**
 * What Always covers, in a few words; null when this ask offers no Always. PrismaLens holds an
 * agent's, or the agent does when it offers one PrismaLens cannot name.
 */
export function alwaysCovers(
	ask: PendingAsk,
	inProject: boolean,
): string | null {
	const p = ask.permission;
	if (!p || p.variant === "plan") return null;
	if (ask.source.kind === "tool") {
		if (!p.identity) return null;
		return `${p.pattern ?? "This exact action"} in this thread`;
	}
	if (p.action && ONCE_ONLY.has(p.action.kind)) return null;
	const offers = (kind: string) => p.options.some((o) => o.kind === kind);
	if (p.allow && offers("allow_once"))
		return `${allowanceLine(p.allow)} in this ${inProject ? "project" : "thread"}`;
	return offers("allow_always") ? "What the agent finds alike" : null;
}

/** The empty box while an approval waits: what typing does. */
export const DECLINE_HINT = "Type to decline with a reason";

/** Decline's own name, which says when the words in the box go with it. */
export const declineLabel = (words: boolean) =>
	words ? "Decline with reason" : "Decline";

/** Whether the agent goes on without an answer: its own optional question, or our tool's, which tells it so. */
export const skippable = (ask: PendingAsk) =>
	ask.kind === "question" &&
	(ask.source.kind === "tool" || !ask.questions?.some((q) => q.required));

/** The empty box, or a field, that takes the person's own answer to a question. */
export const OWN_ANSWER_HINT = "Type your own answer";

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
