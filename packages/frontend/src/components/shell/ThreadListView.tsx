// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { ChevronRight, Search } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Problem } from "@/components/shared/State";
import { ListRow } from "@/components/shell/ListRow";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { useOpenSearch } from "@/components/shell/SearchHost";
import { badgeVariants } from "@/components/ui/badge";
import { askLine } from "@/lib/ask-lines";
import { useAfterFirstContent } from "@/lib/lazy";
import { matchesSearch, searchWords, useListSearch } from "@/lib/list-search";
import { setSettledOpen, useSettledOpen } from "@/lib/settled-open";
import type { ListNode, ThreadListModel } from "@/lib/thread-list";
import { cn } from "@/lib/utils";

/** Rows a section shows before "Show N more", and how many more each press brings. */
const ROWS_SHOWN = 25;
/** Rows the first frame draws, about a screenful; the rest mount after the page's first content (#1130). */
const FIRST_FRAME_ROWS = 16;

type SectionKey = "pinned" | "threads" | "settled";
const NAMES: Readonly<Record<SectionKey, string>> = {
	pinned: "Pinned",
	threads: "Threads",
	settled: "Settled",
};

export interface ThreadListViewProps {
	model: ThreadListModel;
	/** Open asks by thread, oldest first. */
	asks: ReadonlyMap<string, RowAskEntry[]>;
	stops?: ReadonlyMap<string, number>;
	now: number;
	currentId: string | null;
	/** The open thread's row: past the rows shown or loaded, it comes after them. */
	open?: ListNode;
	onSettle?: (t: ThreadRow) => void;
	/** Rows just settled: they keep their place, marked, until the list may move. */
	leaving?: (id: string) => boolean;
	/** Unsettled threads, past what loaded too. */
	total?: number;
	hasMore?: boolean;
	/** The last page asked for did not load. */
	moreFailed?: boolean;
	onMore?: () => void;
	/** Feed pages loaded: a page that brings no row for a short section still asks for the next. */
	pages?: number;
	/** Rows not matching are left out. */
	filter?: (n: ListNode) => boolean;
	/** Settled stands open, whatever the person chose. */
	settledOpen?: boolean;
	/** What the list says about itself: in sight at its foot, above Settled. */
	notice?: ReactNode;
}

const rowOf = (id: string) =>
	[
		...document.querySelectorAll<HTMLElement>(`[data-row="${CSS.escape(id)}"]`),
	].find((r) => r.getClientRects().length > 0);

const focusRow = (row: HTMLElement) =>
	row
		.querySelector<HTMLElement>("[data-list-row]")
		?.focus({ preventScroll: true });

/**
 * The thread list (#1101 category 1): pinned rows, then the rest with what needs you on top,
 * then Settled, the one part that folds: closed, it stays in sight at the foot. Every thread is a row of its own, whoever started it. Visual order is DOM order.
 */
export function ThreadListView({
	model,
	asks,
	stops,
	now,
	currentId,
	open,
	onSettle,
	leaving,
	total,
	hasMore = false,
	moreFailed = false,
	onMore,
	pages,
	filter,
	settledOpen = false,
	notice,
}: ThreadListViewProps) {
	const openSearch = useOpenSearch();
	const words = searchWords(useListSearch());
	const seeking = words.length > 0;
	const opened = useSettledOpen();
	const [shown, setShown] = useState<Record<SectionKey, number>>({
		pinned: Number.POSITIVE_INFINITY,
		threads: ROWS_SHOWN,
		settled: ROWS_SHOWN,
	});
	const [answering, onAnswering] = useAnswering(asks);
	// Rows are memoised (`sameRow`); Settle reaches them through one stable callback.
	const settleNow = useRef(onSettle);
	settleNow.current = onSettle;
	const settle = useCallback((t: ThreadRow) => settleNow.current?.(t), []);
	function keep(n: ListNode) {
		return (!filter || filter(n)) && (!seeking || matchesSearch(n, words));
	}
	const rows: Record<SectionKey, ListNode[]> = {
		pinned: model.pinned.filter(keep),
		threads: model.active.filter(keep),
		settled: model.settled.filter(keep),
	};
	const narrowed = seeking || !!filter;
	const showsSettled = settledOpen || seeking || opened;
	const totals: Record<SectionKey, number> = {
		pinned: rows.pinned.length,
		threads: narrowed
			? rows.threads.length
			: Math.max(rows.threads.length, (total ?? 0) - rows.pinned.length),
		settled: narrowed ? rows.settled.length : model.settledCount,
	};

	// What needs you comes first in the feed, so the badge's list, on the same
	// pages, is whole a page or two in. A search or a
	// filter looks through every thread, and an open section fills to what it says it shows.
	const short = (["threads", "settled"] as const).some(
		(k) =>
			(k !== "settled" || showsSettled) &&
			rows[k].length < Math.min(shown[k], totals[k]),
	);
	const wantsMore =
		hasMore && (narrowed || short || model.needs.length < model.needsCount);
	const more = useRef(onMore);
	more.current = onMore;
	const askFor = wantsMore ? `${pages ?? 0}` : null;
	useEffect(() => {
		if (askFor !== null) more.current?.();
	}, [askFor]);

	// Rows a page or a press adds mount from a deferred pass React builds in slices, never
	// inside the task that brought the data (#1101 cat 1.8: no task over 100 ms while scrolling).
	const drawn = {
		pinned: rows.pinned.length,
		threads: useDeferredValue(Math.min(shown.threads, rows.threads.length)),
		settled: useDeferredValue(
			showsSettled ? Math.min(shown.settled, rows.settled.length) : 0,
		),
	};
	// Counted in DOM order as the sections below take it: the first rows draw now, the rest later.
	let budget = useAfterFirstContent()
		? Number.POSITIVE_INFINITY
		: FIRST_FRAME_ROWS;
	const loaded =
		!!open &&
		(["pinned", "threads", "settled"] as const).some((k) =>
			model[k === "threads" ? "active" : k].some((n) => n.id === open.id),
		);
	const openIn: SectionKey | null = !open
		? null
		: open.thread.section === "settled"
			? "settled"
			: open.thread.pinnedAt
				? "pinned"
				: "threads";
	const below = (k: SectionKey): ListNode[] => {
		if (narrowed) return [];
		const past = rows[k].slice(shown[k]).find((n) => n.id === currentId);
		return past ? [past] : open && !loaded && openIn === k ? [open] : [];
	};
	const hasThreads = totals.threads > 0 || below("threads").length > 0;
	const list = (k: SectionKey): ReactNode => {
		const after = below(k);
		// On no page yet, the open row may or may not be in the server's count: no number then.
		const unsure = after.length > 0 && !loaded && hasMore;
		const left = totals[k] - shown[k] - (loaded ? after.length : 0);
		return (
			<>
				{[...rows[k].slice(0, narrowed ? undefined : drawn[k]), ...after].map(
					(n) =>
						budget-- > 0 ? (
							<ListRow
								key={n.id}
								node={n}
								now={now}
								on={currentId === n.id}
								// The open thread answers in its own message box, once.
								entry={currentId === n.id ? undefined : asks.get(n.id)?.[0]}
								askId={asks.get(n.id)?.[0]?.ask.askId ?? null}
								asking={askLine(asks.get(n.id)?.[0]?.ask)}
								askCount={asks.get(n.id)?.length ?? 0}
								answering={answering === n.id}
								onAnswering={onAnswering}
								leaving={k !== "settled" && !!leaving?.(n.id)}
								stopRequestedAt={stops?.get(n.id)}
								onSettle={onSettle ? settle : undefined}
							/>
						) : null,
				)}
				{!narrowed && left > 0 && (
					<button
						type="button"
						onClick={() => {
							const to = shown[k] + ROWS_SHOWN;
							setShown((s) => ({ ...s, [k]: to }));
							if (rows[k].length < to) onMore?.();
						}}
						className="flex h-8 items-center rounded-control pl-7.5 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
						data-testid={`${k}-show-more`}
					>
						{unsure ? "Show more" : `Show ${left} more`}
					</button>
				)}
			</>
		);
	};
	const section = (k: "pinned" | "threads", children: ReactNode) => (
		<section
			aria-label={NAMES[k]}
			className="flex flex-col"
			data-testid={`thread-section-${k}`}
		>
			{children}
		</section>
	);
	const settledRef = useRef<HTMLElement>(null);
	const flipped = useRef(false);
	// Pressed at the foot, its rows open below what is in sight; they draw a pass after the press.
	const settledDrawn = drawn.settled > 0;
	useLayoutEffect(() => {
		if (opened && !settledDrawn) return;
		if (flipped.current && opened)
			settledRef.current?.scrollIntoView({ block: "start" });
		flipped.current = false;
	}, [opened, settledDrawn]);
	const settled = totals.settled > 0;
	const atFoot = settled && !showsSettled;
	const none = seeking && Object.values(rows).every((r) => r.length === 0);
	return (
		<div
			className="flex flex-1 flex-col text-body"
			data-testid="thread-sections"
		>
			{rows.pinned.length > 0 && section("pinned", list("pinned"))}
			{hasThreads && section("threads", list("threads"))}
			{!seeking && totals.pinned === 0 && !hasThreads && (
				<p
					className="px-8 py-1 text-meta text-text-3"
					data-testid="threads-empty"
				>
					{filter && hasMore
						? moreFailed
							? null
							: "Searching"
						: totals.settled > 0
							? "No open threads"
							: filter
								? "No threads match"
								: "No threads yet"}
				</p>
			)}
			{narrowed && moreFailed && (
				<Problem
					text="Not every thread was searched."
					onRetry={onMore}
					className="px-3"
				/>
			)}
			{notice && (
				<div
					className={cn(
						"sticky z-30 -mx-2 mt-auto flex h-12 shrink-0 items-center bg-sidebar px-2 after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline touch:h-14",
						// Closed, Settled holds the last line; open, its head holds the first.
						atFoot ? "bottom-6 touch:bottom-9" : "-bottom-2 top-8 touch:top-11",
						!settled && "-mb-2",
					)}
				>
					{notice}
				</div>
			)}
			{settled && (
				<section
					ref={settledRef}
					aria-label={NAMES.settled}
					className={cn(
						"flex flex-col",
						atFoot
							? // The line is above the head, which is a layer of its own.
								"sticky -bottom-2 z-20 -mb-2 bg-sidebar after:absolute after:inset-x-0 after:top-0 after:z-20 after:h-px after:bg-hairline"
							: "pt-2",
						atFoot && !notice && "mt-auto",
					)}
					data-testid="thread-section-settled"
				>
					<SettledHead
						open={showsSettled}
						count={totals.settled}
						// A search opens it by itself.
						fixed={seeking || settledOpen}
						onFlip={() => {
							flipped.current = true;
							setSettledOpen(!opened);
						}}
					/>
					{showsSettled && list("settled")}
				</section>
			)}
			{seeking && (
				<>
					{none && !moreFailed && (
						<p
							role="status"
							className="px-3 pt-4 pb-1 text-text-3"
							data-testid="list-search-none"
						>
							{hasMore ? "Searching" : "No thread matches"}
						</p>
					)}
					<button
						type="button"
						data-go=""
						onClick={() => openSearch(words.join(" "))}
						className="mt-3 flex min-h-8 items-center gap-2 rounded-control px-3 py-1 text-left text-text-2 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-11"
						data-testid="list-search-all"
					>
						<Search aria-hidden className="size-3.5 shrink-0 text-text-3" />
						Search all threads, messages and commands
					</button>
				</>
			)}
		</div>
	);
}

function SettledHead({
	open,
	count,
	fixed,
	onFlip,
}: {
	open: boolean;
	count: number;
	fixed: boolean;
	onFlip: () => void;
}) {
	return (
		<h2 className="sticky top-0 z-[15] flex h-8 bg-sidebar text-meta text-text-3 touch:h-11">
			<button
				type="button"
				aria-expanded={open}
				disabled={fixed}
				onClick={onFlip}
				className="flex min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 text-left font-medium outline-none enabled:hover:bg-row-hover enabled:hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
				data-testid="settled-toggle"
			>
				<ChevronRight
					aria-hidden
					className={cn("size-4 shrink-0", open && "rotate-90")}
				/>
				<span className="min-w-0 flex-1 truncate">{NAMES.settled}</span>
				<span
					className={cn(
						badgeVariants({ variant: "secondary" }),
						"shrink-0 tabular-nums",
					)}
					data-testid="thread-section-settled-count"
				>
					{count}
				</span>
			</button>
		</h2>
	);
}

/** The one row whose answer card is open; the card goes once its thread asks nothing more. */
function useAnswering(asks: ReadonlyMap<string, RowAskEntry[]>) {
	const [answering, setAnswering] = useState<string | null>(null);
	const gone = answering && !asks.get(answering)?.length ? answering : null;
	useEffect(() => {
		if (!gone) return;
		setAnswering(null);
		// The card leaves with its ask, so focus goes back to the row it stood beside.
		const row = rowOf(gone);
		if (row && document.activeElement === document.body) focusRow(row);
	}, [gone]);
	const onAnswering = useCallback(
		(id: string, on: boolean) => setAnswering(on ? id : null),
		[],
	);
	return [answering, onAnswering] as const;
}
