// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { undeliveredFirstMessage } from "@prismalens/wire";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { LiveThreadRun } from "@/components/thread/useThreadRun";
import type { useScheduledItems } from "@/lib/api/hooks/use-scheduled-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { waitsWords } from "@/lib/line-words";
import { onceEach, type TranscriptItem } from "@/lib/thread-events";
import { useLineCrossing } from "./use-line-crossing";
import type { MessageEditing } from "./use-message-edit";
import { type HeldLine, WaitingList } from "./WaitingList";

/** What the page hands the line: none of it moves as the thread streams or a message joins. */
export interface QueuePage {
	editing: MessageEditing;
	/** The box that edits a waiting message in its place. */
	editor: ReactNode;
	onSave: () => void;
	operates: boolean;
	jobsHeld: number;
	resume: ReturnType<typeof useScheduledItems>["resume"];
	canRetry: boolean;
	retryGoesOn: boolean;
	onFocusLost: () => void;
	nowLabel?: string;
	nowLabels?: Parameters<typeof WaitingList>[0]["nowLabels"];
}

/** The waiting, handed-over and unread messages at the conversation's end, and the items above them. */
export function useLiveQueue(
	id: string,
	run: LiveThreadRun,
	items: TranscriptItem[],
	{
		editing,
		editor,
		onSave,
		operates,
		jobsHeld,
		resume,
		canRetry,
		retryGoesOn,
		onFocusLost,
		nowLabel,
		nowLabels,
	}: QueuePage,
): {
	items: TranscriptItem[];
	tail: ReactNode;
	/** Every message that has waited on this page. */
	waited: Set<string>;
	waits: string | null;
} {
	const handed = useMemo(
		() =>
			new Set(
				run.events.flatMap((e) =>
					e.kind === "operator_message" && e.messageId ? [e.messageId] : [],
				),
			),
		[run.events],
	);
	const given = useMemo(
		() => [
			// An older read of the line can still list one the conversation has.
			...run.handed.filter((m) => !handed.has(m.messageId)),
			// What Send now put in the running turn, until the server lists it.
			...run.pending
				.filter(
					(p) =>
						p.mode === "now" &&
						!p.startsTurn &&
						!p.undelivered &&
						!handed.has(p.messageId ?? "") &&
						!run.handed.some((m) => m.messageId === p.messageId) &&
						!run.queued.some((m) => m.messageId === p.messageId),
				)
				.map((p) => ({
					messageId: p.messageId ?? p.id,
					text: p.text,
					attachments: p.attachments ?? [],
					quotes: p.quotes,
					references: p.references,
					kind: "person" as const,
					why: "Not with the agent yet",
					sending: true as const,
					handedAt: p.at,
				})),
		],
		[run.handed, run.pending, run.queued, handed],
	);
	const [removedHere, setRemovedHere] = useState<readonly string[]>([]);
	const settledIds = useMemo(
		() =>
			new Set([
				...handed,
				...removedHere,
				...run.events.flatMap((e) =>
					e.kind === "message_withdrawn" && e.messageId ? [e.messageId] : [],
				),
			]),
		[handed, removedHere, run.events],
	);
	const line = useLineCrossing({
		queued: run.queued,
		lineAt: run.lineAt,
		done: settledIds,
		given: useMemo(
			() => new Set([...given, ...run.unsure].map((m) => m.messageId)),
			[given, run.unsure],
		),
	});
	const waited = useRef(new Set<string>()).current;
	for (const m of [...line.rows, ...given])
		if (m.messageId) waited.add(m.messageId);
	const lineHeld = !!run.linePaused && run.queued.some((m) => !m.passesHold);
	const unsent = undeliveredFirstMessage(run.events);
	const retrySends = unsent ? "unread" : (run.retrySends ?? "again");
	const resends =
		canRetry && retrySends === "unread"
			? unsent
				? {
						messageId: "first",
						text: unsent.text,
						attachments: unsent.attachments ?? [],
						why: "The agent never got this",
						handedAt: unsent.ts,
					}
				: run.resends
			: undefined;
	const held: HeldLine | null =
		lineHeld && run.linePaused && !retryGoesOn
			? {
					paused: run.linePaused,
					jobs: jobsHeld,
					pending: resume.isPending,
					error: resume.error ? getErrorMessage(resume.error) : null,
					onFocusLost,
					...(operates
						? {
								onContinue: () =>
									run.linePaused &&
									resume.mutate({ since: run.linePaused.since }),
							}
						: {}),
				}
			: null;
	const tail =
		line.rows.length || given.length || run.unsure.length || resends ? (
			<WaitingList
				queued={line.rows}
				crossing={line.crossing}
				given={given}
				unsure={run.unsure}
				resends={resends}
				held={held}
				viewOnly={!operates}
				runId={id}
				editing={editing}
				editor={editor}
				onRemoved={(id) => setRemovedHere((r) => [...r, id])}
				onSave={onSave}
				nowLabel={nowLabel}
				{...(nowLabels ? { nowLabels } : {})}
			/>
		) : null;
	const ids = new Set(
		[...given, ...run.unsure, ...(resends ? [resends] : [])].map(
			(m) => m.messageId,
		),
	);
	for (const m of line.rows) ids.add(m.messageId ?? m.key);
	// One just sent is drawn under this page's own id for it until the server's comes.
	for (const p of run.pending)
		if (p.messageId && ids.has(p.messageId)) ids.add(p.id);
	const above = onceEach(items, run.events, {
		ids,
		...(resends && unsent ? { opening: unsent.seq } : {}),
	});
	return {
		items: above,
		tail,
		waited,
		waits: line.rows.length ? waitsWords(line.rows.length, !!held) : null,
	};
}
