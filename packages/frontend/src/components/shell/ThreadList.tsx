// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ThreadRow as FeedRow,
	type IncidentWithRelations,
	isAlertFiring,
	isWorkflowLive,
	type ThreadUnit,
} from "@prismalens/contracts";
import { useMutationState, useQuery } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import {
	ArrowDownUp,
	Bell,
	CalendarClock,
	Check,
	Clock3,
	Pencil,
	Square,
	User,
	Webhook,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useAgentChoice } from "@/components/agent/agent-choice";
import { useActiveIncidents } from "@/components/inbox/use-inbox-data";
import { runElapsed } from "@/components/incidents/run-facts";
import { fact } from "@/components/kit/fact";
import { DefaultAgent, StartedByMark } from "@/components/kit/MarkBadges";
import { MARKS } from "@/components/kit/marks";
import { relTime } from "@/components/kit/rel-time";
import { startedByUser } from "@/components/run/trigger-types";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { RowProjectIcons } from "@/components/shell/RowLines";
import {
	FilterTrigger,
	type ListFilterParams,
} from "@/components/shell/ThreadFilterTrigger";
import { ThreadTreeView } from "@/components/shell/ThreadTree";
import { gitWord } from "@/components/thread/git/git-state";
import { Input } from "@/components/ui/input";
import { useListHold } from "@/hooks/use-list-hold";
import { useNow } from "@/hooks/use-now";
import { useRowKeys } from "@/hooks/use-row-keys";
import { useSettleUndo } from "@/hooks/use-settle-undo";
import { useCancelInvestigation } from "@/lib/api/hooks";
import { useAnsweredHere } from "@/lib/api/hooks/use-investigations-orpc";
import {
	type ThreadFeedInput,
	useRenameThread,
	useSettleThread,
	useThreadAsks,
	useThreadFeed,
} from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { setNeedsCount } from "@/lib/attention/needs-count";
import { formatElapsed } from "@/lib/format-time";
import { lazyPart } from "@/lib/lazy";
import { rowWhen } from "@/lib/thread-groups";
import {
	type ListNode,
	STARTED_BY_FILTERS,
	type ThreadListModel,
	threadList,
} from "@/lib/thread-list";
import {
	announcements,
	rowState,
	sectionsOf,
	type ThreadLink,
	threadLink,
} from "@/lib/thread-rows";
import { afterAnswers } from "@/lib/thread-status";
import { readableTitle } from "@/lib/title";
import {
	isPlainChat,
	TRIGGER_WORD,
	type TriggerKind,
	triggerOf,
} from "@/lib/trigger";
import { cn } from "@/lib/utils";

type State = "asks" | "failed" | "limited" | "working" | "ready" | "new" | null;

/** Surface F's row fields (#1024); read only when its contract has landed. */
interface LifecycleFields {
	paused?: boolean | { reason?: string | null } | null;
	limit?: { resetsAt?: string | null } | null;
}
const lifecycle = (t: FeedRow) => t as FeedRow & LifecycleFields;

/** A thread's automatic updates are paused; it waits for you like an ask. */
export const isPaused = (t: FeedRow) => !!lifecycle(t).paused;
const pausedReason = (t: FeedRow) => {
	const p = lifecycle(t).paused;
	return typeof p === "object" && p?.reason ? p.reason : null;
};
const isLimited = (t: FeedRow) => !!lifecycle(t).limit;

type RowLink =
	| ThreadLink
	| { to: "/incidents/$id"; params: { id: string } }
	| { to: "/incidents/$id/conversation"; params: { id: string } };

/** One row: a thread, or an incident's block of threads, the same shape either way. */
export interface ThreadRow {
	key: string;
	title: string;
	origin: TriggerKind;
	state: State;
	hint: string;
	/** The alert's own state, apart from the agent's: firing until it clears (#1020). */
	firing?: boolean;
	at: number;
	link: RowLink;
	/** The thread Rename, Stop and Settle act on; an incident's first covers its block. */
	thread: FeedRow;
	/** Settled by hand or by quiet days: off Recents, still on the Threads page. */
	settled: boolean;
	incidentId?: string;
	incidentClosed?: boolean;
	service?: string | null;
	/** The live run, for the working time. */
	live?: { status: string; startedAt: string | null; createdAt: string };
}

/** One mark per trigger kind; the row, the trigger card and Home share it. */
export const TRIGGER_ICON = {
	you: User,
	alert: Bell,
	webhook: Webhook,
	schedule: CalendarClock,
} as const;

const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0);

/**
 * The one mark a unit shows (#1024): a waiting ask or paused updates, then a
 * failure, a usage limit, a run, a finding, news. A failing PR adds no mark.
 */
export function unitState(threads: FeedRow[]): State {
	const states = threads.map(rowState);
	if (states.includes("ask") || threads.some(isPaused)) return "asks";
	if (states.includes("failed")) return "failed";
	if (threads.some(isLimited)) return "limited";
	if (states.includes("live")) return "working";
	if (states.includes("new"))
		return threads.some((t) => t.rootCause?.trim()) ? "ready" : "new";
	return null;
}

/**
 * A feed unit as one row (#1020). `incident` is the open incident behind it,
 * when loaded: it tells an alert from a webhook and whether the alert still fires.
 */
export function unitRow(
	unit: ThreadUnit,
	incident?: IncidentWithRelations,
): ThreadRow {
	const first = unit.threads[0] as FeedRow;
	const live = unit.threads.find((t) => isWorkflowLive(t.status));
	const chip = unit.incident;
	const origin: TriggerKind = first.scheduleId
		? "schedule"
		: incident
			? triggerOf(incident).kind
			: chip && !startedByUser(first.triggerType)
				? "alert"
				: "you";
	const service = first.serviceName ?? first.projectName;
	const chat = !!incident && isPlainChat(incident);
	const title = chip
		? origin === "you"
			? chip.title
			: readableTitle(chip.title)
		: first.title?.trim() || (first.kind === "chat" ? "Thread" : "Run");
	return {
		key: chip ? `i-${chip.id}` : `t-${first.id}`,
		title,
		origin,
		state: unitState(unit.threads),
		hint: [
			first.hasDraft ? "Draft" : null,
			chip && !chat ? `INC-${chip.number}` : null,
			service,
			TRIGGER_WORD[origin],
			...unit.threads.flatMap(stateHint),
		]
			.filter(Boolean)
			.join(", "),
		at: Math.max(...unit.threads.map((t) => time(t.lastActivityAt))),
		firing:
			origin === "alert" &&
			!!incident &&
			incident.status !== "closed" &&
			(incident.alerts ?? []).some((a) => isAlertFiring(a.status)),
		link: chip
			? chat
				? { to: "/incidents/$id/conversation", params: { id: chip.id } }
				: { to: "/incidents/$id", params: { id: chip.id } }
			: threadLink(first),
		thread: first,
		settled: unit.section === "settled",
		incidentId: chip?.id,
		incidentClosed: chip?.status === "closed",
		service,
		...(live
			? {
					live: {
						status: live.status,
						startedAt: live.startedAt ?? null,
						createdAt: live.createdAt,
					},
				}
			: {}),
	};
}

/** What a thread's own state adds to the hint: paused updates, a limit's reset, a failing PR. */
export function stateHint(t: FeedRow): string[] {
	const out: string[] = [];
	if (isPaused(t)) {
		const why = pausedReason(t);
		out.push(
			why ? `Automatic updates paused: ${why}` : "Automatic updates paused",
		);
	}
	const limit = lifecycle(t).limit;
	if (limit)
		out.push(
			limit.resetsAt
				? `Limited · resumes ${relTime(limit.resetsAt, Date.now())}`
				: "Limited",
		);
	if (t.pr?.tone === "failing") out.push("PR failing");
	if (t.git) out.push(gitWord(t.git));
	return out;
}

/** What started a thread, in a word; a thread you started needs none (#1020). */
export const ORIGIN_WORD: Record<TriggerKind, string | null> = {
	you: null,
	alert: "Alert",
	webhook: "Webhook",
	schedule: "Scheduled",
};
/** What a thread's agent work is doing, in words, never a lone glyph (#1020). */
export const STATE_WORD: Record<NonNullable<State>, string> = {
	asks: "Approval needed",
	failed: "Failed",
	limited: "Limited",
	working: "Working",
	ready: "Likely cause",
	new: "New",
};
const STATE_TONE: Record<NonNullable<State>, string> = {
	asks: "text-warn",
	failed: "text-danger",
	limited: "text-warn",
	working: "text-text-2",
	ready: "text-accent",
	new: "text-accent",
};
/** Recents rows before View all. */
const RECENT = 12;
/** Waiting threads shown before View all. */
const WAITING = 3;

/** Every thread, whoever started it, as rows: the feed joined to open incidents. */
export function useThreadRows(input: ThreadFeedInput = {}, enabled = true) {
	const feed = useThreadFeed(input, enabled);
	const { incidents } = useActiveIncidents(enabled);
	const units = useMemo(
		() => feed.data?.pages.flatMap((p) => p.units) ?? [],
		[feed.data],
	);
	const rows = useMemo(() => {
		const byId = new Map(incidents.map((i) => [i.id, i]));
		return units.map((u) =>
			unitRow(u, u.incident ? byId.get(u.incident.id) : undefined),
		);
	}, [units, incidents]);
	return { rows, units, feed, isLoading: feed.isLoading };
}

/** How many threads need you: the rail's and the phone strip's count (#1101 category 8 item 1). */
export function useWaitingCount(enabled = true): number {
	return useThreadListModel({}, enabled).model.needsCount;
}

/** Open asks by thread, oldest first: the rows answer them in place (#1101 category 8). */
export function useAsksByThread(enabled = true): Map<string, RowAskEntry[]> {
	const { data } = useThreadAsks(enabled);
	return useMemo(() => {
		const map = new Map<string, RowAskEntry[]>();
		for (const a of data?.asks ?? []) {
			const list = map.get(a.ask.threadId) ?? [];
			list.push(a);
			map.set(a.ask.threadId, list);
		}
		return map;
	}, [data]);
}

/** The list's model from the feed: what the sidebar and the Threads page draw. */
export function useThreadListModel(
	input: ThreadFeedInput = {},
	enabled = true,
) {
	const { units, feed, isLoading } = useThreadRows(input, enabled);
	const counts = feed.data?.pages[0]?.counts;
	const answered = useAnsweredHere();
	const asks = useAsksByThread(enabled);
	const model = useMemo(
		() =>
			threadList(units, counts?.needsThreads, counts?.settled, (t, info) =>
				afterAnswers(
					t.id,
					info,
					answered,
					(asks.get(t.id) ?? []).map((e) => e.ask.askId),
				),
			),
		[units, counts?.needsThreads, counts?.settled, answered, asks],
	);
	return { model, units, feed, isLoading };
}

/**
 * The sidebar's list (#1101 category 1): Needs you with its full count, pinned,
 * every thread flat, and Settled folded at the foot. `?by=<id>` keeps it to the
 * threads one thread started.
 */
export function ThreadList() {
	const { model, units, feed, isLoading } = useThreadListModel();
	const asks = useAsksByThread();
	const stopRequests = useMutationState({
		filters: {
			mutationKey: orpc.investigations.cancel.mutationKey(),
			predicate: (m) => m.state.status !== "error",
		},
		select: (m) => ({
			id: (m.state.variables as { id?: string } | undefined)?.id,
			at: m.state.submittedAt,
		}),
	});
	const stops = useMemo(
		() =>
			new Map(
				stopRequests.flatMap(({ id, at }) => (id ? [[id, at] as const] : [])),
			),
		[stopRequests],
	);
	const now = useNow(30_000) ?? 0;
	// The tab title reads the list's own count as soon as the list has it, not after the deferred attention code (#1101 bar 4.3).
	const listed = !!feed.data;
	useEffect(() => {
		if (listed) setNeedsCount(model.needsCount);
	}, [listed, model.needsCount]);
	// Selected fields only: a thread page's own search (a diff file pick) must not redraw the list.
	const pathname = useLocation({ select: (l) => l.pathname });
	const investigation = useLocation({
		select: (l) => (l.search as { investigation?: string }).investigation,
	});
	const by = useLocation({
		select: (l) => (l.search as { by?: string }).by,
	});
	const settle = useSettleThread();
	const { undo, settle: onSettle, restore } = useSettleUndo(settle.mutate);
	// The rows' agent marks read the default once here, not one query watch per row (#1101 cat 1.8).
	const defaultAgent = useAgentChoice().effective?.id;
	const agentNow = useMemo(() => ({ id: defaultAgent }), [defaultAgent]);
	const [projectIcons, setProjectIcons] =
		useState<ReadonlyMap<string, string>>(NO_ICONS);
	const said = useAnnouncer(units);
	const listRef = useRef<HTMLDivElement>(null);
	useRowKeys(listRef, 'a[data-testid="thread-row"]');
	// Nothing in the list moves while the reader is in it (#1247 D25).
	const held = useListHold(listRef, model);
	const [storedHide, storeHide] = useStoredFlag(HIDE_AGENTS_KEY);
	// The URL holds the filter so a reload or a shared link keeps it; the device's last pick fills in (#1101 cat 1.7).
	const started = useLocation({
		select: (l) => (l.search as { started?: string }).started,
	});
	const hideAgents =
		started === "people" ? true : started === "all" ? false : storedHide;
	const navigate = useNavigate();
	const router = useRouter();
	const writeSearch = (set: Record<string, string | undefined>) => {
		const url = new URL(window.location.href);
		for (const [k, v] of Object.entries(set))
			if (v) url.searchParams.set(k, v);
			else url.searchParams.delete(k);
		router.history.replace(url.pathname + url.search + url.hash);
	};
	const setHideAgents = (on: boolean) => {
		storeHide(on);
		writeSearch({ started: on ? "people" : "all" });
	};
	const filterParams = useLocation({
		select: (l) => {
			const q = l.search as ListFilterParams;
			return `${q.state ?? ""}|${q.pr ?? ""}`;
		},
	});
	const [stateParam, prParam] = filterParams.split("|");
	// Show all lifts the filter off Needs you until the filter changes (#1247 D25).
	const filterKey = `${filterParams}|${by ?? ""}`;
	const [needsAllFor, setNeedsAllFor] = useState<string | null>(null);
	// The filter's code loads only when the URL holds one: the shell stays lean (#1130).
	const [filterLib, setFilterLib] = useState<
		typeof import("@/lib/thread-filter") | null
	>(null);
	const filtering = !!(stateParam || prParam);
	useEffect(() => {
		if (filtering && !filterLib)
			void import("@/lib/thread-filter").then((m) => setFilterLib(m));
	}, [filtering, filterLib]);
	const typed =
		filtering && filterLib
			? filterLib.listFilter({ state: stateParam, pr: prParam })
			: null;
	const currentId =
		investigation ??
		/^\/threads\/([0-9a-f-]{36})/.exec(pathname)?.[1] ??
		/\/runs\/([0-9a-f-]{36})/.exec(pathname)?.[1] ??
		null;

	if (isLoading)
		return (
			<div className="flex flex-col gap-1 px-4 pt-2.5" aria-busy>
				<div className="shimmer mb-1 h-3 w-1/2 rounded-[4px]" />
				<div className="shimmer h-5 rounded-[4px]" />
				<div className="shimmer h-5 rounded-[4px]" />
			</div>
		);
	if (feed.isError && units.length === 0)
		return (
			<p
				className="px-4 py-2 text-meta text-danger"
				data-testid="threads-failed"
			>
				Threads did not load
			</p>
		);
	const hidden = undo?.id;
	const more = () => {
		// The rows the reader asked for show though the list is held.
		held.expectMore();
		if (feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
	};
	// Pinned threads list apart from Threads; hidden agent rows have no server count.
	const activeTotal = hideAgents
		? undefined
		: (feed.data?.pages[0]?.counts?.active ?? 0) - model.pinned.length;
	// Agent-started rows that need nothing can be hidden; Needs you always shows them.
	const keep = (n: ListNode) =>
		n.id !== hidden && (!hideAgents || STARTED_BY_FILTERS.people.keep(n));
	const base = held.model;
	const shown: ThreadListModel =
		hidden || hideAgents
			? {
					...base,
					active: base.active.filter(keep),
					settled: base.settled.filter(keep),
					needs: base.needs.filter((n) => n.id !== hidden),
				}
			: base;
	return (
		<div
			ref={listRef}
			className="flex flex-col gap-3 px-2"
			data-testid="thread-list"
		>
			<div role="status" aria-live="polite" className="sr-only">
				{said}
			</div>
			{undo && (
				<div
					// Sticky: a settle from a scrolled list keeps its Undo in sight (#1101 category 20).
					className="sticky top-0 z-10 flex h-7 items-center gap-2 rounded-control bg-surface-2 px-2.5 text-meta text-text-2"
					data-testid="settle-undo-line"
				>
					<span className="min-w-0 truncate">Settled {undo.title}</span>
					<button
						type="button"
						// Until Settle answers there is nothing exact to restore (#1020).
						disabled={!undo.previous || undo.restoring}
						onClick={restore}
						className="ml-auto shrink-0 rounded-control px-1.5 font-medium text-text-1 hover:bg-surface-3 disabled:text-text-3"
						data-testid="settle-undo"
					>
						Undo
					</button>
				</div>
			)}
			{by && (
				<StartedByFilter
					title={starterTitle(model, by)}
					onClear={() =>
						void navigate({
							to: ".",
							search: (prev: Record<string, unknown>) => {
								const { by: _, ...rest } = prev;
								return rest;
							},
						} as never)
					}
				/>
			)}
			<DefaultAgent.Provider value={agentNow}>
				<ProjectIconsFeedPart onIcons={setProjectIcons} />
				<RowProjectIcons.Provider value={projectIcons}>
					<ThreadTreeView
						model={shown}
						{...(by || typed
							? {
									filter: (n: ListNode) =>
										(!by || n.thread.startedBy?.id === by) &&
										(!typed || !filterLib || filterLib.nodeMatches(typed, n)),
								}
							: {})}
						threadsAction={
							<>
								<FilterMenu
									value={{
										state: stateParam || undefined,
										pr: prParam || undefined,
									}}
									onChange={(v) => writeSearch({ state: v.state, pr: v.pr })}
								/>
								<HideAgentsToggle
									on={hideAgents}
									hidden={hideAgents ? agentRows(model) : 0}
									onToggle={() => setHideAgents(!hideAgents)}
								/>
							</>
						}
						asks={asks}
						stops={stops}
						now={now}
						currentId={currentId}
						onSettle={onSettle}
						onMoreSettled={more}
						onMoreActive={more}
						onMoreNeeds={more}
						activeTotal={activeTotal}
						pages={feed.data?.pages.length}
						hasMoreActive={feed.hasNextPage}
						moving={held.moving}
						needsAll={needsAllFor === filterKey}
						onShowAllNeeds={() => setNeedsAllFor(filterKey)}
					/>
				</RowProjectIcons.Provider>
			</DefaultAgent.Provider>
			{held.pending > 0 && (
				// Takes no room at the list's foot; the moves it holds apply on a click (#1247 D25).
				<div className="pointer-events-none sticky bottom-2 z-10 h-0">
					<button
						type="button"
						onClick={held.update}
						aria-label={`${held.pending} ${held.pending === 1 ? "row" : "rows"} moved. Update the list`}
						className="pointer-events-auto absolute bottom-0 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent-solid px-3 text-meta font-medium text-accent-fg"
						data-testid="list-update"
					>
						<ArrowDownUp aria-hidden className="size-3" />
						Update
						<span className="tabular-nums">{held.pending}</span>
					</button>
				</div>
			)}
		</div>
	);
}

const HIDE_AGENTS_KEY = "pl.threads.hideAgentStarted";

/** A click before the popover's code arrives opens it once it does. */
let filterOpenOnLoad = false;
const takeFilterOpen = () => {
	const open = filterOpenOnLoad;
	filterOpenOnLoad = false;
	return open;
};
const NO_ICONS: ReadonlyMap<string, string> = new Map();
/** The rows' project logos load after first content; until then each badge draws its placeholder. */
const ProjectIconsFeedPart = lazyPart(
	() => import("./ProjectIconsFeed").then((m) => m.ProjectIconsFeed),
	null,
	{ afterFirstContent: true },
);
// The field loads when a rename starts.
const RenameField = lazyPart(
	() => import("./RenameField").then((m) => m.RenameField),
	null,
	{ now: true },
);

/** The sidebar's Filter: a stand-in trigger until the popover's code lands. */
export const FilterMenu = lazyPart(
	() =>
		import("./ThreadFilters").then((m) => (props: FilterProps) => (
			<m.ThreadFilterButton {...props} takeOpen={takeFilterOpen} />
		)),
	(props: FilterProps) => (
		<FilterTrigger
			count={[props.value.state, props.value.pr].filter(Boolean).length}
			onClick={() => {
				filterOpenOnLoad = true;
				void FilterMenu.preload(true);
			}}
		/>
	),
	{ afterFirstContent: true },
);
type FilterProps = {
	value: ListFilterParams;
	onChange: (next: ListFilterParams) => void;
};

/** A per-device flag in localStorage; a browser that refuses storage keeps it for the visit. */
function useStoredFlag(key: string): [boolean, (on: boolean) => void] {
	const [on, setOn] = useState(false);
	useEffect(() => {
		try {
			setOn(localStorage.getItem(key) === "1");
		} catch {
			// No storage: the flag starts off.
		}
	}, [key]);
	const set = (next: boolean) => {
		setOn(next);
		try {
			localStorage.setItem(key, next ? "1" : "0");
		} catch {
			// No storage: the flag lasts this visit.
		}
	};
	return [on, set];
}

/** Rows an agent started that the toggle hides: those below Needs you. */
const agentRows = (m: ThreadListModel) =>
	[...m.active, ...m.settled].filter(STARTED_BY_FILTERS.agents.keep).length;

/**
 * Hides the threads agents started from Threads and Settled (#1101 cat 1): many of them
 * stay flat siblings (lens threads.flat) and are filtered, never folded under a starter.
 */
function HideAgentsToggle({
	on,
	hidden,
	onToggle,
}: {
	on: boolean;
	hidden: number;
	onToggle: () => void;
}) {
	const Icon = MARKS.startedBy.icons.agent;
	const label = on
		? `Show threads agents started (${hidden} hidden)`
		: "Hide threads agents started";
	return (
		<Hint label={label}>
			<button
				type="button"
				aria-pressed={on}
				aria-label={label}
				onClick={onToggle}
				className={cn(
					"flex h-6 items-center gap-1 rounded-control px-1.5 text-text-3 hover:bg-surface-3 hover:text-text-1 max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center",
					on && "bg-surface-3 text-text-1",
				)}
				data-testid="hide-agent-started"
			>
				<Icon aria-hidden className="size-3" />
				{on && <span className="tabular-nums">{hidden}</span>}
			</button>
		</Hint>
	);
}

/** The starter's title from any loaded row: its own, or what a row it started says. */
function starterTitle(model: ThreadListModel, id: string): string | null {
	const all = [
		...model.needs,
		...model.pinned,
		...model.active,
		...model.settled,
	];
	return (
		all.find((n) => n.id === id)?.thread.title ??
		all.find((n) => n.thread.startedBy?.id === id)?.thread.startedBy?.title ??
		null
	);
}

/** The list kept to one starter's threads: its mark and title, and a clear (#1101 cat 1). */
function StartedByFilter({
	title,
	onClear,
}: {
	title: string | null;
	onClear: () => void;
}) {
	return (
		<div
			className="flex h-7 items-center gap-1.5 rounded-control bg-surface-2 px-2.5 text-meta text-text-2"
			data-testid="started-by-filter"
		>
			<StartedByMark by={{ title, via: "agent" }} />
			<span className="min-w-0 flex-1 truncate" {...fact("title")}>
				{title ?? "A thread"}
			</span>
			<Hint label="Show every thread">
				<button
					type="button"
					aria-label="Show every thread"
					onClick={onClear}
					className="flex size-5 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1"
					data-testid="started-by-filter-clear"
				>
					<X aria-hidden className="size-3" />
				</button>
			</Hint>
		</div>
	);
}

export function isOn(r: ThreadRow, pathname: string, investigation?: string) {
	if (r.incidentId) return pathname.startsWith(`/incidents/${r.incidentId}`);
	const id = r.thread.id;
	return (
		pathname === `/threads/${id}` ||
		pathname.endsWith(`/runs/${id}`) ||
		investigation === id
	);
}

/** One thread: its title, then what started it and what it is doing, in words. */
export function ThreadRowView({
	row,
	now,
	on,
	detailed = false,
	onSettle,
}: {
	row: ThreadRow;
	now: number;
	on: boolean;
	/** Two lines with origin and state in words, for the Threads page; the sidebar keeps one line. */
	detailed?: boolean;
	/** Rename, Stop and Settle on hover: the sidebar's rows only. */
	onSettle?: (t: FeedRow) => void;
}) {
	const [renaming, setRenaming] = useState(false);
	const cancel = useCancelInvestigation();
	if (renaming)
		return (
			<RenameField
				id={row.thread.id}
				title={row.title}
				onDone={() => setRenaming(false)}
			/>
		);
	const origin = ORIGIN_WORD[row.origin];
	const body = !detailed ? (
		<>
			<span dir="auto" className="min-w-0 flex-1 truncate">
				{row.title}
			</span>
			<RowMark row={row} now={now} hideOnHover={!!onSettle} />
		</>
	) : (
		<>
			<span className="flex min-w-0 items-baseline gap-3">
				<span
					dir="auto"
					className="min-w-0 flex-1 truncate text-body text-text-1"
				>
					{row.title}
				</span>
				<span
					className="shrink-0 text-meta text-text-3 tabular-nums"
					data-testid="row-when"
				>
					{now ? rowWhen(row.at, now) : null}
				</span>
			</span>
			<span className="flex min-w-0 items-center gap-1.5 text-meta text-text-3">
				<span data-testid="row-origin" className="shrink-0">
					{origin ?? "Chat"}
					{row.firing && <span className="text-danger"> firing</span>}
				</span>
				{row.state ? (
					<>
						<span aria-hidden>·</span>
						<span
							className={cn(
								"flex shrink-0 items-center gap-1",
								STATE_TONE[row.state],
							)}
							data-testid="tree-state"
							data-state={row.state}
						>
							{row.state === "working" && <Ring />}
							{STATE_WORD[row.state]}
							{row.state === "working" && row.live && now
								? ` ${formatElapsed(runElapsed(row.live, now))}`
								: null}
						</span>
					</>
				) : (
					row.incidentClosed && (
						<>
							<span aria-hidden>·</span>
							<span className="shrink-0">Resolved</span>
						</>
					)
				)}
				{row.service && (
					<>
						<span aria-hidden>·</span>
						<span className="min-w-0 truncate">{row.service}</span>
					</>
				)}
			</span>
		</>
	);
	const live = isWorkflowLive(row.thread.status);
	return (
		<div className="group/row relative" data-testid="thread-row-wrap">
			<Link
				{...row.link}
				aria-current={on ? "page" : undefined}
				className={cn(
					"flex min-w-0 rounded-control px-2.5 text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 focus-visible:bg-surface-3",
					detailed
						? "flex-col justify-center gap-0.5 py-1.5"
						: "h-8 items-center gap-2 text-body hover:bg-surface-2",
					on && "bg-surface-3 font-medium text-text-1 hover:bg-surface-3",
				)}
				data-testid="thread-row"
				data-id={row.thread.id}
				data-state={row.state ?? "quiet"}
				data-activity={row.at}
			>
				{body}
			</Link>
			{onSettle && (
				<div className="absolute top-1 right-1 hidden items-center gap-0.5 group-focus-within/row:flex group-hover/row:flex">
					<RowAction
						label="Rename"
						onClick={() => setRenaming(true)}
						testId="thread-rename"
					>
						<Pencil className="size-3" />
					</RowAction>
					{live ? (
						<RowAction
							label="Stop"
							onClick={() => cancel.mutate({ id: row.thread.id })}
							testId="thread-stop"
						>
							<Square className="size-3" />
						</RowAction>
					) : (
						<RowAction
							label="Settle: ends this thread's watches and schedules"
							onClick={() => onSettle(row.thread)}
							testId="thread-settle"
						>
							<Check className="size-3.5" />
						</RowAction>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * The sidebar row's one trailing mark, in a fixed 16 px slot (#1020): a
 * status dot, a small ring while working, else a muted origin glyph. The words
 * live in the hint and for screen readers.
 */
function RowMark({
	row,
	now,
	hideOnHover,
}: {
	row: ThreadRow;
	now: number;
	/** The row's actions take the slot on hover. */
	hideOnHover: boolean;
}) {
	const origin = ORIGIN_WORD[row.origin];
	const words = [
		origin && `${origin}${row.firing ? ", firing" : ""}`,
		row.state && STATE_WORD[row.state],
		row.state === "working" && row.live && now
			? formatElapsed(runElapsed(row.live, now))
			: null,
	]
		.filter(Boolean)
		.join(", ");
	if (!words) return null;
	let mark: ReactNode = null;
	if (row.state === "failed")
		mark = <span className="block size-1.5 rounded-full bg-danger" />;
	else if (row.state === "ready" || row.state === "new")
		mark = <span className="block size-1.5 rounded-full bg-accent" />;
	else if (row.state === "asks")
		mark = <span className="block size-1.5 rounded-full bg-warn" />;
	else if (row.state === "limited")
		mark = <Clock3 className="size-3 stroke-[1.75] text-warn" />;
	else if (row.state === "working") mark = <Ring />;
	else if (origin) {
		const Icon = TRIGGER_ICON[row.origin];
		mark = <Icon className="size-3 stroke-[1.75] text-text-3" />;
	}
	return (
		<Hint label={words} side="right">
			<span
				className={cn(
					"flex w-4 shrink-0 items-center justify-center",
					hideOnHover &&
						"group-focus-within/row:invisible group-hover/row:invisible",
				)}
				data-testid={row.state ? "tree-state" : "row-origin"}
				data-state={row.state ?? undefined}
			>
				<span aria-hidden className="flex items-center">
					{mark}
				</span>
				<span className="sr-only">, {words}</span>
			</span>
		</Hint>
	);
}

function RowAction({
	label,
	onClick,
	testId,
	children,
}: {
	label: string;
	onClick: () => void;
	testId: string;
	children: ReactNode;
}) {
	return (
		<Hint label={label} side="top">
			<button
				type="button"
				aria-label={label}
				onClick={onClick}
				className="flex size-6 items-center justify-center rounded-control bg-surface-3 text-text-2 hover:bg-surface-4 hover:text-text-1"
				data-testid={testId}
			>
				{children}
			</button>
		</Hint>
	);
}

/** How many alerts landed with no service to map them to: the sidebar's Alerts door. */
export function useUnmappedAlerts(enabled = true): number {
	const { data } = useQuery({
		...orpc.alerts.list.queryOptions({ input: { unassigned: true, limit: 1 } }),
		enabled,
	});
	return data?.pagination.total ?? 0;
}

/** Reads background moves into Needs you or Settled; the first read says nothing. */
function useAnnouncer(units: ThreadUnit[]): string {
	const before = useRef<Map<string, FeedRow["section"]> | null>(null);
	const [said, setSaid] = useState("");
	useEffect(() => {
		const next = sectionsOf(units);
		if (before.current) {
			const lines = announcements(before.current, units);
			if (lines.length) setSaid(lines.join(". "));
		}
		before.current = next;
	}, [units]);
	return said;
}
