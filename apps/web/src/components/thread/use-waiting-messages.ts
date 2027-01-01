// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LineMessage } from "@prismalens/wire";
import type { CanonicalEvent } from "@prismalens/wire/schemas";
import { useQueryClient } from "@tanstack/react-query";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useThreadLine } from "@/lib/api/hooks/use-thread-line";
import { orpc } from "@/lib/api/orpc-client";
import { useRead } from "@/lib/api/read";
import { senderName } from "@/lib/sender";
import type { PendingMessage, WaitingMessage } from "@/lib/thread-events";

/** How soon a queue that couldn't be read is read again for a message just sent. */
const READ_AGAIN_MS = 3_000;

/** The record shows a message this soon after the agent is given it; one that never went is not kept longer. */
const GOING_MS = 10_000;

const NONE: readonly WaitingMessage[] = [];

const rowOf = (m: LineMessage): WaitingMessage => ({
	key: m.messageId,
	messageId: m.messageId,
	...(m.origin.kind === "person" ? {} : { from: senderName(m) }),
	sendable: m.can.includes("send_now"),
	movable: m.can.includes("move"),
	onItsWay: !m.can.includes("edit"),
	...(m.editId ? { editId: m.editId } : {}),
	text: m.text,
	attachments: m.attachments,
});

/**
 * The messages waiting above the message box: the thread's stored queue, and around it the ones this
 * page is still saving and the ones just handed over that the record doesn't show yet.
 */
export function useWaitingMessages(
	threadId: string | null,
	events: readonly CanonicalEvent[],
	local: readonly PendingMessage[],
	/** The thread's events arrive here; while they don't, one handed over stays listed. */
	live: boolean,
) {
	const client = useQueryClient();
	const read = useRead("line", useThreadLine(threadId));
	const line = read.status === "ready" ? read.data : null;
	const listed = useMemo(
		() => (line ? line.messages.map(rowOf) : NONE),
		[line],
	);
	const [going, setGoing] = useState(NONE);
	const last = useRef({ threadId, listed: NONE });
	const removed = useRef(new Set<string>());
	const go = useCallback(
		(rows: readonly WaitingMessage[]) =>
			setGoing((g) => [
				...g,
				...rows.filter((r) => !g.some((m) => m.key === r.key)),
			]),
		[],
	);
	useEffect(() => {
		if (!live || !going.length) return;
		const timer = window.setTimeout(() => setGoing(NONE), GOING_MS);
		return () => window.clearTimeout(timer);
	}, [live, going]);
	// Before paint, so a message handed over never leaves the page for a frame.
	useLayoutEffect(() => {
		const before = last.current;
		last.current = { threadId, listed };
		if (before.threadId !== threadId) return setGoing(NONE);
		const left = before.listed.filter(
			(m) =>
				!listed.some((l) => l.key === m.key) && !removed.current.has(m.key),
		);
		if (left.length) go(left);
	}, [threadId, listed, go]);

	const messages = useMemo(() => {
		const has = (rows: readonly WaitingMessage[], id: string | undefined) =>
			rows.some((m) => m.messageId === id);
		const taken = new Set(
			events.flatMap((e) =>
				e.kind === "operator_message" && e.messageId ? [e.messageId] : [],
			),
		);
		const saving = local.filter((p) => p.waits);
		// One sent now is in the conversation already.
		const drawn = new Set(local.flatMap((p) => (p.waits ? [] : [p.sentAs])));
		return [
			...going.filter((m) => !has(listed, m.messageId)),
			...listed,
			...saving
				.filter((p) => !has(listed, p.sentAs) && !has(going, p.sentAs))
				.map((p) => ({
					key: p.id,
					text: p.text,
					attachments: p.attachments ?? [],
				})),
		].filter(
			(m: WaitingMessage) =>
				!m.messageId || !(taken.has(m.messageId) || drawn.has(m.messageId)),
		);
	}, [going, listed, local, events]);

	return {
		messages,
		/** A Stop or a failed run holds them: none goes until the person acts. */
		held: !!line?.paused,
		/** Reads the queue again; set while it couldn't be read, so a failed read never looks like an empty queue. */
		retry:
			read.status !== "disabled" && read.failed.length > 0 ? read.retry : null,
		/** Reads the queue again once it took a message of this page's; one the agent has by then is kept as going. */
		settle: useCallback(
			async (sent: PendingMessage) => {
				if (!threadId || !sent.sentAs) return;
				const key = orpc.threadRuns.line.queryKey({ input: { id: threadId } });
				// Until a read succeeds, this page's own copy is the only sign of the message.
				for (;;) {
					await client.invalidateQueries({ queryKey: key });
					const query = client.getQueryCache().find({ queryKey: key });
					if (query?.state.status !== "error") break;
					if (!query.getObserversCount()) return;
					await new Promise((r) => setTimeout(r, READ_AGAIN_MS));
				}
				const now = client.getQueryData(key)?.messages ?? [];
				if (!now.some((m) => m.messageId === sent.sentAs))
					go([
						{
							key: sent.sentAs,
							messageId: sent.sentAs,
							text: sent.text,
							attachments: sent.attachments ?? [],
						},
					]);
			},
			[client, threadId, go],
		),
		/** The person withdrew it here: its leaving the queue doesn't mean it goes. */
		withdrawn: useCallback((messageId: string) => {
			removed.current.add(messageId);
		}, []),
	};
}
