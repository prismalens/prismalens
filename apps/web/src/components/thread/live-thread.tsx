// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk, ThreadState } from "@prismalens/wire";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type AutoDecision,
	decidedForYou,
} from "@/components/thread/composer/decided";
import {
	type LiveThreadRun,
	useThreadRun,
} from "@/components/thread/useThreadRun";
import { useOpenThreadAsks } from "@/lib/api/hooks/use-open-thread-asks";
import { type ReadingPlace, threadView } from "@/lib/reading-place";
import { deriveSubagents, type SubagentView } from "@/lib/subagents";
import type { TranscriptItem } from "@/lib/thread-events";
import { ThreadWindowEvents } from "@/lib/thread-window/window-events-context";
import { useShared } from "@/lib/use-shared";
import { itemFromHash, threadLanding } from "./thread-landing";
import { failedTurnOf, useThreadItems } from "./use-thread-items";

/** What moves with every event: only the transcript and an open pane that shows it read this. */
export interface LiveThread {
	run: LiveThreadRun;
	/** The transcript's items; a failed turn's own end line is left to its dock. */
	items: TranscriptItem[];
	/** Where the thread opened: a link's item, else the place left off reading. */
	opened: { linked: string | undefined; saved: ReadingPlace | null };
}

const Live = createContext<LiveThread | null>(null);
const Page = createContext<PageFields | null>(null);

function read<T>(value: T | null): T {
	if (!value)
		throw new Error("A thread's part draws inside LiveThreadProvider");
	return value;
}

export const useLiveThread = () => read(useContext(Live));

/** The thread as its page draws it round the transcript: an event that moves none of it redraws nothing. */
export const usePageRun = () => read(useContext(Page));

/**
 * Holds the open thread's stream. `children` come from the page, so an event redraws only
 * what reads `useLiveThread`, or `usePageRun` when it changed.
 */
export function LiveThreadProvider({
	id,
	children,
}: {
	id: string;
	children: ReactNode;
}) {
	const [landing] = useState(() => threadLanding(id));
	const [opened] = useState(() => {
		const linked = itemFromHash();
		return { linked, saved: linked ? null : threadView(id).place };
	});
	const run = useThreadRun(id, { windowed: landing });
	const items = useThreadItems(run);
	const page = usePageOf(id, run, items);
	const { events } = run;
	const windowed = !!run.window;
	// Slots on this page read the window, never the whole record (#1101 cat 12).
	const windowEvents = useMemo(
		() => (windowed ? { threadId: id, events } : null),
		[windowed, id, events],
	);
	return (
		<ThreadWindowEvents.Provider value={windowEvents}>
			<Live.Provider value={{ run, items, opened }}>
				<Page.Provider value={page}>{children}</Page.Provider>
			</Live.Provider>
		</ThreadWindowEvents.Provider>
	);
}

const NO_EVENTS: CanonicalEvent[] = [];

export interface PageFields
	extends Pick<
		LiveThreadRun,
		| "thread"
		| "isLoading"
		| "error"
		| "refetch"
		| "isActive"
		| "ended"
		| "resumable"
		| "resumeBlockedReason"
		| "stopRequested"
		| "stop"
		| "sendMessage"
		| "asks"
		| "queued"
		| "queueHeld"
		| "retryQueued"
		| "withdrawn"
	> {
	/** The open asks, before the ones this page was told wait no longer. */
	listedAsks: PendingAsk[];
	answeredHere: ReturnType<typeof useOpenThreadAsks>["answeredHere"];
	decided: AutoDecision[];
	subagents: SubagentView[];
	recallable: string[];
	/** When the person last wrote; a message from an app, a thread or a restart is not theirs. */
	lastMessageAt: string | null;
	/** The agent is starting, and no event says more yet. */
	starting: boolean;
	/** A failed turn's last words, and its error as the record holds it. */
	lastSaid: string | null;
	lastError: CanonicalEvent | undefined;
	/** The record once no event moves it; empty while one may. */
	restingEvents: CanonicalEvent[];
	/** The record this moment, for a press; reading it redraws nothing. */
	eventsNow: () => CanonicalEvent[];
	/** Whether PrismaLens's tools reached the agent, by turn. */
	toolConnections: ThreadState["toolConnections"];
	pull: (() => void) | undefined;
	hasBefore: boolean;
}

function usePageOf(
	id: string,
	run: LiveThreadRun,
	items: readonly TranscriptItem[],
): PageFields {
	const { events, isActive, thread } = run;
	const win = run.window;
	const latest = useRef(events);
	latest.current = events;
	const eventsNow = useCallback(() => latest.current, []);
	const { openAsks: listedAsks, answeredHere } = useOpenThreadAsks(
		id,
		events,
		run.openAsks,
		win?.delta,
	);
	const decided = useMemo(() => decidedForYou(events), [events]);
	const subagents = useMemo(
		() => deriveSubagents(events, { ended: !isActive }),
		[events, isActive],
	);
	const sent = useMemo(
		() =>
			items.flatMap((i) => (i.kind === "operator" && !i.senders ? [i] : [])),
		[items],
	);
	// Up in an empty box recalls the thread's own messages too, on a restored thread (#1101 row 13).
	const recallable = useMemo(() => sent.map((i) => i.text).reverse(), [sent]);
	const lastMessageAt =
		sent.findLast((i) => !i.inbound && !i.system && !i.restart)?.at ?? null;
	const failed = !!thread && failedTurnOf(thread, isActive);
	const last = failed
		? items.findLast((i) => i.kind === "prose" || i.kind === "line")
		: undefined;
	const lastSaid = last && "text" in last ? last.text : null;
	const lastError = failed
		? events.findLast((e) => e.kind === "error")
		: undefined;
	return useShared<PageFields>({
		thread,
		isLoading: run.isLoading,
		error: run.error,
		refetch: run.refetch,
		isActive,
		ended: run.ended,
		resumable: run.resumable,
		resumeBlockedReason: run.resumeBlockedReason,
		stopRequested: run.stopRequested,
		stop: run.stop,
		sendMessage: run.sendMessage,
		asks: run.asks,
		queued: run.queued,
		queueHeld: run.queueHeld,
		retryQueued: run.retryQueued,
		withdrawn: run.withdrawn,
		listedAsks,
		answeredHere,
		decided,
		subagents,
		recallable,
		lastMessageAt,
		starting: items.some((i) => i.kind === "thinking" && !!i.starting),
		lastSaid,
		lastError,
		restingEvents: isActive ? NO_EVENTS : events,
		eventsNow,
		toolConnections: win?.state?.toolConnections,
		pull: win?.pull,
		hasBefore: !!win?.hasBefore,
	});
}
