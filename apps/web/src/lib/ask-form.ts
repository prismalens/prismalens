// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAnswer, AskQuestion, PendingAsk } from "@prismalens/wire";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { keep, readKept } from "./ask-kept";
import { askPicks, setAskPicks, useAskPicks } from "./ask-picks";

/** One question's answer so far: what is ticked, and the words typed for it in the message box. */
interface Given {
	options: readonly string[];
	other: string;
}

/** A request part answered: the question on screen, and each one's answer so far. */
export interface AskForm {
	step: number;
	given: Record<string, Given>;
	/** Counts the changes the card itself made to typed words: the box then reads them again. */
	reads: number;
}

const FRESH: AskForm = { step: 0, given: {}, reads: 0 };
const NONE: Given = { options: [], other: "" };
const forms = new Map<string, AskForm>();
const heard = new Set<() => void>();
const hear = (f: () => void) => {
	heard.add(f);
	return () => heard.delete(f);
};

export const askForm = (askId: string): AskForm => {
	const now =
		forms.get(askId) ?? (readKept(askId)?.form as AskForm | undefined) ?? FRESH;
	forms.set(askId, now);
	return now;
};

export function setAskForm(askId: string, next: (now: AskForm) => AskForm) {
	const form = next(askForm(askId));
	forms.set(askId, form);
	keep(askId, { form });
	for (const f of heard) f();
}

/** Kept outside the card, so folding it, paging on or leaving the thread loses no answer. */
export function useAskForm(askId: string | undefined): AskForm {
	const now = () => (askId ? askForm(askId) : FRESH);
	return useSyncExternalStore(hear, now, () => FRESH);
}

/** Keeps a request's ticks over a reload; `undefined` keeps none. */
export function useKeptPicks(askId: string | undefined): void {
	const ticks = useAskPicks(askId);
	const read = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		if (!askId) return;
		if (read.current === askId) {
			keep(askId, { picks: ticks });
			return;
		}
		read.current = askId;
		const kept = readKept(askId)?.picks;
		if (!ticks.length && kept?.length) setAskPicks(askId, kept);
	}, [askId, ticks]);
}

/** A lone question's ticks are the ones its sidebar row shows. */
export const givenTo = (
	ask: PendingAsk,
	q: AskQuestion,
	form = askForm(ask.askId),
): Given => {
	const given = form.given[q.id] ?? NONE;
	return ask.questions?.length === 1
		? { ...given, options: askPicks(ask.askId) }
		: given;
};

export const isGiven = (g: Given) => g.options.length > 0 || !!g.other.trim();

export function give(askId: string, qId: string, given: Partial<Given>) {
	setAskForm(askId, (f) => ({
		...f,
		given: { ...f.given, [qId]: { ...(f.given[qId] ?? NONE), ...given } },
	}));
}

/** A press on an answer takes the place of words typed for the same question. */
export function dropWords(askId: string, qId: string) {
	if (!askForm(askId).given[qId]?.other) return;
	give(askId, qId, { other: "" });
	setAskForm(askId, (f) => ({ ...f, reads: f.reads + 1 }));
}

export const goTo = (askId: string, step: number) =>
	setAskForm(askId, (f) => ({ ...f, step }));

/** One question with one pick: a tap on an option answers it. */
export function singlePick(questions: readonly AskQuestion[]): boolean {
	return questions.length === 1 && !questions[0]?.multiSelect;
}

/** The question on screen, when the message box holds its own answer. */
export function ownAnswerTo(ask: PendingAsk, step: number): AskQuestion | null {
	const q = ask.kind === "question" ? ask.questions?.[step] : undefined;
	return q?.allowOther ? q : null;
}

/**
 * On to the next question. After the last, the whole answer to send, or null while one the agent
 * needs is still open, which then comes on screen.
 */
export function goOn(ask: PendingAsk): AskAnswer | null {
	const questions = ask.questions ?? [];
	const form = askForm(ask.askId);
	if (form.step < questions.length - 1) {
		goTo(ask.askId, form.step + 1);
		return null;
	}
	const open = questions.findIndex(
		(q) => q.required && !isGiven(givenTo(ask, q, form)),
	);
	if (open >= 0) {
		goTo(ask.askId, open);
		return null;
	}
	const said = questions.filter((q) => isGiven(givenTo(ask, q, form)));
	if (!said.length) return { kind: "decline" };
	// Only what was answered: the agent's side refuses a set that holds an empty answer.
	return {
		kind: "question",
		answers: Object.fromEntries(
			said.map((q) => {
				const { options, other } = givenTo(ask, q, form);
				const words = other.trim();
				return [
					q.id,
					{
						// One pick and words of your own: the words are the answer.
						options: words && !q.multiSelect ? [] : [...options],
						...(words ? { other: words } : {}),
					},
				];
			}),
		),
	};
}
