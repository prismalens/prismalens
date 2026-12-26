// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAnswer, PendingAsk } from "@prismalens/contracts";
import { useEffect, useRef, useState } from "react";
import { answerWord } from "@/components/shell/RowAsk";
import { useAnsweredHere } from "@/lib/api/hooks/use-investigations-orpc";

/** How long an answered card keeps its place while the agent works on: its next ask often follows. */
export const HOLD_MS = 3_000;
/** An option's own words stand for the answer up to this length. */
const WORDS_MAX = 24;

export interface HeldAsk {
	ask: PendingAsk;
	answer: AskAnswer;
	/** Gives the card's room back at once. */
	release: () => void;
}

/** What was chosen, in the one or two words an answered card shows. */
export function chosenWords(ask: PendingAsk, answer: AskAnswer): string {
	if (
		answer.kind === "permission" &&
		answer.decision === "approve" &&
		answer.scope === "always"
	)
		return "Always allowed";
	if (answer.kind === "question") {
		const given = Object.values(answer.answers);
		const picked = given.flatMap((a) => a.options);
		const label = ask.questions
			?.flatMap((q) => q.options)
			.find((o) => o.id === picked[0])?.label;
		if (
			label &&
			label.length <= WORDS_MAX &&
			picked.length === 1 &&
			!given.some((a) => a.other?.trim())
		)
			return label;
	}
	return answerWord(answer);
}

/**
 * The card on screen when the last open ask was answered here, kept for a moment while the run
 * goes on. A folded card and one that closed by itself are not kept.
 */
export function useHeldAsk(
	threadId: string | null,
	asks: readonly PendingAsk[],
	shownId: string | null,
	live: boolean,
): HeldAsk | null {
	const answered = useAnsweredHere();
	const last = useRef<PendingAsk | null>(null);
	if (asks.length || last.current?.threadId !== threadId)
		last.current = asks.find((a) => a.askId === shownId) ?? null;
	const [released, setReleased] = useState<string | null>(null);
	const ask = last.current;
	const answer =
		ask && live && !asks.length && released !== ask.askId
			? answered.find((a) => a.askId === ask.askId)?.answer
			: undefined;
	const heldId = answer ? ask?.askId : undefined;
	useEffect(() => {
		if (!heldId) return;
		const t = setTimeout(() => setReleased(heldId), HOLD_MS);
		return () => clearTimeout(t);
	}, [heldId]);
	return ask && answer
		? { ask, answer, release: () => setReleased(ask.askId) }
		: null;
}
