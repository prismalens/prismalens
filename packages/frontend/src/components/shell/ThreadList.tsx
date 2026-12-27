// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { useMutationState } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ArrowDownUp, X } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useAgentChoice } from "@/components/agent/agent-choice";
import { fact } from "@/components/kit/fact";
import { DefaultAgent, StartedByMark } from "@/components/kit/MarkBadges";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { RowProjectIcons, RowProjectMark } from "@/components/shell/RowLines";
import { ThreadListView } from "@/components/shell/ThreadListView";
import { Button } from "@/components/ui/button";
import { useCurrentThread } from "@/hooks/use-current-thread";
import { useLandOnRow } from "@/hooks/use-focus-keeper";
import {
	archivedNow,
	useListHold,
	userMovedThreads,
} from "@/hooks/use-list-hold";
import { useNow } from "@/hooks/use-now";
import { useRowKeys } from "@/hooks/use-row-keys";
import { byPromise, useSettleUndo } from "@/hooks/use-settle-undo";
import {
	type ThreadFeedInput,
	useFeedRow,
	useSettleThread,
	useThreadAskState,
	useThreadFeed,
} from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { setNeedsCount } from "@/lib/attention/needs-count";
import { lazyPart } from "@/lib/lazy";
import { setListProject, useListProject } from "@/lib/list-project";
import { useKeptRow, withKeptRow } from "@/lib/open-row";
import {
	type ListNode,
	nodesOf,
	type ThreadListModel,
	threadList,
} from "@/lib/thread-list";
import { announcements, sectionsOf } from "@/lib/thread-rows";

/** Every thread, whoever started it, as the feed pages it. */
export function useThreadUnits(input: ThreadFeedInput = {}, enabled = true) {
	const feed = useThreadFeed(input, enabled);
	const units = useMemo(
		() => feed.data?.pages.flatMap((p) => p.units) ?? [],
		[feed.data],
	);
	return { units, feed, isLoading: feed.isLoading };
}

/** How many threads need you: the rail's and the phone strip's count (#1101 category 8 item 1). */
export function useWaitingCount(enabled = true): number {
	return useThreadListModel({}, enabled).model.needsCount;
}

/** A failure already seen stops needing you at a day old, which no event says: the feed is read again then. */
function useNeedsUntil(
	until: string | undefined,
	refetch: ReturnType<typeof useThreadFeed>["refetch"],
) {
	useEffect(() => {
		if (!until) return;
		// Already past: the answer was late, so it is read again, once for each time sent.
		const left = Math.max(0, Date.parse(until) - Date.now());
		const timer = setTimeout(
			() => void refetch({ cancelRefetch: false }),
			left + 100,
		);
		return () => clearTimeout(timer);
	}, [until, refetch]);
}

/** The list's model from the feed: what the sidebar and the badge draw. */
export function useThreadListModel(
	input: ThreadFeedInput = {},
	enabled = true,
) {
	const { units, feed, isLoading } = useThreadUnits(input, enabled);
	const counts = feed.data?.pages[0]?.counts;
	const { asks, statusFor } = useThreadAskState(enabled);
	const model = useMemo(
		() =>
			threadList(
				units,
				counts?.needsThreads,
				counts?.settled,
				(t, info) =>
					statusFor(t.id, info, t.waitingAsk?.askId, t.lastActivityAt),
				counts?.needsAnswers,
			),
		[
			units,
			counts?.needsThreads,
			counts?.settled,
			counts?.needsAnswers,
			statusFor,
		],
	);
	useNeedsUntil(counts?.needsUntil, feed.refetch);
	return { model, units, feed, isLoading, asks, statusFor };
}

/** When each thread was asked to stop from this device, until that is refused. */
function useStops(): ReadonlyMap<string, number> {
	const requests = useMutationState({
		filters: {
			mutationKey: orpc.threadRuns.cancel.mutationKey(),
			predicate: (m) => m.state.status !== "error",
		},
		select: (m) => ({
			id: (m.state.variables as { id?: string } | undefined)?.id,
			at: m.state.submittedAt,
		}),
	});
	return useMemo(
		() =>
			new Map(
				requests.flatMap(({ id, at }) => (id ? [[id, at] as const] : [])),
			),
		[requests],
	);
}

const without = (m: ThreadListModel, gone: ReadonlySet<string>) => {
	if (gone.size === 0) return m;
	const keep = (n: ListNode) => !gone.has(n.id);
	return {
		...m,
		pinned: m.pinned.filter(keep),
		active: m.active.filter(keep),
		settled: m.settled.filter(keep),
		needs: m.needs.filter(keep),
	};
};

/**
 * The sidebar's list (#1101 category 1): pinned threads, then the rest with what needs you
 * on top, then Settled. `?by=<id>` keeps it to the threads one thread started, a project's
 * Threads to its own.
 */
export function ThreadList() {
	const { model, units, feed, isLoading, asks, statusFor } =
		useThreadListModel();
	const stops = useStops();
	const now = useNow(30_000) ?? 0;
	// The tab title reads the list's own count as soon as the list has it, not after the deferred attention code (#1101 bar 4.3).
	const listed = !!feed.data;
	useEffect(() => {
		if (listed) setNeedsCount(model.needsCount);
	}, [listed, model.needsCount]);
	const by = useLocation({
		select: (l) => (l.search as { by?: string }).by,
	});
	const project = useListProject();
	const settle = useSettleThread("useSettleUndo says it by toast");
	const {
		undo,
		settle: onSettle,
		restore,
	} = useSettleUndo(byPromise(settle.mutateAsync));
	const said = useAnnouncer(units, useCurrentThread());
	const listRef = useRef<HTMLDivElement>(null);
	useRowKeys(listRef, 'a[data-testid="thread-row"]');
	const land = useLandOnRow(listRef);
	// Nothing in the list moves while the reader is in it (#1247 D25).
	const kept = useKeptRow();
	const held = useListHold(
		listRef,
		useMemo(() => withKeptRow(model, kept), [model, kept]),
	);
	const archived = useSyncExternalStore(
		archivedNow.hear,
		archivedNow.read,
		archivedNow.read,
	);
	const navigate = useNavigate();
	const currentId = useCurrentThread();
	const openRow = useFeedRow(currentId);
	const [open] =
		openRow && !openRow.archivedAt && !archived.has(openRow.id)
			? nodesOf({ section: openRow.section, threads: [openRow] }, (t, info) =>
					statusFor(t.id, info, t.waitingAsk?.askId, t.lastActivityAt),
				)
			: [];

	if (isLoading) return <ListLoading />;
	if (feed.isError && units.length === 0)
		return (
			<div
				className="flex items-center justify-between gap-2 py-2 pr-2 pl-4 text-meta text-danger"
				data-testid="threads-failed"
			>
				Threads did not load
				<Button
					variant="ghost"
					size="sm"
					disabled={feed.isFetching}
					onClick={() => void feed.refetch()}
				>
					Retry
				</Button>
			</div>
		);
	const more = () => {
		// The rows the reader asked for show though the list is held.
		held.expectMore();
		if (feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
	};
	const counts = feed.data?.pages[0]?.counts;
	const undoNow = () => {
		if (!undo) return;
		// A row the list still holds is already where Undo puts it.
		if (held.model.settled.some((n) => n.id === undo.id))
			userMovedThreads([undo.id]);
		restore();
		land(undo.id);
	};
	const notice = undo ? (
		<div
			className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control bg-surface-2 px-2.5 text-meta text-text-2 touch:h-11"
			data-testid="settle-undo-line"
		>
			<span className="min-w-0 truncate">
				{undo.failed ? "Not undone:" : "Settled"} {undo.title}
			</span>
			<button
				type="button"
				disabled={undo.restoring || undo.wanted}
				onClick={undoNow}
				className="ml-auto shrink-0 rounded-control px-1.5 font-medium text-text-1 hover:bg-surface-3 disabled:text-text-3"
				data-testid="settle-undo"
			>
				Undo
			</button>
		</div>
	) : held.pending > 0 ? (
		<button
			type="button"
			onClick={() => {
				held.update();
				land(null);
			}}
			className="mx-auto flex h-7 items-center gap-1.5 rounded-full bg-surface-3 px-3 font-medium text-meta text-text-1 touch:h-11"
			data-testid="list-update"
		>
			<ArrowDownUp aria-hidden className="size-3" />
			Update the list
		</button>
	) : null;
	const everyThread = () => {
		setListProject(null);
		if (by)
			void navigate({
				to: ".",
				search: (prev: Record<string, unknown>) => {
					const { by: _, ...rest } = prev;
					return rest;
				},
			} as never);
	};
	return (
		<div
			ref={listRef}
			className="flex min-h-full flex-col px-2"
			data-testid="thread-list"
		>
			<div role="status" aria-live="polite" className="sr-only">
				{said}
			</div>
			{by && (
				<ListFilter
					testId="started-by-filter"
					mark={
						<StartedByMark
							by={{ title: starterTitle(model, by), via: "agent" }}
						/>
					}
					title={starterTitle(model, by) ?? "A thread"}
					onClear={everyThread}
				/>
			)}
			<RowProviders>
				{project && (
					<ListFilter
						testId="project-filter"
						mark={
							<RowProjectMark
								t={{ projectName: project.name, repositoryId: project.id }}
								named
							/>
						}
						title={project.name}
						onClear={everyThread}
					/>
				)}
				<ThreadListView
					model={without(held.model, archived)}
					{...(by || project
						? {
								filter: ({ thread: t }: ListNode) =>
									(!by || t.startedBy?.id === by) &&
									(!project || t.repositoryId === project.id),
							}
						: {})}
					asks={asks}
					stops={stops}
					now={now}
					currentId={currentId}
					open={open}
					onSettle={onSettle}
					leaving={(id) =>
						id === undo?.id ||
						held.moving.get(id) === "settled" ||
						// The open thread's row keeps its place while its page is open.
						id === kept?.id
					}
					total={
						(counts?.needs ?? 0) +
						(counts?.working ?? 0) +
						(counts?.active ?? 0)
					}
					pages={feed.data?.pages.length ?? 0}
					hasMore={feed.hasNextPage}
					moreFailed={feed.isFetchNextPageError}
					onMore={more}
					notice={notice}
				/>
			</RowProviders>
		</div>
	);
}

/** The list's place while its threads, or this device's sign-in, are read. */
export const ListLoading = () => (
	<div
		className="flex flex-col gap-4 px-8 pt-3"
		aria-busy
		data-testid="threads-loading"
	>
		{[60, 44, 52, 38, 56, 48].map((w) => (
			<div
				key={w}
				className="shimmer h-3 rounded-[4px]"
				style={{ width: `${w}%` }}
			/>
		))}
	</div>
);

const NO_ICONS: ReadonlyMap<string, string> = new Map();
/** The rows' project logos load after first content; until then each badge draws its placeholder. */
const ProjectIconsFeedPart = lazyPart(
	() => import("./ProjectIconsFeed").then((m) => m.ProjectIconsFeed),
	null,
	{ afterFirstContent: true },
);

/** What every list row reads: the default agent and the project logos, each asked for once. */
export function RowProviders({ children }: { children: ReactNode }) {
	// One query watch here, not one per row (#1101 cat 1.8).
	const defaultAgent = useAgentChoice().effective?.id;
	const agentNow = useMemo(() => ({ id: defaultAgent }), [defaultAgent]);
	const [icons, setIcons] = useState<ReadonlyMap<string, string>>(NO_ICONS);
	return (
		<DefaultAgent.Provider value={agentNow}>
			<ProjectIconsFeedPart onIcons={setIcons} />
			<RowProjectIcons.Provider value={icons}>
				{children}
			</RowProjectIcons.Provider>
		</DefaultAgent.Provider>
	);
}

/** The starter's title from any loaded row: its own, or what a row it started says. */
function starterTitle(model: ThreadListModel, id: string): string | null {
	const all = [...model.pinned, ...model.active, ...model.settled];
	return (
		all.find((n) => n.id === id)?.thread.title ??
		all.find((n) => n.thread.startedBy?.id === id)?.thread.startedBy?.title ??
		null
	);
}

/** What the list is kept to, one starter's threads or one project's, and a clear (#1101 cat 1). */
export function ListFilter({
	mark,
	title,
	onClear,
	testId,
}: {
	mark: ReactNode;
	title: string;
	onClear: () => void;
	testId: string;
}) {
	return (
		<div
			className="mb-2 flex min-h-8 shrink-0 items-center gap-1.5 rounded-control bg-surface-2 px-2.5 text-meta text-text-2 touch:min-h-11"
			data-testid={testId}
		>
			{mark}
			<span className="flex min-w-0 flex-1" {...fact("title")}>
				<Text overflow="truncate" testId={`${testId}-name`}>
					{title}
				</Text>
			</span>
			<Hint label="Show every thread">
				<button
					type="button"
					aria-label="Show every thread"
					onClick={onClear}
					className="flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1 touch:size-9"
					data-testid={`${testId}-clear`}
				>
					<X aria-hidden className="size-3.5" />
				</button>
			</Hint>
		</div>
	);
}

/** Reads background moves into Needs you or Settled; the first read says nothing. */
function useAnnouncer(units: ThreadUnit[], open: string | null): string {
	const before = useRef<Map<string, ThreadRow["section"]> | null>(null);
	const [said, setSaid] = useState("");
	useEffect(() => {
		const next = sectionsOf(units);
		if (before.current) {
			const lines = announcements(before.current, units, open);
			if (lines.length) setSaid(lines.join(". "));
		}
		before.current = next;
	}, [units, open]);
	return said;
}
