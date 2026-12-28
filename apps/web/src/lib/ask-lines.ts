// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words around an ask (#1101 category 8 items 2 and 6): the exact thing to
 * approve, the agent's reason, and what Always remembers. Agent text stays plain.
 */
import type { AskAllowance, PendingAsk } from "@prismalens/wire";
import { relTime } from "@/components/kit/rel-time";
import { shellLang } from "@/lib/highlight";

/** The exact command, path or input an approval is for; null when the ask names none. */
export function askSubject(ask: PendingAsk): string | null {
	const p = ask.permission;
	const sent = p?.input?.trim();
	const input = sent === "{}" ? undefined : sent;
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
	const subject = askSubject(ask);
	const text =
		subject && ask.permission?.command
			? firstDoing(subject)
			: (subject ?? ask.title);
	return text.trim().replace(/\s+/g, " ") || null;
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

/** What a card's command is written in; null for a path. */
export function askLang(ask: PendingAsk): string | null {
	const text = askSubject(ask);
	if (!text) return null;
	if (text === ask.permission?.command?.trim()) return shellLang(text);
	return /^[[{]/.test(text) ? "json" : null;
}

/**
 * What heads a card: the agent's own reason, else its title where that says more than the command.
 * Null when neither does, so the command stands alone.
 */
export function askHeading(ask: PendingAsk): string | null {
	const p = ask.permission;
	if (p?.says) return p.says;
	if (titleIsCommand(ask)) return null;
	// Beside a command, a title of one word is only the tool's name.
	if (p?.command && p.toolKind === "execute" && !/\s/.test(ask.title.trim()))
		return null;
	return ask.title;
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

/** Where a yes counts, as a line ends. */
export const ALWAYS_PLACE = {
	project: "in this project",
	thread: "in this thread",
	everywhere: "in every project",
} as const;

/** Where Settings holds one Always allow; a link's hash lands on it. */
export const allowanceAnchor = (id: string) => `allowance-${id}`;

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
	const offers = (kind: string) => p.options.some((o) => o.kind === kind);
	if (p.allow && offers("allow_once"))
		return `${allowanceLine(p.allow)} ${ALWAYS_PLACE[inProject ? "project" : "thread"]}`;
	return offers("allow_always") ? "What the agent finds alike" : null;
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

/** Decline's own name, which says when the words in the box go with it. */
export const declineLabel = (words: boolean) =>
	words ? "Decline with reason" : "Decline";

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
