// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { compareKeys, type ThreadLinks } from "@prismalens/wire";
import {
	memo,
	type Ref,
	type RefObject,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import type { RunStep } from "@/components/run/run-steps";
import { Loading, Problem } from "@/components/shared/State";
import { Transcript } from "@/components/thread/Transcript";
import {
	RewindRowsProvider,
	rewindRowsOf,
} from "@/components/thread/transcript/nodes.rewind";
import {
	itemEventKey,
	type TranscriptWindow,
} from "@/components/thread/WindowedTranscript";
import { useAllowances } from "@/lib/api/hooks/use-allowances-orpc";
import { useAnsweredHere } from "@/lib/api/hooks/use-thread-runs-orpc";
import type { useThreadStatuses } from "@/lib/api/hooks/use-threads-orpc";
import { useRead } from "@/lib/api/read";
import { useReadAdvance } from "@/lib/attention/use-attention";
import { type FileAt, stepFile } from "@/lib/evidence-files";
import { useHost } from "@/lib/host/session";
import { lazyPart } from "@/lib/lazy";
import {
	keepThreadView,
	type ReadingPlace,
	threadView,
} from "@/lib/reading-place";
import { withAlways, withAnswers } from "@/lib/run-asks";
import type { TranscriptItem } from "@/lib/thread-events";
import { openNewThread, quoteOf, setItemJumper } from "./composer/quote";
import type { FindView } from "./find/find-highlight";
import { type QueuePage, useLiveQueue } from "./live-queue";
import { failedTurnOf, useLiveThread } from "./live-thread";
import { useKeptPlace } from "./thread-landing";
import type { RewindTarget } from "./use-rewind";
import type { useSettled } from "./use-settled";
import { useTranscriptJumps } from "./use-transcript-jumps";

const TranscriptRail = lazyPart(() =>
	import("./rail/TranscriptRail").then((m) => m.TranscriptRail),
);

/** Index entries before the loaded window: the phone's "N earlier" (#1101 category 5). */
function earlierCount(
	entries: readonly (readonly [string, ...unknown[]])[] | undefined,
	lo: string | null,
): number {
	if (!entries || !lo) return 0;
	return entries.filter((e) => compareKeys(e[0], lo) < 0).length;
}

/** What the page's find bar asks of the transcript. */
export interface TranscriptJumps {
	/** The first row on screen. */
	first: () => string | null;
	goTo: (key: string) => Promise<void>;
}

type TranscriptProps = Parameters<typeof Transcript>[0];
type ThreadStatus = NonNullable<
	ReturnType<typeof useThreadStatuses>["data"]
>["statuses"][string];

/** The open thread's transcript and its rail: the part of the page that follows every event. */
export const LiveTranscript = memo(function LiveTranscript({
	ref,
	threadId: id,
	box,
	ready,
	waits,
	find,
	divider,
	readKnown,
	agent,
	status,
	statusRead,
	opening,
	notOpened,
	startedBy,
	settled,
	links,
	rewind,
	onOpenFile,
	onOpenSubagent,
	queue,
	again,
}: {
	ref: Ref<TranscriptJumps>;
	threadId: string;
	/** The element that holds the rows, for find's highlights. */
	box: RefObject<HTMLDivElement | null>;
	/** The page has painted once, so the rail may load. */
	ready: boolean;
	/** Another part is this landing's first content; the rows wait for it. */
	waits: boolean;
	find: FindView;
	divider: TranscriptWindow["divider"];
	/** How far the person had read is in, so reading on may move it. */
	readKnown: boolean;
	agent: string;
	status: TranscriptProps["status"];
	/** The list's own status, which knows since when a run is quiet. */
	statusRead: ThreadStatus | undefined;
	/** What the start is doing now. */
	opening: string | null;
	/** The line naming what could not open. */
	notOpened: string | null;
	startedBy: ThreadLinks["startedBy"] | undefined;
	settled: ReturnType<typeof useSettled>["settled"];
	links: TranscriptProps["links"];
	rewind: (target: RewindTarget) => void;
	onOpenFile: (file: FileAt) => void;
	onOpenSubagent: (sessionId: string) => void;
	queue: QueuePage;
	/** Sends a message the agent may not have read once more; absent on a device that may only watch. */
	again?: (messageId: string) => void;
}) {
	const host = useHost();
	const { run, items, opened } = useLiveThread();
	const win = run.window;
	const inv = run.thread;
	const workspace = inv?.workspace;
	const { linked, saved } = opened;
	const rewindRows = useMemo(() => rewindRowsOf(run.events), [run.events]);
	const leftAt = useKeptPlace(saved, win);
	const [openSteps, setOpenSteps] = useState(() => threadView(host, id).steps);
	useEffect(
		() => keepThreadView(host, id, { steps: openSteps }),
		[host, id, openSteps],
	);
	const keepPlace = useCallback(
		(place: ReadingPlace | null) => keepThreadView(host, id, { place }),
		[host, id],
	);
	const toggleStep = useCallback(
		(n: number) =>
			setOpenSteps((o) => {
				const next = new Set(o);
				if (!next.delete(n)) next.add(n);
				return next;
			}),
		[],
	);
	const jumps = useTranscriptJumps(
		win,
		run.steps,
		leftAt ? undefined : (linked ?? win?.landing ?? undefined),
		setOpenSteps,
		!!linked,
	);
	const { goTo, range } = jumps;
	useImperativeHandle(ref, () => ({ first: () => range.first, goTo }), [
		range,
		goTo,
	]);
	const allowed = useRead("Always allowed", useAllowances());
	const sentAnswers = useAnsweredHere();
	const answeredAsks = useMemo(
		() =>
			withAlways(
				withAnswers(run.asks, sentAnswers),
				allowed.status === "ready" ? allowed.data : undefined,
			),
		[run.asks, sentAnswers, allowed],
	);
	const steps = useMemo(() => {
		const fileOf = (s: RunStep) => stepFile(s, workspace);
		return {
			all: run.steps,
			open: openSteps,
			onToggle: toggleStep,
			highlight: jumps.highlight,
			flagged: new Set<number>(),
			asks: answeredAsks,
			fileOf,
			onOpenFile: (s: RunStep) => {
				const f = fileOf(s);
				if (f) onOpenFile(f);
			},
		};
	}, [
		run.steps,
		answeredAsks,
		jumps.highlight,
		openSteps,
		toggleStep,
		workspace,
		onOpenFile,
	]);
	const itemsRef = useRef(items);
	itemsRef.current = items;
	useEffect(() => {
		setItemJumper(goTo, (line) => {
			const hit = itemsRef.current.find(
				(i) =>
					"text" in i && typeof i.text === "string" && i.text.includes(line),
			);
			return hit ? itemEventKey(hit.key) : null;
		});
		return () => setItemJumper(null);
	}, [goTo]);
	useReadAdvance(id, range.last, readKnown && win?.source === "server");
	// The painter loads the first time find opens, off the first paint; it then also clears
	// the hits when find closes (#1130).
	const findPainted = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: repaint when rows on screen or the window change.
	useEffect(() => {
		if (!find.open && !findPainted.current) return;
		findPainted.current = true;
		const root = box.current;
		void import("./find/find-highlight").then((m) =>
			m.paintHighlights(root, find),
		);
	}, [
		find.open,
		find.query,
		find.caseSensitive,
		find.hits,
		find.current,
		range,
		win?.version,
		openSteps,
	]);
	const transcriptWindow: TranscriptWindow | undefined = useMemo(
		() =>
			win
				? {
						hasBefore: win.hasBefore,
						trimmed: win.trimmed,
						hasAfter: win.hasAfter,
						edges: win.edges,
						onBefore: () => void win.loadBefore(),
						onAfter: () => void win.loadAfter(),
						folded: win.folded,
						onUnfold: win.unfold,
						target: jumps.target,
						onRange: jumps.setRange,
						messages: win.index?.entries.length ?? 0,
						earlier: earlierCount(win.index?.entries, win.store.lo),
						onToTail: () => void win.toTail(),
						onFollow: win.follow,
						connection: win.connection,
						unsaved: win.unsaved,
						lost: win.lost,
						fullFor: jumps.fullFor,
						divider,
						left: leftAt,
						onPlace: keepPlace,
					}
				: undefined,
		[
			win,
			jumps.target,
			jumps.setRange,
			jumps.fullFor,
			divider,
			leftAt,
			keepPlace,
		],
	);
	const line = useLiveQueue(id, run, items, queue);
	if (!inv) return null;

	// Fork from a response: New thread opens with that response quoted, sent as a child (sheet §2).
	const forkFrom = (key: string) => {
		const item = items.find((i) => i.key === key);
		if (item?.kind !== "prose") return;
		const chip = quoteOf(item.text, { threadId: id, kind: "transcript" });
		openNewThread({
			quotes: chip ? [chip] : [],
			references: [],
			forkOf: { id },
		});
	};
	// The live line is always last; only it takes the status's quiet time.
	const above = line.items;
	const last = above.at(-1);
	// A start the status already calls quiet reads Quiet, as the header does.
	const quietStart =
		last?.kind === "line" &&
		last.key === "starting" &&
		!opening &&
		statusRead?.status === "working" &&
		statusRead.quietSince
			? statusRead.quietSince
			: null;
	const kept: TranscriptItem[] = quietStart
		? [
				...above.slice(0, -1),
				{
					kind: "thinking",
					key: "thinking",
					since: quietStart,
					quiet: quietStart,
				},
			]
		: last?.kind === "thinking" && statusRead
			? [
					...above.slice(0, -1),
					{
						...last,
						quiet:
							statusRead.status === "working"
								? (statusRead.quietSince ?? null)
								: null,
					},
				]
			: above;
	const first = kept.findIndex((i) => i.kind === "operator");
	const named: TranscriptItem[] = [
		...kept.slice(0, first + 1),
		...(notOpened
			? [{ kind: "divider" as const, key: "not-opened", text: notOpened }]
			: []),
		...kept
			.slice(first + 1)
			.map((i) =>
				opening && i.kind === "line" && i.key === "starting"
					? { ...i, text: opening }
					: i,
			),
	];
	// Another thread's words open one an agent started or one holding copied work: never "You" (#1101 cat 10).
	const openedOn = run.events.find((e) => e.kind === "operator_message");
	const source =
		openedOn?.kind === "operator_message" && openedOn.origin?.kind === "thread"
			? openedOn.origin
			: undefined;
	const [briefBy, briefFrom] =
		startedBy?.via === "agent"
			? [startedBy.title ?? "Its starter", startedBy.id]
			: source
				? [source.name ?? "Its source thread", source.id]
				: [];
	// Once this settle ended something, the line on the box says so; the transcript keeps the earlier ones.
	const lastEnded = named.at(-1);
	const endedAt = run.events.findLast((e) => e.kind === "jobs_ended")?.ts;
	const shownItems =
		settled?.ends?.doneAt &&
		endedAt &&
		Date.parse(endedAt) >= Date.parse(settled.at) &&
		lastEnded?.key.startsWith("jobs-ended-")
			? named.slice(0, -1)
			: named;

	return (
		<>
			{win?.index && ready && (
				<TranscriptRail
					entries={win.index.entries}
					range={range}
					hits={find.open ? find.hits.map((h) => h[0]) : []}
					activeHit={find.open ? (find.current?.key ?? null) : null}
					onJump={(key) => void goTo(key)}
					working={run.isActive}
				/>
			)}
			{run.eventsLoading || waits ? (
				<div className="mx-auto w-full max-w-(--lane-w) pt-5 pr-4 pl-(--lane-pl)">
					<Loading rows={5} />
				</div>
			) : win && run.eventsError ? (
				// The open itself failed: say so with Retry, never an empty "Nothing yet".
				<Problem
					text="Couldn't open this thread"
					onRetry={() => void win.reopen()}
				/>
			) : shownItems.length || line.tail ? (
				<RewindRowsProvider
					value={{ threadId: id, ...rewindRows, open: rewind }}
				>
					<Transcript
						items={shownItems}
						cwd={workspace?.cwd}
						agent={[agent, inv.model].filter(Boolean).join(", ")}
						briefBy={briefBy}
						briefFrom={briefFrom}
						steps={steps}
						runId={id}
						foldTurns={{ live: run.isActive }}
						onOpenSubagent={onOpenSubagent}
						links={links}
						window={transcriptWindow}
						tail={line.tail}
						waited={line.waited}
						{...(line.waits ? { waits: line.waits } : {})}
						onFork={forkFrom}
						status={status}
						edit={{
							block: run.isActive
								? "running"
								: run.queued.length
									? "queued"
									: null,
							send: (seq, text) => rewind({ mode: "edit", seq, text }),
							sentAgain: run.sentAgain,
							...(again ? { again } : {}),
						}}
					/>
				</RewindRowsProvider>
			) : failedTurnOf(inv, run.isActive) ? null : (
				<p className="px-5 pt-6 text-body text-text-3">
					{run.isActive ? "Starting the agent" : "Nothing yet"}
				</p>
			)}
		</>
	);
});
