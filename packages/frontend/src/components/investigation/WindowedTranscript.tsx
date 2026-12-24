// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The transcript of a long thread, windowed (#1101 cat 12): virtua renders only
 * the rows near the viewport, pages load at the edges, a prepend keeps the reader
 * where they were, and the list follows the tail only while the reader is at it.
 */
import type { FoldedTurn } from "@prismalens/contracts";
import { compareKeys } from "@prismalens/contracts";
import { ArrowDown, RotateCw, WifiOff } from "lucide-react";
import {
	forwardRef,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import { Ring } from "@/components/shared/Ring";
import { HOLD_PLACE } from "@/components/thread/session/TurnInput";
import type { TranscriptItem } from "@/lib/investigation-events";
import { plSummary } from "@/lib/pl-tools";
import { workedLabel } from "@/lib/spine";
import type { Connection } from "@/lib/thread-window/use-thread-window";
import type { EdgeState, WindowChange } from "@/lib/thread-window/window-store";
import { cn } from "@/lib/utils";
import { FoldLine } from "./FoldLine";

/** One rendered row; `at` is the event key it shows, for jumps, find and the rail. */
export interface TranscriptRowNode {
	key: string;
	at: string | null;
	node: ReactNode;
	/** Stays mounted off screen, so data it is loading survives windowing (a lead's parent bar). */
	keep?: boolean;
}

export interface TranscriptWindow {
	hasBefore: boolean;
	hasAfter: boolean;
	/** The live window dropped its head: earlier pages load on the reader's ask, not by themselves. */
	trimmed?: boolean;
	edges: { before: EdgeState; after: EdgeState };
	change: WindowChange;
	onBefore: () => void;
	onAfter: () => void;
	/** Finished turns sent without their work, by boundary key. */
	folded: ReadonlyMap<string, FoldedTurn>;
	onUnfold: (turnKey: string) => Promise<void>;
	/** Scroll here once its row renders; a new nonce repeats the jump. */
	target: { key: string; nonce: number; hold?: boolean } | null;
	/** The first and last event keys on screen, for the rail. */
	onRange?: (first: string | null, last: string | null) => void;
	/** Index entries before the loaded window, for the phone's "N earlier". */
	earlier?: number;
	/** Messages in the whole thread, for the "N new" count. */
	messages: number;
	onToTail: () => void;
	/** The reader reached or left the live tail. */
	onFollow?: (on: boolean) => void;
	connection: Connection;
	/** Live events the record never stored, and events a run could not store. */
	unsaved: number;
	lost: number;
	/** A row's "Show full output", when its events were cut for the page. */
	fullFor?: (item: TranscriptItem) => (() => Promise<void>) | null;
	/** "N new since 14:02" above the first unseen event (#1101 category 3). */
	divider?: { key: string; label: string };
}

/** The event key an item was derived from; null for rows no event made (queued, thinking, end). */
/** How long after the reader's own input a scroll counts as theirs. */
const READER_MS = 1000;

export function itemEventKey(itemKey: string): string | null {
	if (/^(queued|pending)-/.test(itemKey)) return null;
	const k = itemKey.replace(
		/^(tools|thought|restart|handoff|resumed|session)-/,
		"",
	);
	const m = /^(.*)-(\d+)$/.exec(k);
	if (!m) return null;
	return `${m[1]}:${m[2]}`;
}

/** The last row at or before an event key: the row that shows it. */
export function rowIndexOf(
	rows: readonly TranscriptRowNode[],
	key: string,
): number {
	let found = -1;
	for (let i = 0; i < rows.length; i++) {
		const at = rows[i]?.at;
		if (!at) continue;
		if (compareKeys(at, key) <= 0) found = i;
		else break;
	}
	return found;
}

const TAIL_FOLLOW_RATIO = 0.25;
const EDGE_PX = 600;

function nearTail(el: HTMLElement): boolean {
	return (
		el.scrollHeight - el.scrollTop - el.clientHeight <=
		el.clientHeight * TAIL_FOLLOW_RATIO
	);
}

/**
 * virtua's item wrapper is the list item; each row's own items sit in a nested list.
 * The gap lives inside it: virtua measures the item's content box, so padding on
 * the item itself is left out and each row would overlap the one above.
 */
export const Item = forwardRef<
	HTMLLIElement,
	{ style?: React.CSSProperties; children?: ReactNode }
>(function Item({ style, children }, ref) {
	return (
		<li ref={ref} style={style} data-testid="transcript-item">
			<div className="pt-3 pr-4 pl-(--lane-pl)">
				<div className="mx-auto w-full max-w-(--lane-w) min-w-0">
					{children}
				</div>
			</div>
		</li>
	);
});

export function WindowedTranscript({
	rows,
	win,
	live,
	level,
}: {
	rows: TranscriptRowNode[];
	win: TranscriptWindow;
	live: boolean;
	/** The view level the rows were folded for. */
	level?: string;
}) {
	const scroller = useRef<HTMLDivElement>(null);
	const v = useRef<VirtualizerHandle>(null);
	const atBottom = useRef(true);
	// When the reader last scrolled by hand (wheel, touch, keys): only that leaves the tail.
	const readerAt = useRef(0);
	const lastTop = useRef(0);
	// The tail is left by the reader's own input or any move up (a jump, Home, a link);
	// rows growing below only lower the bottom, so they never leave it.
	const leftTail = useCallback((el: HTMLElement) => {
		const up = el.scrollTop < lastTop.current - 2;
		lastTop.current = el.scrollTop;
		return up || Date.now() - readerAt.current < READER_MS;
	}, []);
	const pinSoon = useCallback(
		() =>
			requestAnimationFrame(() => {
				const el = scroller.current;
				if (el && atBottom.current) el.scrollTop = el.scrollHeight;
			}),
		[],
	);
	const [away, setAway] = useState(false);
	const wasAway = useRef(false);
	// The reader asked for earlier messages: the live tail holds until they come back (#1181).
	const asked = useRef(false);
	const [seenMessages, setSeenMessages] = useState(win.messages);
	const followAfterPage = useRef(false);
	const tailRequested = useRef(false);
	// Rows can still resize after an explicit item jump has stopped scrolling.
	const holdingItem = useRef(false);
	const followState = useRef({
		onFollow: win.onFollow,
		messages: win.messages,
	});
	followState.current = { onFollow: win.onFollow, messages: win.messages };
	const setFollowing = useCallback((following: boolean) => {
		atBottom.current = following;
		const nextAway = !following;
		if (nextAway === wasAway.current) return;
		wasAway.current = nextAway;
		if (following) asked.current = false;
		followState.current.onFollow?.(following);
		setSeenMessages(followState.current.messages);
		setAway(nextAway);
	}, []);
	const shift = win.change === "prepend";

	const all: TranscriptRowNode[] = [
		...(win.hasBefore
			? [
					{
						key: "edge-before",
						at: null,
						// Kept mounted: after a page lands the reader's place holds, so the top row is off screen (#1101 bar 5.3).
						keep: true,
						node: (
							<EdgeRow
								side="before"
								state={win.edges.before}
								onRetry={
									win.trimmed
										? () => {
												asked.current = true;
												// The click is no scroll toward the tail.
												readerAt.current = 0;
												wasAway.current = true;
												setSeenMessages(win.messages);
												setAway(true);
												win.onFollow?.(false);
												win.onBefore();
											}
										: win.onBefore
								}
								count={win.earlier}
								ask={win.trimmed}
							/>
						),
					},
				]
			: []),
		...rows,
		...(win.hasAfter
			? [
					{
						key: "edge-after",
						at: null,
						node: (
							<EdgeRow
								side="after"
								state={win.edges.after}
								onRetry={win.onAfter}
							/>
						),
					},
				]
			: []),
	];

	// Read through refs, so reporting the range is one stable function, not one per render.
	const allRef = useRef(all);
	allRef.current = all;
	const onRangeRef = useRef(win.onRange);
	onRangeRef.current = win.onRange;
	const reportRange = useCallback(() => {
		const h = v.current;
		const all = allRef.current;
		const onRange = onRangeRef.current;
		if (!h || !onRange) return;
		const first = h.findItemIndex(h.scrollOffset);
		const last = h.findItemIndex(h.scrollOffset + h.viewportSize);
		const keyAt = (i: number, step: 1 | -1) => {
			for (let j = i; j >= 0 && j < all.length; j += step) {
				const at = all[j]?.at;
				if (at) return at;
			}
			return null;
		};
		onRange(keyAt(first, 1), keyAt(last, -1));
	}, []);

	const onScroll = useCallback(
		(offset: number) => {
			const el = scroller.current;
			if (!el) return;
			if (atBottom.current && !win.hasAfter && !nearTail(el)) pinSoon();
			if (offset < EDGE_PX && win.hasBefore && win.edges.before === "idle")
				win.onBefore();
			if (
				el.scrollHeight - offset - el.clientHeight < EDGE_PX &&
				win.hasAfter &&
				win.edges.after === "idle" &&
				(!asked.current || Date.now() - readerAt.current < READER_MS)
			)
				win.onAfter();
		},
		[win, pinSoon],
	);

	// Rows that don't fill the scroller never scroll, so the earlier page loads by itself;
	// a folded runaway turn leaves its window that short (#1101 agent.runaway).
	const rowCount = all.length;
	const { hasBefore, onBefore, trimmed } = win;
	const beforeEdge = win.edges.before;
	useEffect(() => {
		const el = scroller.current;
		if (!el || !hasBefore || trimmed || beforeEdge !== "idle" || !rowCount)
			return;
		if (el.scrollHeight <= el.clientHeight + EDGE_PX) onBefore();
	}, [rowCount, hasBefore, trimmed, beforeEdge, onBefore]);

	// Follow the tail only while the reader is at it. Native scrolling, not
	// scrollToIndex: virtua keeps chasing an index until rows are measured, which on a
	// slow link drags back a reader who has already scrolled away (#1101 cat 12).
	const content = useRef<HTMLDivElement>(null);
	const pin = useCallback(() => {
		const el = scroller.current;
		if (!el || win.hasAfter) return;
		if (followAfterPage.current) {
			followAfterPage.current = false;
			if (nearTail(el)) setFollowing(true);
		}
		if (atBottom.current) el.scrollTop = el.scrollHeight;
	}, [win.hasAfter, setFollowing]);
	const lastKey = all[all.length - 1]?.key;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new last row or count is what moves the tail.
	useLayoutEffect(() => {
		// In the frame, before its paint: reading the height here in the commit would force a
		// layout of the whole page inside React's task (#1101 category 12).
		const f = requestAnimationFrame(pin);
		return () => cancelAnimationFrame(f);
	}, [all.length, lastKey, pin]);
	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const mark = () => {
			tailRequested.current = false;
			holdingItem.current = false;
			readerAt.current = Date.now();
		};
		const kinds = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
		for (const k of kinds) el.addEventListener(k, mark, { passive: true });
		// Details opened on a message keep that message in place, not the tail under it.
		const hold = () => {
			holdingItem.current = true;
			setFollowing(false);
		};
		el.addEventListener(HOLD_PLACE, hold);
		return () => {
			el.removeEventListener(HOLD_PLACE, hold);
			for (const k of kinds) el.removeEventListener(k, mark);
		};
	}, [setFollowing]);
	useEffect(() => {
		// Rows measured taller than their estimate, and a view the composer shrinks, both
		// move the tail after the first pin; each re-pins while the reader is at it (#1101 bar 5.3).
		const ro = new ResizeObserver(pin);
		if (content.current) ro.observe(content.current);
		if (scroller.current) ro.observe(scroller.current);
		return () => ro.disconnect();
	}, [pin]);

	// A jump lands its row; instant, since smooth scrollToIndex is unreliable in virtua.
	const targetKey = win.target?.key;
	const targetNonce = win.target?.nonce;
	const holdTarget = win.target?.hold;
	// A jump whose row is not drawn yet waits for the row set to change, not for the next jump.
	const landedNonce = useRef<number | undefined>(undefined);
	useLayoutEffect(() => {
		if (!targetKey || targetNonce === undefined || rowCount === 0) return;
		if (landedNonce.current === targetNonce) return;
		const i = rowIndexOf(allRef.current, targetKey);
		if (i < 0) return;
		landedNonce.current = targetNonce;
		tailRequested.current = false;
		holdingItem.current = holdTarget === true;
		followAfterPage.current = false;
		if (holdTarget) setFollowing(false);
		else atBottom.current = false;
		v.current?.scrollToIndex(i, { align: "center" });
	}, [targetKey, targetNonce, holdTarget, setFollowing, rowCount]);

	// The rows on screen change with the row set; scrolling reports through onScrollEnd.
	useEffect(() => {
		if (all.length > 0 && lastKey) reportRange();
	}, [all.length, lastKey, reportRange]);

	// Keep the follow ref and badge state in the native handler. Virtua can report
	// the same scroll before this listener, including when it is the last scroll.
	const { hasAfter } = win;
	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const onNative = () => {
			const near = nearTail(el);
			const towardTail = !holdingItem.current && el.scrollTop > lastTop.current;
			const left = leftTail(el);
			// Layout can scroll during a tail jump and after its new rows start measuring.
			if (tailRequested.current) {
				if (!hasAfter && el.scrollHeight - el.scrollTop - el.clientHeight > 1)
					pinSoon();
				return;
			}
			if (hasAfter) {
				if (towardTail || left) followAfterPage.current = towardTail && near;
				setFollowing(false);
			} else if (near && towardTail) setFollowing(true);
			else if (!near && left) setFollowing(false);
		};
		el.addEventListener("scroll", onNative, { passive: true });
		return () => el.removeEventListener("scroll", onNative);
	}, [hasAfter, leftTail, pinSoon, setFollowing]);

	const fresh = Math.max(0, win.messages - seenMessages);
	const dividerKey = win.divider?.key;
	// Before the first row of the first unseen event, so a reply keeps its own buttons
	// (#1101 cat 3); with nothing unseen drawn here (an ask in the dock), after the last.
	const { dividerAt, dividerAfter } = useMemo(() => {
		if (!dividerKey) return { dividerAt: -1, dividerAfter: false };
		const at = all.findIndex(
			(r) => !!r.at && compareKeys(r.at, dividerKey) >= 0,
		);
		if (at >= 0) return { dividerAt: at, dividerAfter: false };
		return { dividerAt: all.length - 1, dividerAfter: true };
	}, [all, dividerKey]);
	// A row unmounted off screen cancels its own requests; kept rows load once and stay.
	const keepMounted = useMemo(
		() => all.flatMap((r, i) => (r.keep ? [i] : [])),
		[all],
	);
	return (
		<div className="relative flex h-full min-h-0 flex-col">
			<div
				ref={scroller}
				className="peer min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none"
				data-testid="transcript-scroller"
				role="log"
				aria-label="Transcript"
				tabIndex={-1}
				aria-busy={
					win.edges.before === "loading" || win.edges.after === "loading"
				}
			>
				<div
					ref={content}
					data-testid="transcript"
					data-level={level}
					data-copy-markdown
					className="[&>ol]:m-0 [&>ol]:list-none [&>ol]:p-0"
				>
					<Virtualizer
						ref={v}
						scrollRef={scroller}
						as="ol"
						item={Item}
						keepMounted={keepMounted}
						shift={shift}
						onScroll={onScroll}
						onScrollEnd={reportRange}
					>
						{all.map((r, i) => (
							<ul
								key={r.key}
								data-at={r.at ?? undefined}
								className="m-0 flex list-none flex-col p-0"
							>
								{i === dividerAt && !dividerAfter && win.divider && (
									<li>
										<UnseenDivider label={win.divider.label} />
									</li>
								)}
								{r.node}
								{i === dividerAt && dividerAfter && win.divider && (
									<li className="pt-3">
										<UnseenDivider label={win.divider.label} />
									</li>
								)}
							</ul>
						))}
					</Virtualizer>
				</div>
				{!win.hasAfter && (win.unsaved > 0 || win.lost > 0) && (
					<p
						className="mx-auto w-full max-w-(--lane-w) pr-4 pb-3 pl-(--lane-pl) text-meta text-text-3"
						data-testid="transcript-incomplete"
					>
						{win.unsaved + win.lost === 1
							? "1 event not saved"
							: `${win.unsaved + win.lost} events not saved`}
					</p>
				)}
			</div>
			{win.connection === "reconnecting" && live && (
				// The page's own line says it once the whole connection is down.
				<p
					role="status"
					className="in-data-reconnecting:hidden pointer-events-none absolute inset-x-0 top-0 mx-auto flex w-fit items-center gap-1.5 rounded-b-surface bg-surface-2 px-3 py-1 text-meta text-text-2 shadow-sm"
					data-testid="transcript-reconnecting"
				>
					<WifiOff className="size-3.5 text-text-3" aria-hidden />
					Reconnecting…
				</p>
			)}
			{(away || win.hasAfter) && (
				// On a band that fades the text out under it: the button never sits on words (#1101).
				<div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-14 items-end justify-center bg-linear-to-t from-canvas from-45% to-transparent pb-2">
					<button
						type="button"
						onClick={(event) => {
							if (event.detail === 0)
								scroller.current?.focus({ preventScroll: true });
							holdingItem.current = false;
							followAfterPage.current = false;
							tailRequested.current = true;
							readerAt.current = 0;
							asked.current = false;
							setFollowing(true);
							setSeenMessages(win.messages);
							win.onToTail();
							pin();
						}}
						className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-surface-1 px-3 py-1.5 text-meta text-text-1 shadow-md hover:bg-surface-2"
						data-testid={fresh > 0 ? "transcript-new" : "transcript-to-end"}
					>
						<ArrowDown className="size-3.5" aria-hidden />
						{fresh > 0 ? `${fresh} new` : "Scroll to end"}
					</button>
				</div>
			)}
			{!away && !win.hasAfter && (
				<span
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 bottom-2 mx-auto hidden w-fit rounded-full bg-surface-1 px-3 py-1.5 text-meta text-text-1 shadow-md peer-focus-visible:block"
				>
					Transcript
				</span>
			)}
		</div>
	);
}

function EdgeRow({
	side,
	state,
	onRetry,
	count,
	ask = false,
}: {
	side: "before" | "after";
	state: EdgeState;
	onRetry: () => void;
	count?: number;
	/** Earlier messages wait for this control at every width. */
	ask?: boolean;
}) {
	const what = side === "before" ? "earlier" : "later";
	return (
		<li
			className="flex min-h-9 items-center justify-center gap-2 text-meta text-text-3"
			data-testid={`transcript-edge-${side}`}
			data-state={state}
		>
			{state === "error" ? (
				<>
					<span role="alert">Couldn't load {what} messages.</span>
					<button
						type="button"
						onClick={onRetry}
						className="inline-flex min-h-6 items-center gap-1 rounded-control px-2 text-text-1 hover:bg-surface-2"
					>
						<RotateCw className="size-3.5" aria-hidden />
						Retry
					</button>
				</>
			) : state === "idle" && count ? (
				<>
					<span className="max-md:hidden"> </span>
					{/* Scrolling up loads them too; a phone gets a control to tap (#1101 category 5). */}
					<button
						type="button"
						onClick={onRetry}
						className={cn(
							"inline-flex min-h-11 items-center rounded-control px-3 text-text-1 hover:bg-surface-2",
							!ask && "md:hidden",
						)}
						data-testid="transcript-earlier"
					>
						{count} earlier
					</button>
				</>
			) : (
				<span>{state === "loading" ? `Loading ${what} messages…` : " "}</span>
			)}
		</li>
	);
}

/** The turn's own tool calls, PrismaLens's counted apart; none to say when only ours ran. */
const ownSteps = (fold: FoldedTurn): number | undefined => {
	const own = Math.max(fold.steps - (fold.pl?.length ?? 0), 0);
	return own === 0 && fold.pl?.length ? undefined : own;
};

/** A finished turn the page sent without its work; opening it reads the turn. */
export function RemoteFoldToggle({
	fold,
	onOpen,
}: {
	fold: FoldedTurn;
	onOpen?: (turnKey: string) => Promise<void>;
}) {
	const [state, setState] = useState<"idle" | "loading" | "error">("idle");
	return (
		<li>
			<button
				type="button"
				aria-expanded={false}
				disabled={state === "loading"}
				onClick={() => {
					setState("loading");
					onOpen?.(fold.turnKey).then(
						() => setState("idle"),
						() => setState("error"),
					);
				}}
				className={TOOL_LINE}
				data-testid="turn-fold-remote"
			>
				<FoldLine
					work={workedLabel(fold.seconds, ownSteps(fold)) ?? "Worked"}
					pl={fold.pl?.length ? plSummary(fold.pl) : null}
				/>
				{fold.failed > 0 && (
					<span className="shrink-0 text-danger">{fold.failed} failed</span>
				)}
				{state === "loading" && <Ring className="size-3.5" />}
				{state === "error" && (
					<span className="shrink-0 text-danger">Couldn't load. Retry</span>
				)}
				<ToolLineChevron open={false} />
			</button>
		</li>
	);
}

/** Output a page shortened; one click reads the events whole. */
export function ShowFull({ onShow }: { onShow: () => Promise<void> }) {
	const [state, setState] = useState<"idle" | "loading" | "error">("idle");
	return (
		<li className="pl-[22px]">
			<button
				type="button"
				disabled={state === "loading"}
				onClick={() => {
					setState("loading");
					onShow().then(
						() => setState("idle"),
						() => setState("error"),
					);
				}}
				className="min-h-6 text-meta text-text-3 hover:text-text-1"
				data-testid="show-full-output"
			>
				{state === "loading"
					? "Loading the full output…"
					: state === "error"
						? "Couldn't load the full output. Retry"
						: "Show full output"}
			</button>
		</li>
	);
}

/** Where the unseen part of a thread starts, with how much is new and since when. */
export function UnseenDivider({ label }: { label: string }) {
	return (
		<div
			className="mb-3 flex items-center gap-3 text-meta font-medium text-accent"
			data-surface="transcript.unseen"
			data-testid="unseen-divider"
		>
			<span className="h-px flex-1 bg-accent/40" aria-hidden />
			<span>{label}</span>
			<span className="h-px flex-1 bg-accent/40" aria-hidden />
		</div>
	);
}
