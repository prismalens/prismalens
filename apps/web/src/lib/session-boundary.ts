// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LABEL, type SessionOpening } from "@prismalens/wire";

export interface SessionNames {
	agent: (id: string) => string;
	model: (id: string) => string;
}

const CAUSE_WORDS: Partial<Record<SessionOpening["cause"], string>> = {
	limit: "after the usage limit reset",
	retry: "on Try again",
	wake: "woken by a scheduled wake",
	compact: "to compact",
	idle_compact: "to compact",
	skip: "to carry on without the refused message",
};

/** A seeded opening, a return included: the next turn's input is what it got. */
export function startsOver(o: SessionOpening): boolean {
	return (
		o.how === "handoff" ||
		o.how === "summary" ||
		o.how === "load_broken" ||
		o.how === "return" ||
		(o.how === "new" && o.cause === "rewind")
	);
}

/** The words after the agent and model: how the session continued (#1166). */
export function sessionHow(o: SessionOpening, names: SessionNames): string {
	const a = names.agent(o.harness);
	switch (o.how) {
		case "resume":
			return "resumed";
		case "load":
			return o.replayed
				? `reloaded, ${o.replayed} earlier ${o.replayed === 1 ? "update" : "updates"} replayed and dropped`
				: "reloaded";
		case "new":
			return "started";
		case "fork":
			return o.cause === "skip"
				? "cut back"
				: "Session cut back to your edited message";
		case "handoff":
			if (o.cause === "rewind")
				return `New session with the conversation up to your edited message${o.forkFailed ? ` (${o.forkFailed})` : ""}. It got ${o.carried ?? "the conversation"}.`;
			if (o.lost && !o.returnFailed)
				return `${a} no longer had its session, so the conversation was carried over. It got ${o.carried ?? "the conversation"}.`;
			return o.returnFailed
				? `couldn't reopen its own session, so it got a full handoff. It got ${o.carried ?? "the conversation"}.`
				: `handed off${o.from ? ` from ${names.agent(o.from)}` : ""}. It got ${o.carried ?? "the conversation"}.`;
		case "return":
			return o.full === "stale"
				? "it no longer held what it was last sent, so it got a full handoff"
				: o.full === "unsent"
					? "its earlier handoff never reached it, so it got it again"
					: `it got only what it missed: ${o.carried ?? "nothing new"}`;
		case "summary":
			return "started fresh with a summary";
		case "load_broken":
			return `${a} can't reload a session reliably, so the conversation was carried over. It got ${o.carried ?? "the conversation"}.`;
	}
}

/** One session boundary in full (#1166), for the thread panel: `Same session · Claude Code · Opus · reloaded`, with its cause. */
export function sessionLine(
	o: SessionOpening,
	names: SessionNames,
	code?: string | null,
): string {
	const same = o.how === "resume" || o.how === "load" || o.how === "fork";
	const parts = [
		o.how === "return"
			? `Returned to ${names.agent(o.harness)}'s own session`
			: same
				? "Same session"
				: "New session",
		...(o.how === "return" ? [] : [names.agent(o.harness)]),
		...(o.model ? [names.model(o.model)] : []),
		`${sessionHow(o, names)}${code ? `, code at ${code}` : ""}`,
	];
	if ((same || o.how === "return") && o.modelFrom)
		parts.push(
			`switched from ${names.model(o.modelFrom)}; a new model may not reuse the cached context`,
		);
	const cause = CAUSE_WORDS[o.cause];
	if (cause) parts.push(cause);
	return parts.join(" · ");
}

/** The level a turn took because its agent doesn't offer the thread's own; null when it kept it. */
const levelWords = (o: SessionOpening, names: SessionNames): string | null =>
	o.level
		? `Permission is now ${ACCESS_LEVEL_LABEL[o.level.is]}, as ${names.agent(o.harness)} doesn't offer ${ACCESS_LEVEL_LABEL[o.level.was]} here`
		: null;

/**
 * What the conversation says of an opening, or null when nothing unusual happened: a first
 * start or a reopened session stays quiet. `before` is the thread's opening before this one.
 */
export function sessionNotice(
	o: SessionOpening,
	names: SessionNames,
	before: SessionOpening | null,
	code?: string | null,
): string | null {
	return (
		[openingWords(o, names, before, code), levelWords(o, names)]
			.filter(Boolean)
			.join(" · ") || null
	);
}

function openingWords(
	o: SessionOpening,
	names: SessionNames,
	before: SessionOpening | null,
	code?: string | null,
): string | null {
	if (o.how === "resume" || o.how === "load" || o.how === "fork") {
		const was =
			o.modelFrom ??
			(before?.harness === o.harness && o.model ? before.model : null);
		if (!was || was === o.model) return null;
		return `Switched from ${names.model(was)}${o.model ? ` to ${names.model(o.model)}` : ""}`;
	}
	if (o.how !== "new") return sessionLine(o, names, code);
	if (o.cause === "first" && !before) return null;
	return [
		"New session",
		names.agent(o.harness),
		...(o.model ? [names.model(o.model)] : []),
		`started ${o.cause === "rewind" ? "from your edited message" : "fresh"}${code ? `, code at ${code}` : ""}`,
	].join(" · ");
}
