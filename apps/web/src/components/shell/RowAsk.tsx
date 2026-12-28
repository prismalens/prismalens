// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAnswer, PendingAsk } from "@prismalens/wire";
import type { AccessLevel } from "@prismalens/wire/config/harness";
import { useEffect, useState } from "react";
import { KEYCAP } from "@/components/shared/glyph";
import { useOperator } from "@/hooks/use-operator";
import {
	useAnswerAsk,
	useAnsweredHere,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { useAskError } from "@/lib/ask-errors";
import { setAskPicks, useAskPicks } from "@/lib/ask-picks";
import { perHost, useHost } from "@/lib/host/session";
import { cn } from "@/lib/utils";

export interface RowAskEntry {
	ask: PendingAsk;
	ended: boolean;
	accessLevel: AccessLevel | null;
}

/** Answering one ask from a list row: the keys and the buttons share this. */
export function useRowAsk(entry: RowAskEntry | undefined) {
	const answer = useAnswerAsk();
	const host = useHost();
	const { managesPairing: onHost } = useOperator();
	const ask = entry?.ask;
	const error = useAskError(ask?.askId);
	const can =
		!!ask &&
		!entry?.ended &&
		!(ask.requiresHost && !onHost) &&
		(ask.kind === "permission" || ask.kind === "question");
	const send = (a: AskAnswer) => {
		if (!ask || !can || answer.isPending) return;
		answer.mutate({ id: ask.threadId, askId: ask.askId, answer: a });
	};
	/** The one question the card itself can take; more than one opens the thread. */
	const question =
		ask?.kind === "question" && ask.questions?.length === 1
			? ask.questions[0]
			: undefined;
	const single = !!question && !question.multiSelect;
	const picked = useAskPicks(ask?.askId);
	return {
		ask,
		can,
		onHost,
		busy: answer.isPending,
		error,
		approve: () =>
			ask?.kind === "permission" &&
			send({ kind: "permission", decision: "approve", scope: "once" }),
		always: () =>
			ask?.kind === "permission" &&
			send({ kind: "permission", decision: "approve", scope: "always" }),
		decline: (reason?: string) =>
			send(
				ask?.kind === "permission"
					? {
							kind: "permission",
							decision: "deny",
							...(reason?.trim() ? { reason: reason.trim() } : {}),
						}
					: { kind: "decline" },
			),
		/** Picks option n: one choice answers at once, several wait for `submit`. False when n is no option. */
		pick: (n: number) => {
			const opt = question?.options[n - 1];
			if (!ask || !question || !opt || answer.isPending) return false;
			const ids = single
				? [opt.id]
				: picked.includes(opt.id)
					? picked.filter((o) => o !== opt.id)
					: [...picked, opt.id];
			setAskPicks(host, ask.askId, ids);
			if (single)
				send({
					kind: "question",
					answers: { [question.id]: { options: ids } },
				});
			return true;
		},
		submit: () =>
			question &&
			picked.length > 0 &&
			send({
				kind: "question",
				answers: { [question.id]: { options: [...picked] } },
			}),
		/** A typed answer, with whatever is ticked beside it. */
		write: (text: string) =>
			question &&
			text.trim() !== "" &&
			send({
				kind: "question",
				answers: {
					[question.id]: {
						options: single ? [] : [...picked],
						other: text.trim(),
					},
				},
			}),
		picked,
		question,
		single,
	};
}

export type RowAskState = ReturnType<typeof useRowAsk>;

export function Kbd({
	children,
	className,
	testId,
}: {
	children: string;
	className?: string;
	testId?: string;
}) {
	return (
		// The button's name stays its verb; the key reaches screen readers as aria-keyshortcuts.
		<kbd
			aria-hidden
			className={cn(
				KEYCAP,
				"text-text-2 touch-only:hidden max-md:hidden",
				className,
			)}
			data-testid={testId}
		>
			{children}
		</kbd>
	);
}

/** What the answer was, in the one word a row has room for. */
export const answerWord = (a: AskAnswer | undefined): string =>
	a?.kind === "permission"
		? a.decision === "approve"
			? "Approved"
			: "Declined"
		: a?.kind === "decline"
			? "Skipped"
			: "Answered";

/** How long a row says who answered its ask after the ask leaves. */
const ANSWER_NOTE_MS = 6_000;
type SeenAsk = { askId: string; shownAt: number; goneAt: number | null };
/** The ask each thread's row last showed; kept per host so a row that moves sections keeps it. */
const lastAsks = perHost(() => new Map<string, SeenAsk>());

/**
 * Keep a local Stop out of the answer note even if the ask refresh arrives before the stopped row.
 */
export function useAnswerNote(
	threadId: string,
	/** The ask it waits on; one answered here no longer counts, whatever a list still says. */
	waitingId: string | null,
	stopRequestedAt: number | undefined,
): string | null {
	const lastAsk = lastAsks(useHost());
	const answered = useAnsweredHere();
	const askId = answered.some((a) => a.askId === waitingId) ? null : waitingId;
	const [note, setNote] = useState<SeenAsk | null>(() => {
		const s = lastAsk.get(threadId);
		return s?.goneAt && Date.now() - s.goneAt < ANSWER_NOTE_MS ? s : null;
	});
	useEffect(() => {
		if (askId) {
			const prior = lastAsk.get(threadId);
			lastAsk.set(threadId, {
				askId,
				shownAt: prior?.askId === askId ? prior.shownAt : Date.now(),
				goneAt: null,
			});
			setNote(null);
			return;
		}
		const s = lastAsk.get(threadId);
		if (!s) return;
		s.goneAt ??= Date.now();
		const left = s.goneAt + ANSWER_NOTE_MS - Date.now();
		const clear = () => {
			lastAsk.delete(threadId);
			setNote(null);
		};
		if (left <= 0) return clear();
		setNote(s);
		const t = setTimeout(clear, left);
		return () => clearTimeout(t);
	}, [lastAsk, threadId, askId]);
	if (!note || askId) return null;
	const mine = answered.find((a) => a.askId === note.askId);
	if (mine) return answerWord(mine.answer);
	const stoppedWhileAsking =
		stopRequestedAt !== undefined &&
		stopRequestedAt >= note.shownAt &&
		note.goneAt !== null &&
		stopRequestedAt <= note.goneAt;
	return stoppedWhileAsking ? null : "Answered on another device";
}
