// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The words around an ask (#1101 category 8 items 2 and 6): the exact thing to
 * approve, the agent's reason, and the answers it will remember. Agent text stays plain.
 */
import type { AskPermissionOption, PendingAsk } from "@prismalens/wire";
import { relTime } from "@/components/kit/rel-time";
import { shellLang } from "@/lib/highlight";

/** The exact command, path or input an approval is for; null when the ask names none. */
export function askSubject(ask: PendingAsk): string | null {
	const p = ask.permission;
	const sent = p?.input?.trim();
	const input = sent === "{}" ? undefined : sent;
	// An agent's ask carries its input only when the command or path is not all of it.
	if (input && ask.source.kind !== "tool") return input;
	const own = p?.command?.trim() || ask.detail?.trim();
	if (p?.paths?.length && p.toolKind !== "execute") {
		const slashed = (path: string) => `/${path.replaceAll("\\", "/")}`;
		// What the call itself names stays, unless the list has that file.
		const listed =
			!own || p.paths.some((f) => slashed(f).endsWith(slashed(own)));
		return [...(listed ? [] : [own]), ...p.paths].join("\n");
	}
	return own || input || null;
}

/** Characters that reorder or hide the text around them: direction marks, overrides and isolates, and blanks of no width. */
const HIDDEN = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Text a person approves, with each character that would hide or reorder part of it spelled out. */
export const revealed = (text: string) =>
	text.replace(
		HIDDEN,
		(c) =>
			`[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`,
	);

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

const isAllow = (o: AskPermissionOption) => o.kind.startsWith("allow_");

/** The answers the agent will remember, a refusal first so every yes stays on the right. */
export function agentChoices(ask: PendingAsk): AskPermissionOption[] {
	if (ask.source.kind === "tool") return [];
	const kept = (kind: AskPermissionOption["kind"]) =>
		ask.permission?.options.filter(
			(o) => o.kind === kind && o.at !== undefined,
		) ?? [];
	return [...kept("reject_always"), ...kept("allow_always")];
}

/** The answer that sends one of the agent's own options back. */
export const choose = (o: AskPermissionOption) => ({
	kind: "permission" as const,
	decision: isAllow(o) ? ("approve" as const) : ("deny" as const),
	option: o.at,
});

/**
 * Whether a refusal carries its reason. A PrismaLens tool answers with it; an agent's own ask
 * takes a bare no (ACP's outcome is an option id), so the words follow as the next message.
 */
const takesReason = (ask: PendingAsk) => ask.source.kind === "tool";

/** The hint in a reason field of its own. */
export const reasonHint = (ask: PendingAsk) =>
	takesReason(ask) ? "Reason" : "Goes as the next message";

/** The empty box while it takes the person's own answer to a question. */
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
