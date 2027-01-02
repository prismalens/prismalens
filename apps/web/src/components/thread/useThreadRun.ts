// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	isWorkflowLive,
	isWorkflowTerminal,
	type RunChoice,
	type RunState,
	runState,
} from "@prismalens/wire";
import {
	useMutationState,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deriveSteps } from "@/components/run/run-steps";
import { useThreadEventsHistory } from "@/lib/api/hooks/use-thread-events";
import {
	threadRunKeys,
	useCancelThread,
	useSendThreadMessage,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { useThreadStream } from "@/lib/api/hooks/use-thread-stream";
import { orpc } from "@/lib/api/orpc-client";
import type { MessageFields } from "@/lib/composer-send";
import { randomId } from "@/lib/random-id";
import { deriveAsks } from "@/lib/run-asks";
import {
	type AttachmentView,
	latestAgentText,
	type PendingMessage,
} from "@/lib/thread-events";
import { overlayAsks } from "@/lib/thread-window/overlay";
import { useThreadWindow } from "@/lib/thread-window/use-thread-window";
import { useShared } from "@/lib/use-shared";
import { useWaitingMessages } from "./use-waiting-messages";

export { useShared } from "@/lib/use-shared";

/** The API answered 409: the run ended before the message reached it. */
export function isConflict(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const e = error as { status?: unknown; code?: unknown };
	return e.status === 409 || e.code === "CONFLICT";
}

/** The message whose turn is the last one, as the record shows it: what a Stop is for. */
const lastMessageId = (events: CanonicalEvent[]): string | undefined => {
	const last = events.findLast(
		(e) => e.kind === "operator_message" && !e.midTurn,
	);
	return last?.kind === "operator_message" ? last.messageId : undefined;
};

/** Whether an error carries a sentence for the person, not only a status name. */
const hasReason = (error: unknown): boolean =>
	error instanceof Error && /\s/.test(error.message.trim());

/** The API answered that it refused; any other failure may have come after it took the message. */
const isRefusal = (error: unknown): boolean => {
	const status = (error as { status?: unknown } | null)?.status;
	return typeof status === "number" && status >= 400 && status < 500;
};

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

/** How many calls under `mutationKey` have succeeded. */
function useSucceeded(mutationKey: readonly unknown[]): number {
	return useMutationState({
		filters: { mutationKey, status: "success" },
		select: (m) => m.state.submittedAt,
	}).length;
}

/** Only an ended run takes a follow-up; a live one takes messages (#747). */
export function followUpState(
	thread: {
		status: string;
		resumable?: boolean;
		resumeBlockedReason?: string | null;
	} | null,
): {
	resumable: boolean;
	resumeBlockedReason: string | null;
} {
	if (!thread || !isWorkflowTerminal(thread.status))
		return { resumable: false, resumeBlockedReason: null };
	return {
		resumable: !!thread.resumable,
		resumeBlockedReason: thread.resumeBlockedReason ?? null,
	};
}

const NO_PENDING: PendingMessage[] = [];
const END_CATCH_UP_RETRY_MS = 3000;

export function useThreadRun(
	threadId: string | null,
	opts?: {
		/** Read the record in windows (#1101 cat 12): the thread page; others read it whole. */
		windowed?: { at?: string; position?: string };
	},
) {
	const queryClient = useQueryClient();
	const enabled = !!threadId;
	const id = threadId ?? "";
	const windowed = !!opts?.windowed;

	const query = useQuery({
		...orpc.threadRuns.get.queryOptions({ input: { id } }),
		enabled,
	});
	const thread = query.data ?? null;

	const isActive = !!thread && isWorkflowLive(thread.status);
	const stream = useThreadStream(id, {
		enabled: enabled && isActive && !windowed,
	});
	// A follow-up can end before a refetch ever sees it live, so no stream carries its
	// events: poll the history until an event past the send lands on an ended run.
	const [followUpFrom, setFollowUpFrom] = useState<{
		runId: string;
		seq: number;
	} | null>(null);
	const awaitingFollowUp = followUpFrom?.runId === id;
	// A follow-up the API took, until the run is next read: a read that fails changes nothing.
	const [resumed, setResumed] = useState<{
		runId: string;
		readAt: number;
	} | null>(null);
	const detailReadAt = useRef(0);
	detailReadAt.current = query.dataUpdatedAt;
	const refresh = useCallback(() => {
		queryClient.invalidateQueries({ queryKey: threadRunKeys.detail(id) });
		queryClient.invalidateQueries({ queryKey: threadRunKeys.lists() });
	}, [queryClient, id]);
	const win = useThreadWindow(id, {
		enabled: windowed && !!thread,
		live: isActive,
		at: opts?.windowed?.at,
		position: opts?.windowed?.position,
		onDone: refresh,
	});
	const streamFailed = windowed
		? isActive && win.connection === "reconnecting"
		: isActive && stream.status === "error";
	// History is read once; while no stream carries events, they are read on from the last seq (#874).
	const history = useThreadEventsHistory(id, {
		enabled: !!thread && !windowed,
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
	const answered = useSucceeded(orpc.threadRuns.answerAsk.mutationKey());
	const undone = useSucceeded(orpc.threads.rewindUndo.mutationKey());
	const restored = useSucceeded(orpc.threads.rewindRestore.mutationKey());
	const written = answered + undone + restored;
	useEffect(() => {
		if (written) void catchUp();
	}, [written, catchUp]);
	// A turn sent from elsewhere can begin and end while this page is offline: the row never
	// reads as live, and only its later activity says the record grew (#1101 cat 12).
	const activeAt = thread?.session?.lastActivityAt ?? thread?.completedAt;
	const readAt = useRef({ id, activeAt });
	useEffect(() => {
		const last = readAt.current;
		readAt.current = { id, activeAt };
		if (isActive || last.id !== id || !last.activeAt) return;
		if (last.activeAt !== activeAt) catchUp().catch(() => {});
	}, [id, activeAt, isActive, catchUp]);
	const lastSeq = events[events.length - 1]?.seq ?? -1;
	// Read when a message is sent, so an event never makes a new `sendMessage`.
	const lastSeqNow = useRef(lastSeq);
	lastSeqNow.current = lastSeq;
	const ended = !!thread && isWorkflowTerminal(thread.status);
	useEffect(() => {
		if (!awaitingFollowUp || isActive || !ended) return;
		if (lastSeq > (followUpFrom?.seq ?? -1)) setFollowUpFrom(null);
	}, [awaitingFollowUp, isActive, ended, lastSeq, followUpFrom]);

	const { data: statusData } = useQuery({
		...orpc.threadRuns.getStatus.queryOptions({ input: { id } }),
		enabled: !!thread,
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
				queryKey: threadRunKeys.detail(id),
			});
			queryClient.invalidateQueries({ queryKey: threadRunKeys.lists() });
			catchUp().catch(() => {});
		}
	}, [windowed, stream.status, id, queryClient, catchUp]);

	// Stop and messages belong to one run: another selection starts clean.
	const root = thread?.rootRequestId ?? undefined;
	/** The message Stop was pressed on, so the next one never reads as stopping. */
	const stopKey = `${id}:${root ?? ""}`;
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

	const cancel = useCancelThread();
	const message = useSendThreadMessage();

	const stopRequested =
		isActive && (stopRequestedFor === stopKey || !!thread?.stopRequestedAt);
	const failed = !!thread && thread.status === "failed";
	const state: RunState | null = thread
		? runState(thread.status, {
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
	const shown = useRef<string | undefined>(undefined);
	shown.current = useMemo(() => lastMessageId(events), [events]);
	const stop = useCallback(
		(opts?: { onSuccess?: () => void; onError?: (error: unknown) => void }) => {
			// The events can show a message before the thread's record names it. A press then means that one,
			// so a refusal for the message before is asked again; the server still checks what runs.
			const latest = shown.current;
			const asking = (message: string | undefined) =>
				setStopRequestedFor(`${id}:${message ?? ""}`);
			asking(root);
			cancelMutate(
				{
					id,
					rootRequestId: root,
					superseded:
						latest && latest !== root
							? () => {
									asking(latest);
									return latest;
								}
							: undefined,
				},
				{
					onSuccess: () => opts?.onSuccess?.(),
					onError: (error) => {
						setStopRequestedFor(null);
						opts?.onError?.(error);
					},
				},
			);
		},
		[cancelMutate, id, root],
	);

	const pendingItems = pending.runId === id ? pending.items : NO_PENDING;
	const { delta } = win;
	const {
		messages: queued,
		held: queueHeld,
		retry: retryQueued,
		settle,
		withdrawn,
	} = useWaitingMessages(
		threadId,
		useMemo(
			() => (windowed ? [...events, ...delta] : events),
			[windowed, events, delta],
		),
		pendingItems,
		!streamFailed,
	);
	const saidItems = useMemo(
		() => pendingItems.filter((p) => !p.waits),
		[pendingItems],
	);

	const { mutateAsync: messageSend } = message;
	/** The last send whose answer was lost: what it said, and the id it went under. */
	const unanswered = useRef<{ content: string; messageId: string } | null>(
		null,
	);
	/**
	 * Settles once the API answered: true when it took the message, false on a 409 without a reason (the text
	 * waits as undeliverable); any other failure rejects so the box keeps what was typed and says why.
	 */
	const sendMessage = useCallback(
		async (
			text: string,
			mode: "queue" | "now",
			opts?: {
				branchId?: string;
				attachments?: AttachmentView[];
				/** A finished run's follow-up in another agent or model. */
				to?: RunChoice;
				/** The envelope's quotes, references, draft and cold-dock choices (lib/composer-send.ts). */
				fields?: MessageFields;
				/** Not a repeat of a send whose answer was lost, whatever it says. */
				anew?: boolean;
			},
		): Promise<boolean> => {
			const places = opts?.fields?.attachmentsAt;
			const attachments = (opts?.attachments ?? []).map((a, i) =>
				places?.[i] === undefined ? a : { ...a, at: places[i] },
			);
			const { draftRev: _rev, ...said } = opts?.fields ?? {};
			const content = JSON.stringify([
				id,
				text,
				opts?.branchId,
				said,
				opts?.to,
				attachments.map((a) => [a.name, a.size]),
			]);
			// The same words sent again after a lost answer keep their id, so the API takes them once.
			const lost =
				!opts?.anew && unanswered.current?.content === content
					? unanswered.current
					: null;
			unanswered.current = null;
			const sentAs = lost?.messageId ?? randomId();
			const local: PendingMessage = {
				id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				text,
				mode,
				at: new Date().toISOString(),
				attachments,
				sentAs,
				waits: mode === "queue" && isActive,
			};
			// The follow-up can land before its send is answered, so it counts from here.
			const from = lastSeqNow.current;
			setUndeliverable(null);
			setPending((p) => ({ runId: p.runId, items: [...p.items, local] }));
			let result: Awaited<ReturnType<typeof messageSend>>;
			try {
				result = await messageSend({
					id,
					text,
					mode,
					messageId: sentAs,
					branchId: opts?.branchId,
					...opts?.to,
					...opts?.fields,
					...(attachments.length
						? { attachments: attachments.map((a) => a.id) }
						: {}),
				});
			} catch (error) {
				if (!isRefusal(error))
					unanswered.current = { content, messageId: sentAs };
				if (isConflict(error) && !hasReason(error)) {
					setPending((p) => ({
						runId: p.runId,
						items: p.items.map((m) =>
							m.id === local.id ? { ...m, undelivered: true, waits: false } : m,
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
			const waits = mode === "queue" && result.state === "queued";
			if (waits) {
				setPending((p) => ({
					runId: p.runId,
					items: p.items.map((m) => (m.id === local.id ? { ...m, waits } : m)),
				}));
				// Not awaited: the box takes the next message while the queue is read again.
				void settle(local).then(() =>
					setPending((p) => ({
						runId: p.runId,
						items: p.items.filter((m) => m.id !== local.id),
					})),
				);
			} else if (messageId)
				setPending((p) => ({
					runId: p.runId,
					items: p.items.map((m) =>
						m.id === local.id ? { ...m, messageId, waits: false } : m,
					),
				}));
			// The lost send may have reopened the run.
			if (lost) {
				refresh();
				catchUp().catch(() => {});
			}
			// A follow-up reopened the run: refetch so it reads live and the stream connects.
			if (result.state !== "resumed") return true;
			// A stop on the finished run must not read as a stop on its follow-up.
			setStopRequestedFor(null);
			setFollowUpFrom({ runId: id, seq: from });
			setResumed({ runId: id, readAt: detailReadAt.current });
			queryClient.invalidateQueries({ queryKey: threadRunKeys.detail(id) });
			catchUp().catch(() => {});
			return true;
		},
		[messageSend, id, queryClient, catchUp, refresh, isActive, settle],
	);

	const winState = win.state;
	const winDelta = win.delta;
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
	const cwd = thread?.workspace?.cwd;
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
			(!!thread?.awaitingApprovalAt && asks.length === 0));

	return {
		thread,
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
		...followUpState(thread),
		failed,
		streamFailed,
		jobProgress: statusData?.job?.progress ?? 0,
		jobState: statusData?.job?.state ?? null,
		stop,
		stopRequested,
		isStopping: cancel.isPending,
		sendMessage,
		isSending: message.isPending,
		/** A follow-up the API took whose run has not been read again yet. */
		resuming: resumed?.runId === id && resumed.readAt === query.dataUpdatedAt,
		pending: saidItems,
		/** Messages waiting for the agent, as the thread's stored queue lists them. */
		queued,
		queueHeld,
		/** Reads the queue again, set while it couldn't be read. */
		retryQueued,
		withdrawn,
		steps,
		asks,
		awaiting,
		undeliverable,
	};
}

export type LiveThreadRun = ReturnType<typeof useThreadRun>;
