// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useDeferredValue,
	useEffect,
	useRef,
	useState,
} from "react";
import { fact } from "@/components/kit/fact";
import { Problem } from "@/components/shared/State";
import { ListBar } from "@/components/shell/ListBar";
import { ListRow } from "@/components/shell/ListRow";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { useOpenSearch } from "@/components/shell/SearchHost";
import { StatusMark } from "@/components/shell/ThreadStatus";
import { PHONE } from "@/hooks/use-media-query";
import { useAfterFirstContent } from "@/lib/lazy";
import { matchesSearch, searchWords, useListSearch } from "@/lib/list-search";
import type { ListNode, ThreadListModel } from "@/lib/thread-list";
import { threadLink } from "@/lib/thread-rows";
import { isAskStatus } from "@/lib/thread-status";
import { cn } from "@/lib/utils";

/** Rows a section shows before "Show N more", and how many more each press brings. */
const ROWS_SHOWN = 25;
/** Rows the first frame draws, about a screenful; the rest mount after the page's first content (#1130). */
const FIRST_FRAME_ROWS = 16;
/** The next ask opens after a moment, so a double press never answers it too. */
const NEXT_ASK_MS = 700;

type SectionKey = "pinned" | "threads" | "settled";
const HEADS: Readonly<Record<SectionKey, string>> = {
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
	onSettle?: (t: ThreadRow) => void;
	/** Rows just settled: they keep their place, marked, until the list may move. */
	leaving?: (id: string) => boolean;
	/** Unsettled threads, past what loaded too. */
	total?: number;
	hasMore?: boolean;
	/** The last page asked for did not load. */
	moreFailed?: boolean;
	onMore?: () => void;
	/** Next goes to a thread whose row a held list keeps out. */
	onBring?: (id: string) => void;
	/** Feed pages loaded: a page that brings no row for a short section still asks for the next. */
	pages?: number;
	/** Rows not matching are left out. */
	filter?: (n: ListNode) => boolean;
	/** Every section stands open, whatever was folded. */
	expandAll?: boolean;
}

const rowOf = (id: string) =>
	[
		...document.querySelectorAll<HTMLElement>(`[data-row="${CSS.escape(id)}"]`),
	].find((r) => r.getClientRects().length > 0);

/** Runs once the row is drawn, while still wanted: its section may only now be opening. */
function onceDrawn(
	id: string,
	then: (row: HTMLElement) => void,
	wanted: () => boolean = () => true,
	tries = 40,
) {
	if (!wanted()) return;
	const row = rowOf(id);
	if (row) then(row);
	else if (tries > 0)
		setTimeout(() => onceDrawn(id, then, wanted, tries - 1), 50);
}
/** The reader is typing somewhere, so nothing takes their focus. */
const typing = () =>
	!!document.activeElement?.closest("input,textarea,[contenteditable=true]");
const focusRow = (row: HTMLElement) =>
	row
		.querySelector<HTMLElement>("[data-list-row]")
		?.focus({ preventScroll: true });

/**
 * The thread list (#1101 category 1): the bar with what needs you, then Pinned, Threads and
 * Settled. Every thread is a row of its own, whoever started it. Visual order is DOM order.
 */
export function ThreadListView({
	model,
	asks,
	stops,
	now,
	currentId,
	onSettle,
	leaving,
	total,
	hasMore = false,
	moreFailed = false,
	onMore,
	onBring,
	pages,
	filter,
	expandAll = false,
}: ThreadListViewProps) {
	const navigate = useNavigate();
	const openSearch = useOpenSearch();
	const words = searchWords(useListSearch());
	const seeking = words.length > 0;
	const [shut, setShut] = useShut();
	const [shown, setShown] = useState<Record<SectionKey, number>>({
		pinned: Number.POSITIVE_INFINITY,
		threads: ROWS_SHOWN,
		settled: ROWS_SHOWN,
	});
	// The row Next went to is drawn however far down its section it sits.
	const [target, setTarget] = useState<string | null>(null);
	const run = useAskRun({ model, asks, currentId, reveal, open, listed: keep });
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
	const isOpen = (k: SectionKey) => expandAll || seeking || !shut.has(k);
	const limit = (k: SectionKey) =>
		Math.max(shown[k], rows[k].findIndex((n) => n.id === target) + 1);
	const totals: Record<SectionKey, number> = {
		pinned: rows.pinned.length,
		threads: narrowed
			? rows.threads.length
			: Math.max(rows.threads.length, (total ?? 0) - rows.pinned.length),
		settled: narrowed ? rows.settled.length : model.settledCount,
	};

	function reveal(n: ListNode) {
		const k = model.settled.some((s) => s.id === n.id)
			? "settled"
			: n.thread.pinnedAt
				? "pinned"
				: "threads";
		if (shut.has(k)) setShut(k, false);
		setTarget(n.id);
		if (![...model.pinned, ...model.active, ...model.settled].includes(n))
			onBring?.(n.id);
	}
	function open(n: ListNode) {
		reveal(n);
		void navigate(threadLink(n.thread));
		setTimeout(
			() =>
				onceDrawn(n.id, (row) => {
					row.scrollIntoView({ block: "center" });
					focusRow(row);
				}),
			80,
		);
	}

	// What needs you comes first in the feed, so the bar's count is whole a page or two in. A
	// search or a filter looks through every thread, and an open section fills to what it says it shows.
	const short = (["threads", "settled"] as const).some(
		(k) => isOpen(k) && rows[k].length < Math.min(shown[k], totals[k]),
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
		threads: useDeferredValue(Math.min(limit("threads"), rows.threads.length)),
		settled: useDeferredValue(
			isOpen("settled") ? Math.min(limit("settled"), rows.settled.length) : 0,
		),
	};
	// Counted in DOM order as the sections below take it: the first rows draw now, the rest later.
	let budget = useAfterFirstContent()
		? Number.POSITIVE_INFINITY
		: FIRST_FRAME_ROWS;
	const list = (k: SectionKey): ReactNode => (
		<>
			{rows[k].slice(0, narrowed ? undefined : drawn[k]).map((n) =>
				budget-- > 0 ? (
					<ListRow
						key={n.id}
						node={n}
						now={now}
						on={currentId === n.id}
						// The open thread answers in its own message box, once.
						entry={currentId === n.id ? undefined : asks.get(n.id)?.[0]}
						askId={asks.get(n.id)?.[0]?.ask.askId ?? null}
						askCount={asks.get(n.id)?.length ?? 0}
						answering={run.answering === n.id}
						onAnswering={run.setAnswering}
						onAnswered={run.answered}
						leaving={k !== "settled" && !!leaving?.(n.id)}
						stopRequestedAt={stops?.get(n.id)}
						onSettle={onSettle ? settle : undefined}
					/>
				) : null,
			)}
			{!narrowed && totals[k] > limit(k) && (
				<button
					type="button"
					onClick={() => {
						const to = limit(k) + ROWS_SHOWN;
						setShown((s) => ({ ...s, [k]: to }));
						if (rows[k].length < to) onMore?.();
					}}
					className="flex h-8 items-center rounded-control pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
					data-testid={`${k}-show-more`}
				>
					Show {totals[k] - limit(k)} more
				</button>
			)}
		</>
	);
	const section = (k: SectionKey, empty?: ReactNode) => (
		<section
			key={k}
			aria-label={HEADS[k]}
			className="flex flex-col"
			data-testid={`thread-section-${k}`}
		>
			<SectionHead
				k={k}
				open={isOpen(k)}
				// Open, its rows are there to see; folded, the number says how many are not.
				count={seeking ? rows[k].length : isOpen(k) ? null : totals[k]}
				needs={isOpen(k) ? [] : model.needs.filter((n) => rows[k].includes(n))}
				onFlip={() => setShut(k, isOpen(k))}
			/>
			{isOpen(k) && (rows[k].length ? list(k) : empty)}
		</section>
	);
	const none = seeking && Object.values(rows).every((r) => r.length === 0);
	return (
		<div className="flex flex-col pb-4 text-body" data-testid="thread-sections">
			<ListBar
				needs={model.needs}
				count={model.needsCount}
				answers={model.asksCount}
				at={run.at}
				now={now}
				leaves={(n) =>
					!asks.get(n.id)?.length || n.id === currentId || !keep(n)
				}
				onGo={run.step}
			/>
			{rows.pinned.length > 0 && section("pinned")}
			{(!seeking || rows.threads.length > 0) &&
				section(
					"threads",
					<p
						className="px-8 py-1 text-meta text-text-3"
						data-testid="threads-empty"
					>
						{moreFailed
							? null
							: !filter
								? "No threads yet"
								: hasMore
									? "Searching"
									: "No threads match"}
					</p>,
				)}
			{totals.settled > 0 && section("settled")}
			{narrowed && moreFailed && (
				<Problem
					text="Not every thread was searched."
					onRetry={onMore}
					className="px-3"
				/>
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

function SectionHead({
	k,
	open,
	count,
	needs,
	onFlip,
}: {
	k: SectionKey;
	open: boolean;
	count: number | null;
	/** What needs you inside a folded section: its head says so in the most pressing mark. */
	needs: readonly ListNode[];
	onFlip: () => void;
}) {
	const asks = needs.filter((n) => isAskStatus(n.info.status));
	const first = (asks[0] ?? needs[0])?.info.status;
	const held = asks.length || needs.length;
	return (
		<h2 className="sticky top-8 z-[15] mt-3.5 flex h-5 rounded-control bg-sidebar text-meta text-text-3 touch:top-11 touch:h-11">
			<button
				type="button"
				aria-expanded={open}
				onClick={onFlip}
				// Drawn 20 px high, pressed at 24: the room above it is the section's own gap.
				className="relative flex min-w-0 flex-1 items-center gap-1 rounded-control pr-2 pl-1.5 text-left after:absolute after:inset-x-0 after:-top-1 after:bottom-0 font-medium outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
				data-testid={k === "settled" ? "settled-toggle" : `${k}-toggle`}
			>
				<ChevronRight
					aria-hidden
					className={cn("size-3.5 shrink-0", open && "rotate-90")}
				/>
				<span className="min-w-0 flex-1 truncate">{HEADS[k]}</span>
				{first && (
					<span
						role="img"
						aria-label={`${held} ${asks.length ? "to answer" : "to look at"}`}
						className="flex items-center"
						{...fact("status")}
					>
						<StatusMark status={first} />
					</span>
				)}
				{count !== null && (
					<span
						className="ml-1 font-normal tabular-nums"
						data-testid={`thread-section-${k}-count`}
					>
						{first ? held : count}
					</span>
				)}
			</button>
		</h2>
	);
}

/**
 * Next goes through what needs you: an ask opens beside its row, anything else opens its
 * thread. While Next runs, each answer brings the next ask; one opened by hand is the only one,
 * and closing the card, opening another thread or typing elsewhere ends the run.
 */
function useAskRun({
	model,
	asks,
	currentId,
	reveal,
	open,
	listed,
}: {
	model: ThreadListModel;
	asks: ReadonlyMap<string, RowAskEntry[]>;
	currentId: string | null;
	reveal: (n: ListNode) => void;
	open: (n: ListNode) => void;
	/** Whether a search or filter leaves its row in the list; a card needs a row to stand beside. */
	listed: (n: ListNode) => boolean;
}) {
	const [at, setAt] = useState<string | null>(null);
	const [answering, setOpen] = useState<string | null>(null);
	const [sent, setSent] = useState<string | null>(null);
	const running = useRef(false);
	// Each step or end outdates the timers of the one before.
	const turn = useRef(0);
	const end = useCallback(() => {
		running.current = false;
		turn.current++;
		setSent(null);
	}, []);
	/** `auto`: brought by an answer, not a press, so a field entered since keeps the focus. */
	const step = (n: ListNode, auto = false) => {
		const mine = ++turn.current;
		setAt(n.id);
		if (!asks.get(n.id)?.length || n.id === currentId || !listed(n))
			return open(n);
		running.current = true;
		reveal(n);
		setTimeout(
			() =>
				onceDrawn(
					n.id,
					(row) => {
						// On a phone the answer covers the foot of the list, so its row goes above that.
						row.scrollIntoView({
							block: window.matchMedia(PHONE).matches ? "start" : "nearest",
						});
						focusRow(row);
						setOpen(n.id);
					},
					() => turn.current === mine && !(auto && typing()),
				),
			80,
		);
	};
	const gone = !!sent && !asks.get(sent)?.length;
	const next = useRef<() => void>(() => {});
	next.current = () => {
		const to = model.needs.find(
			// A row the list leaves out would open its thread, and nobody asked to go there.
			(n) =>
				n.id !== sent &&
				n.id !== currentId &&
				asks.get(n.id)?.length &&
				listed(n),
		);
		setSent(null);
		if (running.current && to && !typing()) step(to, true);
		else setOpen(null);
	};
	useEffect(() => {
		if (!gone) return;
		// The card leaves with its ask, so focus goes back to the row it stood beside.
		const row = rowOf(sent);
		if (row && document.activeElement === document.body) focusRow(row);
		const timer = setTimeout(() => next.current(), NEXT_ASK_MS);
		return () => clearTimeout(timer);
	}, [gone, sent]);
	const was = useRef(currentId);
	useEffect(() => {
		if (was.current === currentId) return;
		was.current = currentId;
		end();
	}, [currentId, end]);
	useEffect(() => end, [end]);
	const setAnswering = useCallback(
		(id: string, on: boolean) => {
			end();
			setOpen(on ? id : null);
		},
		[end],
	);
	const answered = useCallback((id: string) => setSent(id), []);
	return {
		at,
		answering,
		setAnswering,
		answered,
		step: (n: ListNode) => step(n),
	};
}

const SHUT_KEY = "pl.threads.shut";

/** The folded sections, remembered on this device; Settled starts folded. */
function useShut(): [
	ReadonlySet<string>,
	(k: SectionKey, shut: boolean) => void,
] {
	const [shut, set] = useState<ReadonlySet<string>>(() => new Set(["settled"]));
	useEffect(() => {
		try {
			const kept: unknown = JSON.parse(localStorage.getItem(SHUT_KEY) ?? "");
			if (Array.isArray(kept)) set(new Set(kept.map(String)));
		} catch {
			// Nothing kept, or no storage: Settled alone is folded.
		}
	}, []);
	return [
		shut,
		(k, to) => {
			const next = new Set(shut);
			if (to) next.add(k);
			else next.delete(k);
			set(next);
			try {
				localStorage.setItem(SHUT_KEY, JSON.stringify([...next]));
			} catch {
				// No storage: the fold lasts this visit.
			}
		},
	];
}
