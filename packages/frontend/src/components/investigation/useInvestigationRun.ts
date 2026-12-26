// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	type FollowUpKind,
	isWorkflowLive,
	isWorkflowTerminal,
	type RunChoice,
	type RunState,
	runState,
} from "@prismalens/contracts";
import {
	replaceEqualDeep,
	useMutationState,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deriveSteps } from "@/components/run/run-steps";
import { useInvestigationEventsHistory } from "@/lib/api/hooks/use-investigation-events";
import { useInvestigationStream } from "@/lib/api/hooks/use-investigation-stream";
import {
	investigationKeys,
	useCancelInvestigation,
	useSendInvestigationMessage,
} from "@/lib/api/hooks/use-investigations-orpc";
import { useThreadLine } from "@/lib/api/hooks/use-thread-line";
import { orpc } from "@/lib/api/orpc-client";
import { useRead } from "@/lib/api/read";
import type { MessageFields } from "@/lib/composer-send";
import {
	type AttachmentView,
	givenMessage,
	handedMessages,
	latestAgentText,
	lineMessages,
	type PendingMessage,
	queuedMessages,
	unsureMessages,
} from "@/lib/investigation-events";
import { randomId } from "@/lib/random-id";
import { deriveAsks } from "@/lib/run-asks";
import { overlayAsks, queueEvents } from "@/lib/thread-window/overlay";
import { useThreadWindow } from "@/lib/thread-window/use-thread-window";

/** The API answered 409: the run ended before the message reached it. */
export function isConflict(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const e = error as { status?: unknown; code?: unknown };
	return e.status === 409 || e.code === "CONFLICT";
}

/** Whether an error carries a sentence for the person, not only a status name. */
const hasReason = (error: unknown): boolean =>
	error instanceof Error && /\s/.test(error.message.trim());

/**
 * The stored events, then the live ones, once each by `(branchId, seq)`: a
 * follow-up streams after a finished run's history (#747).
 */
export function mergeRunEvents(
	history: CanonicalEvent[],
	live: CanonicalEvent[],
): CanonicalEvent[] {
	const seen = new Set<string>();
	const out: CanonicalEvent[] = [];
	for (const e of [...history, ...live]) {
		const key = `${e.branchId}:${e.seq}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(e);
	}
	return out.sort((a, b) => a.seq - b.seq);
}

/** `next`, keeping each part of the previous value it deep-equals, so unchanged steps keep identity (#874). */
export function useShared<T>(next: T): T {
	// Written after commit, never in render: a discarded render must not leave its input behind.
	const last = useRef({ next, shared: next });
	const shared =
		last.current.next === next
			? last.current.shared
			: replaceEqualDeep(last.current.shared, next);
	useEffect(() => {
		last.current = { next, shared };
	});
	return shared;
}

/** How many calls under `mutationKey` have succeeded. */
function useSucceeded(mutationKey: readonly unknown[]): number {
	return useMutationState({
		filters: { mutationKey, status: "success" },
		select: (m) => m.state.submittedAt,
	}).length;
}

/** Only an ended run takes a follow-up; a live one takes messages (#747). */
export function followUpState(
	investigation: {
		status: string;
		resumable?: boolean;
		continuable?: boolean;
		resumeBlockedReason?: string | null;
	} | null,
): {
	resumable: boolean;
	continuable: boolean;
	resumeBlockedReason: string | null;
} {
	if (!investigation || !isWorkflowTerminal(investigation.status))
		return { resumable: false, continuable: false, resumeBlockedReason: null };
	return {
		resumable: !!investigation.resumable,
		continuable: !!investigation.continuable,
		resumeBlockedReason: investigation.resumeBlockedReason ?? null,
	};
}

const END_CATCH_UP_RETRY_MS = 3000;

export function useInvestigationRun(
	investigationId: string | null,
	opts?: {
		/** Read the record in windows (#1101 cat 12): the thread page; others read it whole. */
		windowed?: { at?: string; position?: string };
	},
) {
	const queryClient = useQueryClient();
	const enabled = !!investigationId;
	const id = investigationId ?? "";
	const windowed = !!opts?.windowed;

	const query = useQuery({
		...orpc.investigations.get.queryOptions({ input: { id } }),
		enabled,
	});
	const investigation = query.data ?? null;

	const isActive = !!investigation && isWorkflowLive(investigation.status);
	const stream = useInvestigationStream(id, {
		enabled: enabled && isActive && !windowed,
	});
	// A follow-up can end before a refetch ever sees it live, so no stream carries its
	// events: poll the history until an event past the send lands on an ended run.
	const [followUpFrom, setFollowUpFrom] = useState<{
		runId: string;
		seq: number;
	} | null>(null);
	const awaitingFollowUp = followUpFrom?.runId === id;
	const refresh = useCallback(() => {
		queryClient.invalidateQueries({ queryKey: investigationKeys.detail(id) });
		queryClient.invalidateQueries({ queryKey: investigationKeys.lists() });
	}, [queryClient, id]);
	const win = useThreadWindow(id, {
		enabled: windowed && !!investigation,
		live: isActive,
		at: opts?.windowed?.at,
		position: opts?.windowed?.position,
		onDone: refresh,
	});
	const streamFailed = windowed
		? isActive && win.connection === "reconnecting"
		: isActive && stream.status === "error";
	// History is read once; while no stream carries events, they are read on from the last seq (#874).
	const history = useInvestigationEventsHistory(id, {
		enabled: !!investigation && !windowed,
		pollMs: streamFailed ? 3000 : awaitingFollowUp && !isActive ? 2000 : false,
	});
	const { pull } = win;
	const catchUp = useCallback(
		() => (windowed ? Promise.resolve(pull()) : history.catchUp()),
		[windowed, pull, history.catchUp],
	);
	const historyEvents = history.data;
	const liveEvents = isActive ? stream.events : null;
	const mergedEvents = useMemo(
		() =>
			windowed ? [] : mergeRunEvents(historyEvents ?? [], liveEvents ?? []),
		[windowed, historyEvents, liveEvents],
	);
	const events = windowed ? win.events : mergedEvents;
	// A follow-up that may end before it streams: read on from the cursor until it lands (#874).
	useEffect(() => {
		if (!windowed || !awaitingFollowUp || isActive) return;
		const t = window.setInterval(pull, 2000);
		return () => window.clearInterval(t);
	}, [windowed, awaitingFollowUp, isActive, pull]);
	// An answer, an Undo or a Restore writes its row to the record; a page not streaming reads it now (#1101, #1193).
	const answered = useSucceeded(orpc.investigations.answerAsk.mutationKey());
	const undone = useSucceeded(orpc.threads.rewindUndo.mutationKey());
	const restored = useSucceeded(orpc.threads.rewindRestore.mutationKey());
	const written = answered + undone + restored;
	useEffect(() => {
		if (written) void catchUp();
	}, [written, catchUp]);
	const lastSeq = events[events.length - 1]?.seq ?? -1;
	const ended = !!investigation && isWorkflowTerminal(investigation.status);
	useEffect(() => {
		if (!awaitingFollowUp || isActive || !ended) return;
		if (lastSeq > (followUpFrom?.seq ?? -1)) setFollowUpFrom(null);
	}, [awaitingFollowUp, isActive, ended, lastSeq, followUpFrom]);

	const { data: statusData } = useQuery({
		...orpc.investigations.getStatus.queryOptions({ input: { id } }),
		enabled: !!investigation,
		refetchInterval: streamFailed ? 3000 : false,
	});

	const wasActive = useRef(isActive);
	const endCatchUp = useRef<"idle" | "pending" | "running">("idle");
	const [endCatchUpRetry, setEndCatchUpRetry] = useState(0);
	useEffect(() => {
		// The run just ended, possibly with its stream down: read what was recorded after the last catch-up (#874).
		if (wasActive.current && !isActive && !windowed)
			endCatchUp.current = "pending";
		wasActive.current = isActive;
	}, [isActive, windowed]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: endCatchUpRetry re-runs the read after a failure.
	useEffect(() => {
		// Held until history loads; a failed read retries, since nothing refetches an ended run's history.
		if (
			isActive ||
			endCatchUp.current !== "pending" ||
			historyEvents === undefined
		)
			return;
		endCatchUp.current = "running";
		catchUp().then(
			() => {
				endCatchUp.current = "idle";
			},
			() => {
				endCatchUp.current = "pending";
				setTimeout(
					() => setEndCatchUpRetry((n) => n + 1),
					END_CATCH_UP_RETRY_MS,
				);
			},
		);
	}, [isActive, historyEvents, catchUp, endCatchUpRetry]);
	useEffect(() => {
		if (windowed) return;
		// The stream's first events: what was recorded between the history read and its replay.
		if (stream.status === "streaming") catchUp().catch(() => {});
		if (stream.status === "completed" || stream.status === "failed") {
			queryClient.invalidateQueries({
				queryKey: investigationKeys.detail(id),
			});
			queryClient.invalidateQueries({ queryKey: investigationKeys.lists() });
			catchUp().catch(() => {});
		}
	}, [windowed, stream.status, id, queryClient, catchUp]);

	// Stop and messages belong to one run: another selection starts clean.
	const [stopRequestedFor, setStopRequestedFor] = useState<string | null>(null);
	const [pending, setPending] = useState<{
		runId: string;
		items: PendingMessage[];
	}>({ runId: id, items: [] });
	const [undeliverable, setUndeliverable] = useState<string | null>(null);
	useEffect(() => {
		setPending({ runId: id, items: [] });
		setUndeliverable(null);
	}, [id]);

	const cancel = useCancelInvestigation();
	const message = useSendInvestigationMessage();

	const stopRequested =
		isActive && (stopRequestedFor === id || !!investigation?.stopRequestedAt);
	const failed = !!investigation && investigation.status === "failed";
	const state: RunState | null = investigation
		? runState(investigation.status, {
				hasEvents: events.length > 0,
				stopRequested,
			})
		: null;

	const lastEventAt = events[events.length - 1]?.ts ?? null;
	const latestText = useMemo(
		() =>
			(isActive && !windowed ? stream.latestText : null) ??
			latestAgentText(events),
		[isActive, windowed, stream.latestText, events],
	);

	const { mutate: cancelMutate } = cancel;
	const stop = useCallback(
		(opts?: { onSuccess?: () => void; onError?: (error: unknown) => void }) => {
			setStopRequestedFor(id);
			cancelMutate(
				{ id },
				{
					onSuccess: () => {
						// The answer carries the stop; kept here too, it would mark the next turn as stopping.
						setStopRequestedFor(null);
						opts?.onSuccess?.();
					},
					onError: (error) => {
						setStopRequestedFor(null);
						opts?.onError?.(error);
					},
				},
			);
		},
		[cancelMutate, id],
	);

	const unanswered = useRef<{ content: string; messageId: string } | null>(
		null,
	);
	const { mutateAsync: messageSend } = message;
	/**
	 * Settles once the API answered: what became of the message, or false on a 409 without a reason (the text
	 * waits as undeliverable); any other failure rejects so the box keeps what was typed and says why.
	 */
	const sendMessage = useCallback(
		async (
			text: string,
			mode: "queue" | "now",
			opts?: {
				branchId?: string;
				attachments?: AttachmentView[];
				/** What the message asks for; a live row refuses a mismatch (#673 w59). */
				kind?: FollowUpKind;
				/** A finished run's follow-up in another agent or model. */
				to?: RunChoice;
				/** The envelope's quotes, references, draft and cold-dock choices (lib/composer-send.ts). */
				fields?: MessageFields;
				/** Retry on a failed turn: it goes before the waiting messages. */
				retry?: boolean;
			},
		): Promise<false | "queued" | "sent"> => {
			const places = opts?.fields?.attachmentsAt;
			const attachments = (opts?.attachments ?? []).map((a, i) =>
				places?.[i] === undefined ? a : { ...a, at: places[i] },
			);
			const local: PendingMessage = {
				id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				text,
				mode,
				at: new Date().toISOString(),
				attachments,
				...(opts?.fields?.quotes?.length ? { quotes: opts.fields.quotes } : {}),
				...(opts?.fields?.references?.length
					? { references: opts.fields.references }
					: {}),
				...(isActive ? {} : { startsTurn: true }),
			};
			setUndeliverable(null);
			setPending((p) => ({ runId: p.runId, items: [...p.items, local] }));
			// The same words pressed again after a lost answer go under the same id, so they are one message.
			const { draftRev: _rev, ...said } = opts?.fields ?? {};
			const content = JSON.stringify([
				id,
				text,
				said,
				opts?.to,
				attachments.map((a) => [a.name, a.size]),
			]);
			if (unanswered.current?.content !== content)
				unanswered.current = { content, messageId: randomId() };
			let result: Awaited<ReturnType<typeof messageSend>>;
			try {
				result = await messageSend({
					id,
					text,
					mode,
					messageId: unanswered.current.messageId,
					branchId: opts?.branchId,
					...(opts?.kind ? { kind: opts.kind } : {}),
					...(opts?.retry ? { retry: true } : {}),
					...opts?.to,
					...opts?.fields,
					...(attachments.length
						? { attachments: attachments.map((a) => a.id) }
						: {}),
				});
				unanswered.current = null;
			} catch (error) {
				if (isConflict(error) && !hasReason(error)) {
					setPending((p) => ({
						runId: p.runId,
						items: p.items.map((m) =>
							m.id === local.id ? { ...m, undelivered: true } : m,
						),
					}));
					setUndeliverable(text);
					return false;
				}
				setPending((p) => ({
					runId: p.runId,
					items: p.items.filter((m) => m.id !== local.id),
				}));
				throw error;
			}
			const { messageId } = result;
			if (messageId)
				setPending((p) => ({
					runId: p.runId,
					items: p.items.map((m) =>
						m.id === local.id
							? { ...m, messageId, startsTurn: result.state === "resumed" }
							: m,
					),
				}));
			// A follow-up reopened the run: refetch so it reads live and the stream connects.
			if (result.state !== "resumed")
				return result.state === "queued" ? "queued" : "sent";
			// A stop on the finished run must not read as a stop on its follow-up.
			setStopRequestedFor(null);
			setFollowUpFrom({ runId: id, seq: lastSeq });
			queryClient.invalidateQueries({ queryKey: investigationKeys.detail(id) });
			catchUp().catch(() => {});
			return "sent";
		},
		[messageSend, id, isActive, queryClient, lastSeq, catchUp],
	);

	const lineQuery = useThreadLine(investigationId);
	const lineRead = useRead("messages", lineQuery);
	const line = lineRead.status === "ready" ? lineRead.data : null;
	// Once the stored line has a just-sent message, the line alone says where it is.
	useEffect(() => {
		const held = new Set(
			[...(line?.messages ?? []), ...(line?.handed ?? [])].map(
				(m) => m.messageId,
			),
		);
		if (!held.size) return;
		setPending((p) =>
			p.items.some((m) => m.messageId && held.has(m.messageId))
				? {
						runId: p.runId,
						items: p.items.filter(
							(m) => !m.messageId || !held.has(m.messageId),
						),
					}
				: p,
		);
	}, [line, pending.items]);
	const unsure = useMemo(() => unsureMessages(line), [line]);
	const handed = useMemo(() => handedMessages(line), [line]);
	const resends = useMemo(
		() => line?.resends && givenMessage(line.resends),
		[line],
	);
	const pendingItems = pending.runId === id ? pending.items : [];
	const winState = win.state;
	const winDelta = win.delta;
	const listed = useRef(new Set<string>());
	const queued = useMemo(() => {
		// The stored line outlives the run; what only the run held ends with it.
		const stored = lineMessages(line);
		for (const m of stored) if (m.messageId) listed.current.add(m.messageId);
		if (!isActive) return stored;
		const held = new Set(stored.map((m) => m.messageId));
		// The server's open queue, then what this page saw since it opened.
		const seen = windowed
			? [...queueEvents(id, winState?.queue ?? []), ...events, ...winDelta]
			: events;
		return [
			...stored,
			// One the line listed before and lists no more is gone, also while its event is still to come.
			...queuedMessages(seen, pendingItems).filter(
				(m) =>
					!m.messageId ||
					!(held.has(m.messageId) || listed.current.has(m.messageId)),
			),
		];
	}, [line, isActive, windowed, id, winState, winDelta, events, pendingItems]);
	// A close the window read on a catch-up counts as much as one the stream delivered.
	const winEvents = win.events;
	const openAsks = useMemo(
		() =>
			windowed
				? overlayAsks(id, winState?.openAsks ?? [], [...winEvents, ...winDelta])
				: null,
		[windowed, id, winState, winEvents, winDelta],
	);
	const stepsBefore = windowed ? win.context.stepsBefore : 0;
	const cwd = investigation?.workspace?.cwd;
	const steps = useShared(
		useMemo(
			() => deriveSteps(events, { cwd, ended: !isActive, stepsBefore }),
			[events, cwd, isActive, stepsBefore],
		),
	);
	const asks = useShared(
		useMemo(
			() => deriveAsks(events, steps, { live: isActive, cwd }),
			[events, steps, isActive, cwd],
		),
	);
	// The run waits on you: an ask streamed in, or the row says so (#673 w5-14).
	const awaiting =
		isActive &&
		(asks.some((a) => a.state === "waiting") ||
			(!!investigation?.awaitingApprovalAt && asks.length === 0));

	return {
		investigation,
		isLoading: enabled && query.isLoading,
		error: query.error,
		refetch: query.refetch,
		isRefetching: query.isRefetching,
		events,
		/** The event history is still loading, or did not load: not the same as no events (#848). */
		eventsLoading: windowed ? win.loading : history.isLoading,
		eventsError: windowed
			? !!win.openError && win.source === "none"
			: history.isError,
		/** The windowed record (#1101 cat 12); null on pages that read it whole. */
		window: windowed ? win : null,
		/** Windowed: the open asks of the whole thread, not just the window. */
		openAsks,
		latestText,
		lastEventAt,
		state,
		isActive,
		ended,
		...followUpState(investigation),
		failed,
		streamFailed,
		jobProgress: statusData?.job?.progress ?? 0,
		jobState: statusData?.job?.state ?? null,
		stop,
		stopRequested,
		isStopping: cancel.isPending,
		sendMessage,
		isSending: message.isPending,
		pending: pendingItems,
		/** Messages waiting for the agent's next pause, across reloads (#820). */
		queued,
		/** Set while the stored line is held until a person resumes it. */
		linePaused: line?.paused ?? null,
		/** When the stored line was last read, on this page's clock. */
		lineAt: lineQuery.dataUpdatedAt,
		/** What Retry sends on a failed run, when it isn't "Try that again.". */
		retrySends: line?.retrySends,
		/** The message that Retry sends again. */
		resends,
		/** Messages already sent again. */
		sentAgain: line?.sentAgain,
		/** What the agent may not have read, until a person sends it again or dismisses it. */
		unsure,
		handed,
		/** The turn takes a message while it works. */
		takesNow: !!line?.takesNow,
		takesPictures: !!line?.takesPictures,
		waiting: queued.length,
		steps,
		asks,
		awaiting,
		undeliverable,
	};
}

export type InvestigationRun = ReturnType<typeof useInvestigationRun>;
