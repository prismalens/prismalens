// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words around an ask (#1101 category 8 items 2 and 6): the exact thing to
 * approve, the agent's reason, and what Always remembers. Agent text stays plain.
 */
import type { AskAllowance, PendingAsk } from "@prismalens/contracts";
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

/** What a waiting row says it asks for, on one line: the command or path, else the question. */
export function askLine(ask: PendingAsk | undefined): string | null {
	if (!ask) return null;
	// A PrismaLens tool's title says the act; what it was sent is for its card.
	const text =
		ask.source.kind === "tool" ? ask.title : (askSubject(ask) ?? ask.title);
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
	if (p?.command && !/\s/.test(ask.title.trim())) return null;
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

/** What Always allow offers on one ask. */
export interface AlwaysOffer {
	/** What it covers and where, in a few words. */
	covers: string;
	/** The ask's own place, when PrismaLens holds it: every project is then on offer too. */
	place?: "project" | "thread";
}

/**
 * Null when this ask offers no Always. PrismaLens holds an agent's, or the agent does when it
 * offers one PrismaLens cannot name.
 */
export function alwaysOffer(
	ask: PendingAsk,
	inProject: boolean,
): AlwaysOffer | null {
	const p = ask.permission;
	if (!p || p.variant === "plan") return null;
	if (ask.source.kind === "tool") {
		if (!p.identity) return null;
		return { covers: `${p.pattern ?? "This exact action"} in this thread` };
	}
	const offers = (kind: string) => p.options.some((o) => o.kind === kind);
	const place = inProject ? "project" : "thread";
	if (p.allow && offers("allow_once"))
		return {
			covers: `${allowanceLine(p.allow)} ${ALWAYS_PLACE[place]}`,
			place,
		};
	return offers("allow_always")
		? { covers: "What the agent finds alike" }
		: null;
}

/** The answer an Always allow sends. */
export const alwaysAnswer = (everywhere: boolean) => ({
	kind: "permission" as const,
	decision: "approve" as const,
	scope: "always" as const,
	...(everywhere ? { everywhere } : {}),
});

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
