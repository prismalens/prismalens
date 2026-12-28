// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	HOST_STOPS,
	type PendingAsk,
	type StoppedBy,
	type ThreadState,
} from "@prismalens/wire";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
	useRef,
	useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { modelNamer, useAgentChoice } from "@/components/agent/agent-choice";
import {
	type AutoDecision,
	decidedForYou,
} from "@/components/thread/composer/decided";
import { hasTranscriptNode } from "@/components/thread/transcript/registry";
import {
	type LiveThreadRun,
	useThreadRun,
} from "@/components/thread/useThreadRun";
import { useOpenThreadAsks } from "@/lib/api/hooks/use-open-thread-asks";
import { useThreadStatuses } from "@/lib/api/hooks/use-threads-orpc";
import { formatClock } from "@/lib/format-time";
import { useHost } from "@/lib/host/session";
import { type ReadingPlace, threadView } from "@/lib/reading-place";
import { deriveSubagents, type SubagentView } from "@/lib/subagents";
import {
	deriveTranscript,
	firstToGo,
	type TranscriptItem,
} from "@/lib/thread-events";
import { ThreadWindowEvents } from "@/lib/thread-window/window-events-context";
import { useShared } from "@/lib/use-shared";
import { itemFromHash, threadLanding } from "./thread-landing";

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
	const host = useHost();
	const [landing] = useState(() => threadLanding(host, id));
	const [opened] = useState(() => {
		const linked = itemFromHash();
		return { linked, saved: linked ? null : threadView(host, id).place };
	});
	const run = useThreadRun(id, { windowed: landing });
	const statuses = useThreadStatuses([id]);
	const items = useItems(run, statuses.data?.statuses[id]?.stoppedBy);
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

function useItems(run: LiveThreadRun, stoppedBy: StoppedBy | undefined) {
	const { harnesses } = useAgentChoice();
	const inv = run.thread;
	const win = run.window;
	const harness = harnesses.find((h) => h.id === inv?.harness);
	const all = useMemo(
		() =>
			deriveTranscript(run.events, {
				pending: run.pending,
				...(win
					? {
							prior: {
								agent: win.context.agentBefore,
								ended: win.context.endsBefore > 0,
								operators: win.context.operatorsBefore,
							},
							atTail: !win.hasAfter,
						}
					: {}),
				nodes: hasTranscriptNode,
				modelName: modelNamer(harness),
				agentName: (h) => harnesses.find((x) => x.id === h)?.label ?? h,
				run: inv
					? {
							id: inv.id,
							status: inv.status,
							live: run.isActive,
							stopRequested: run.stopRequested,
							...(stoppedBy ? { stoppedBy } : {}),
							error: inv.error,
							startedAt: inv.startedAt,
							completedAt: inv.completedAt,
							lastTurnOutcome: inv.lastTurnOutcome,
							accessLevel: inv.accessLevel,
							endReason: inv.endReason,
							cut: inv.cut ?? null,
							resetsAt: inv.session?.limit?.resetsAt ?? null,
						}
					: undefined,
			}),
		[
			run.events,
			run.pending,
			run.isActive,
			run.stopRequested,
			stoppedBy,
			win?.context,
			win?.hasAfter,
			inv,
			harness,
			harnesses,
		],
	);
	return useMemo(
		() => (inv ? withoutDocked(all, inv, run.isActive) : all),
		[all, inv, run.isActive],
	);
}

type Thread = NonNullable<LiveThreadRun["thread"]>;

/**
 * A failed turn says so once, in its dock: the transcript drops its own end line.
 * A cut turn has the interrupted dock and Resume instead (#1334 L3).
 */
export const failedTurnOf = (inv: Thread, active: boolean): boolean =>
	!active &&
	inv.status === "failed" &&
	!!inv.error &&
	!inv.endReason &&
	!inv.cut;

/** The items without what a dock on the composer already says. */
function withoutDocked(
	items: TranscriptItem[],
	inv: Thread,
	active: boolean,
): TranscriptItem[] {
	// The disk dock names its cause, so the transcript keeps only when it stopped (#1101 cat 23).
	const diskEnd =
		!active && (HOST_STOPS as readonly string[]).includes(inv.endReason ?? "");
	// The turn's failed end line, even with events (a PR's status) after it; a chat's
	// error end reads "stale", as a message's own end does (thread-events).
	const at =
		failedTurnOf(inv, active) || diskEnd
			? items.findLastIndex(
					(i) =>
						i.kind === "end" && (i.tone === "failed" || i.tone === "stale"),
				)
			: -1;
	// While the limit dock shows, it says the stop; the transcript's same line waits until it goes.
	if (at < 0)
		return !active && inv.session?.limit
			? items.filter((i) => i.key !== "provider-stop")
			: items;
	const end = items[at];
	if (!diskEnd || end?.kind !== "end") return items.filter((_, i) => i !== at);
	const stoppedAt = end.at || inv.completedAt;
	return items.map((it, i) =>
		i === at
			? {
					kind: "divider",
					key: "disk-stop",
					text: stoppedAt
						? `Stopped at ${formatClock(stoppedAt)}, before the agent started`
						: "Stopped before the agent started",
				}
			: it,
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
	> {
	/** What the box and the failed dock take from the line; a message joining it moves none of this. */
	line: {
		awaiting: boolean;
		waiting: boolean;
		held: boolean;
		paused: LiveThreadRun["linePaused"];
		retrySends: LiveThreadRun["retrySends"];
		/** On a failed turn, how many messages Retry lets go on. */
		retryCount: number;
		takesNow: boolean;
		takesPictures: boolean;
		/** What Ctrl+Enter sends from an empty box. */
		next: { messageId: string; keepsWork: boolean } | null;
	};
	/** The open asks, before the ones this page was told wait no longer. */
	listedAsks: PendingAsk[];
	answeredHere: ReturnType<typeof useOpenThreadAsks>["answeredHere"];
	decided: AutoDecision[];
	subagents: SubagentView[];
	recallable: string[];
	/** When the person last sent a message. */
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
	pull: (() => void) | undefined;
	hasBefore: boolean;
	toolConnections: ThreadState["toolConnections"] | undefined;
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
	const { openAsks: listed, answeredHere } = useOpenThreadAsks(
		id,
		events,
		run.openAsks,
		win?.delta,
	);
	const listedAsks = useShared(listed);
	const first = firstToGo(run.queued);
	const line = useShared({
		awaiting: run.awaiting,
		waiting: run.queued.length > 0,
		held: !!run.linePaused && run.queued.some((m) => !m.passesHold),
		paused: run.linePaused,
		retrySends: run.retrySends,
		retryCount:
			thread && failedTurnOf(thread, isActive)
				? run.queued.filter((m) => !m.editId).length
				: 0,
		takesNow: run.takesNow,
		takesPictures: run.takesPictures,
		next: first?.messageId
			? {
					messageId: first.messageId,
					keepsWork: !!first.now && first.now !== "stops",
				}
			: null,
	});
	const decided = useShared(useMemo(() => decidedForYou(events), [events]));
	const subagents = useShared(
		useMemo(
			() => deriveSubagents(events, { ended: !isActive }),
			[events, isActive],
		),
	);
	const sent = useMemo(
		() => items.flatMap((i) => (i.kind === "operator" ? [i] : [])),
		[items],
	);
	// Up in an empty box recalls the thread's own messages too, on a restored thread (#1101 row 13).
	const recallable = useShared(
		useMemo(
			() => sent.flatMap((i) => (i.senders ? [] : [i.text])).reverse(),
			[sent],
		),
	);
	const lastMessageAt =
		sent.findLast((i) => !i.system && !i.restart)?.at ?? null;
	const failed = !!thread && failedTurnOf(thread, isActive);
	const last = failed
		? items.findLast((i) => i.kind === "prose" || i.kind === "line")
		: undefined;
	const lastSaid = last && "text" in last ? last.text : null;
	const lastError = failed
		? events.findLast((e) => e.kind === "error")
		: undefined;
	const same = useShallow((fields: PageFields) => fields);
	return same({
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
		line,
		listedAsks,
		answeredHere,
		decided,
		subagents,
		recallable,
		lastMessageAt,
		starting: items.some((i) => i.kind === "line" && i.key === "starting"),
		lastSaid,
		lastError,
		restingEvents: isActive ? NO_EVENTS : events,
		eventsNow,
		pull: win?.pull,
		hasBefore: !!win?.hasBefore,
		toolConnections: win?.state?.toolConnections,
	});
}
