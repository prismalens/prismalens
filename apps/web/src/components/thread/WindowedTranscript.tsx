// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The transcript of a long thread, windowed (#1101 cat 12): virtua renders only
 * the rows near the viewport, pages load at the edges, a prepend keeps the reader
 * where they were, and the list follows the tail only while the reader is at it.
 */
import type { FoldedTurn } from "@prismalens/wire";
import { compareKeys } from "@prismalens/wire";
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
import type { ReadingPlace } from "@/lib/reading-place";
import { sentRowIndex, tailRoom } from "@/lib/tail-room";
import type { TranscriptItem } from "@/lib/thread-events";
import type { Connection } from "@/lib/thread-window/use-thread-window";
import type { EdgeState } from "@/lib/thread-window/window-store";
import { turnWords } from "@/lib/transcript-work";
import { cn } from "@/lib/utils";
import { FailMark } from "./FailMark";
import { FoldLine } from "./FoldLine";

/** One rendered row; `at` is the event key it shows, for jumps, find and the rail. */
export interface TranscriptRowNode {
	key: string;
	at: string | null;
	node: ReactNode;
	/** Stays mounted off screen, so data it is loading survives windowing (a lead's parent bar). */
	keep?: boolean;
	/** A row of work: the next one sits right under it. */
	work?: boolean;
	/** A message of yours: a send anchors the view on it. */
	sent?: boolean;
}

export interface TranscriptWindow {
	/** It stands beside the page's own transcript, which answers the view shortcuts. */
	beside?: boolean;
	hasBefore: boolean;
	hasAfter: boolean;
	/** The live window dropped its head: earlier pages load on the reader's ask, not by themselves. */
	trimmed?: boolean;
	edges: { before: EdgeState; after: EdgeState };
	onBefore: () => void;
	onAfter: () => void;
	/** Finished turns sent without their work, by boundary key. */
	folded: ReadonlyMap<string, FoldedTurn>;
	onUnfold: (turnKey: string) => Promise<void>;
	/** Scroll here once its row renders; a new nonce repeats the jump. */
	target: {
		key: string;
		nonce: number;
		hold?: boolean;
		/** Only scrolls there: the thread opened at news, nobody asked for this step. */
		quiet?: boolean;
	} | null;
	/** The first and last event keys on screen, for the rail. */
	onRange?: (first: string | null, last: string | null) => void;
	/** Index entries before the loaded window, for the phone's "N earlier". */
	earlier?: number;
	/** Messages in the whole thread, for the "N new" count. */
	messages: number;
	onToTail: () => void;
	/** The last message sent from this page to a resting agent: it is put near the top. */
	sent?: string | null;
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
	/** Where the reader left this thread: it opens there. */
	left?: ReadingPlace | null;
	/** The reader's place each time scrolling rests; null at the end. */
	onPlace?: (place: ReadingPlace | null) => void;
}

/** The window of a record that is all here: only its rows are windowed. */
export function wholeWindow(
	messages: number,
	fullFor?: TranscriptWindow["fullFor"],
): TranscriptWindow {
	const none = () => {};
	return {
		beside: true,
		hasBefore: false,
		hasAfter: false,
		edges: { before: "idle", after: "idle" },
		onBefore: none,
		onAfter: none,
		folded: new Map(),
		onUnfold: async () => {},
		target: null,
		messages,
		onToTail: none,
		connection: "live",
		unsaved: 0,
		lost: 0,
		fullFor,
	};
}

/** How long after the reader's own input a scroll counts as theirs. */
const READER_MS = 1000;
/** How long a jump holds its row in place while the rows around it are measured. */
const LANDING_MS = 1500;
/** A row too tall to centre lands this far below the top, so what leads to it shows. */
const LAND_TOP = 96;

/** How far up the reader's own scroll goes before the tail lets go of them. */
const LEAVE_PX = 4;

/** Rows drawn on each side of the focused one: some hold no control for Tab to stop at. */
const TAB_ROWS = 3;

/** Where a sent message sits under the top of the view. */
const SENT_TOP = 8;

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

/** Whether an input may scroll up; a finger's direction is not in its event. */
function asksUp(e: Event): boolean {
	if (e instanceof WheelEvent) return e.deltaY < 0;
	if (e instanceof KeyboardEvent)
		return UP_KEYS.has(e.key) || (e.key === " " && e.shiftKey);
	return e.type === "touchmove";
}

/** The event key an item was derived from; null for rows no event made (queued, thinking, end). */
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

/** Whether rows joined or left at the list's head, which moves every row the reader sees. */
export function headMoved(
	before: readonly string[],
	after: readonly string[],
): boolean {
	if (before.length === after.length) return false;
	const at = new Map(after.map((k, i) => [k, i]));
	for (let i = 0; i < before.length; i++) {
		const key = before[i] as string;
		const now = key === "edge-before" ? undefined : at.get(key);
		if (now !== undefined) return now !== i;
	}
	return false;
}

/** An opened fold tall enough to scroll in its own box (`FoldArea`). */
const BOX = "[data-capped]";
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
	// A held scrollbar sends no further input, so the press itself counts until let go.
	const held = useRef(false);
	// A pin in the frame of a scrollbar drag would undo the drag before its scroll event.
	const onBar = useRef(false);
	// The reader's last input was one that scrolls up.
	const upward = useRef(false);
	// The same, for a wheel or a key: a finger's direction is not known.
	const surelyUp = useRef(false);
	const byReader = useCallback(
		() => held.current || Date.now() - readerAt.current < READER_MS,
		[],
	);
	const lastTop = useRef(0);
	// Where a pin put the view since the last scroll event, and the rows' height then:
	// rows that shrink move the view up too, and only these tell that from the reader.
	const pinnedAt = useRef<number | null>(null);
	const lastHeight = useRef(0);
	const toEnd = useCallback((el: HTMLElement) => {
		if (onBar.current) return;
		el.scrollTop = el.scrollHeight;
		pinnedAt.current = el.scrollTop;
		lastHeight.current = el.scrollHeight;
	}, []);
	const pinSoon = useCallback(
		() =>
			requestAnimationFrame(() => {
				const el = scroller.current;
				if (el && atBottom.current) toEnd(el);
			}),
		[toEnd],
	);
	const [away, setAway] = useState(false);
	// Kept mounted with the rows beside it: unmounting the focused control drops focus to the
	// page, and with no neighbour drawn Tab would leave the transcript.
	const [focusedRow, setFocusedRow] = useState<string | null>(null);
	const wasAway = useRef(false);
	// The reader asked for earlier messages: the live tail holds until they come back (#1181).
	const asked = useRef(false);
	const [seenMessages, setSeenMessages] = useState(win.messages);
	const followAfterPage = useRef(false);
	const tailRequested = useRef(false);
	// Rows can still resize after an explicit item jump has stopped scrolling.
	const holdingItem = useRef(false);
	const returning = useRef(!!win.left);
	// The toggle the reader pressed: it stays where it was until their next input.
	const pressed = useRef<{
		row: string;
		toggle: Element;
		top: number;
		rowTop: number;
		focused: boolean;
	} | null>(null);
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
		if (following) {
			asked.current = false;
			pressed.current = null;
		}
		followState.current.onFollow?.(following);
		setSeenMessages(followState.current.messages);
		setAway(nextAway);
	}, []);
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

	const keys = all.map((r) => r.key);
	const drawn = useRef<readonly string[]>(keys);
	const shift = headMoved(drawn.current, keys);
	useLayoutEffect(() => {
		drawn.current = keys;
		// React reports no blur for a control it removes with its row.
		if (focusedRow && !keys.includes(focusedRow)) setFocusedRow(null);
	});

	// Read through refs, so reporting the range is one stable function, not one per render.
	const allRef = useRef(all);
	allRef.current = all;
	const onRangeRef = useRef(win.onRange);
	onRangeRef.current = win.onRange;
	const onPlaceRef = useRef(win.onPlace);
	onPlaceRef.current = win.onPlace;
	/** Boxes to scroll back to where the reader left them, once each is drawn. */
	const boxes = useRef(new Map(Object.entries(win.left?.inside ?? {})));
	const keepPlace = useCallback((inBox = false) => {
		const h = v.current;
		const onPlace = onPlaceRef.current;
		// Not while it is still opening at the last one.
		if (!h || !onPlace || returning.current) return;
		// Reading inside a box is a place of its own, also with the thread at its end.
		if (atBottom.current && !inBox) return onPlace(null);
		const all = allRef.current;
		const inside = Object.fromEntries(boxes.current);
		for (const box of scroller.current?.querySelectorAll(BOX) ?? []) {
			const row = box.closest<HTMLElement>("[data-row]")?.dataset.row;
			if (row && box.scrollTop > 0 && !(row in inside))
				inside[row] = box.scrollTop;
		}
		for (let i = h.findItemIndex(h.scrollOffset); i < all.length; i++) {
			const key = all[i]?.at;
			if (!key) continue;
			onPlace({
				key,
				row: all[i]?.key ?? "",
				top: h.getItemOffset(i) - h.scrollOffset,
				...(Object.keys(inside).length ? { inside } : {}),
			});
			return;
		}
	}, []);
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
				(!asked.current || byReader())
			)
				win.onAfter();
		},
		[win, pinSoon, byReader],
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
	// Virtua reports its rows' sizes: observing the list too would loop the two observers.
	const onRowsSized = useRef(() => {});
	const landedNonce = useRef<number | undefined>(undefined);
	const landing = useRef<
		({ key: string; until: number } & Partial<ReadingPlace>) | null
	>(null);
	const land = useCallback((key: string, top?: number, row?: string) => {
		const same = allRef.current.findIndex((r) => r.key === row);
		const i = same >= 0 ? same : rowIndexOf(allRef.current, key);
		if (i < 0) return;
		const h = v.current;
		if (!h) return;
		// Centred, a row taller than the view would hide its own start.
		if (top === undefined && h.getItemSize(i) < h.viewportSize / 2)
			h.scrollToIndex(i, { align: "center" });
		else h.scrollToIndex(i, { align: "start", offset: -(top ?? LAND_TOP) });
	}, []);
	const holdPressed = useCallback((): boolean => {
		const p = pressed.current;
		const el = scroller.current;
		if (!p || !el) return false;
		const row = el.querySelector(`[data-row="${CSS.escape(p.row)}"]`);
		if (!row) {
			const i = allRef.current.findIndex((r) => r.key === p.row);
			if (i < 0) pressed.current = null;
			else v.current?.scrollToIndex(i, { align: "start", offset: -p.rowTop });
			return i >= 0;
		}
		// The same line, drawn anew once its steps are in.
		if (!p.toggle.isConnected) {
			p.toggle = row.querySelector("[aria-expanded]") ?? row;
			if (p.focused && p.toggle instanceof HTMLElement)
				p.toggle.focus({ preventScroll: true });
		}
		const moved =
			p.toggle.getBoundingClientRect().top -
			el.getBoundingClientRect().top -
			p.top;
		if (Math.abs(moved) >= 1) el.scrollTop += moved;
		return true;
	}, []);
	// The message just sent, while the room under it keeps it near the top.
	const anchor = useRef<{ lastBefore: string | null } | null>(null);
	const room = useRef<HTMLDivElement>(null);
	const sizeRoom = useCallback(() => {
		const el = scroller.current;
		const pad = room.current;
		const h = v.current;
		if (!el || !pad) return;
		let height = 0;
		const at = anchor.current;
		const i = at ? sentRowIndex(allRef.current, at.lastBefore) : -1;
		if (i >= 0 && h)
			height = tailRoom(
				el.clientHeight,
				pad.offsetTop - h.getItemOffset(i) + SENT_TOP,
			);
		if (pad.style.height !== `${height}px`) pad.style.height = `${height}px`;
	}, []);
	const pin = useCallback(() => {
		const el = scroller.current;
		sizeRoom();
		for (const [row, top] of boxes.current) {
			const box = el?.querySelector(`[data-row="${CSS.escape(row)}"] ${BOX}`);
			if (!box) continue;
			box.scrollTop = top;
			boxes.current.delete(row);
		}
		const to = landing.current;
		if (to) {
			// Rows measured after a jump push its row away; it lands again until the reader moves.
			if (Date.now() > to.until) landing.current = null;
			else {
				land(to.key, to.top, to.row);
				return;
			}
		}
		if (holdPressed()) return;
		if (!el || win.hasAfter) return;
		if (followAfterPage.current) {
			followAfterPage.current = false;
			if (nearTail(el)) setFollowing(true);
		}
		if (atBottom.current) toEnd(el);
	}, [win.hasAfter, setFollowing, land, holdPressed, toEnd, sizeRoom]);
	const lastKey = all[all.length - 1]?.key;
	// The last recorded row, so a send knows which message is the new one.
	const lastRecorded = useRef<string | null>(null);
	const sent = win.sent ?? null;
	const sentBefore = useRef(sent);
	const { onToTail, hasAfter: later } = win;
	useLayoutEffect(() => {
		if (sent === sentBefore.current) return;
		sentBefore.current = sent;
		if (!sent) {
			anchor.current = null;
			sizeRoom();
			return;
		}
		anchor.current = { lastBefore: lastRecorded.current };
		// Sending is asking to see the answer, from wherever the reader was.
		holdingItem.current = false;
		returning.current = false;
		landing.current = null;
		pressed.current = null;
		readerAt.current = 0;
		asked.current = false;
		setFollowing(true);
		if (later) {
			tailRequested.current = true;
			onToTail();
		}
		pinSoon();
	}, [sent, later, onToTail, setFollowing, pinSoon, sizeRoom]);
	useLayoutEffect(() => {
		lastRecorded.current = all.findLast((r) => r.at)?.at ?? null;
	});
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
		const mark = (e: Event) => {
			upward.current = asksUp(e);
			surelyUp.current = upward.current && e.type !== "touchmove";
			tailRequested.current = false;
			holdingItem.current = false;
			returning.current = false;
			pressed.current = null;
			landing.current = null;
			boxes.current.clear();
			readerAt.current = Date.now();
		};
		const kinds = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
		for (const k of kinds) el.addEventListener(k, mark, { passive: true });
		const press = (e: PointerEvent) => {
			held.current = true;
			onBar.current = e.target === el && e.offsetX >= el.clientWidth;
		};
		const release = () => {
			if (!held.current) return;
			held.current = false;
			readerAt.current = Date.now();
			if (!onBar.current) return;
			onBar.current = false;
			pinSoon();
		};
		// A browser that keeps the scrollbar's release to itself still shows it here.
		const moved = (e: PointerEvent) => {
			if (e.buttons === 0) release();
		};
		const ends = ["pointerup", "pointercancel", "blur"] as const;
		el.addEventListener("pointerdown", press, { passive: true });
		for (const k of ends) window.addEventListener(k, release);
		window.addEventListener("pointermove", moved, { passive: true });
		// Details opened on a message keep that message in place, not the tail under it.
		const hold = () => {
			holdingItem.current = true;
			setFollowing(false);
		};
		el.addEventListener(HOLD_PLACE, hold);
		// Opening or closing a fold keeps its line under the pointer, also at the tail.
		let frame = 0;
		const onFold = (e: MouseEvent) => {
			if (!(e.target instanceof Element)) return;
			const toggle = e.target.closest("[aria-expanded]");
			const row = toggle?.closest<HTMLElement>("[data-row]");
			if (!toggle || !row) return;
			const box = el.getBoundingClientRect().top;
			pressed.current = {
				row: row.dataset.row ?? "",
				toggle,
				top: toggle.getBoundingClientRect().top - box,
				rowTop: row.getBoundingClientRect().top - box,
				focused: document.activeElement === toggle,
			};
			if (!atBottom.current) return;
			hold();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				frame = requestAnimationFrame(() => {
					if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) return;
					holdingItem.current = false;
					setFollowing(true);
				});
			});
		};
		el.addEventListener("click", onFold, { capture: true });
		return () => {
			cancelAnimationFrame(frame);
			el.removeEventListener("click", onFold, { capture: true });
			el.removeEventListener(HOLD_PLACE, hold);
			for (const k of kinds) el.removeEventListener(k, mark);
			el.removeEventListener("pointerdown", press);
			for (const k of ends) window.removeEventListener(k, release);
			window.removeEventListener("pointermove", moved);
		};
	}, [setFollowing, pinSoon]);
	useEffect(() => {
		// Rows measured taller than their estimate, and a view the composer shrinks, both
		// move the tail after the first pin; each re-pins while the reader is at it (#1101 bar 5.3).
		// The range follows a frame later, once the list has its sizes: a thread short enough
		// not to scroll reports it nowhere else, and would never count as read.
		let frame = 0;
		const settle = () => {
			pin();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(reportRange);
		};
		onRowsSized.current = settle;
		const ro = new ResizeObserver(settle);
		if (scroller.current) ro.observe(scroller.current);
		return () => {
			cancelAnimationFrame(frame);
			ro.disconnect();
		};
	}, [pin, reportRange]);

	// A thread left mid-way opens where the reader was, once its row is in the window.
	const { left } = win;
	useLayoutEffect(() => {
		if (!left && landing.current?.until === Number.POSITIVE_INFINITY) {
			// The place is gone from the record: the thread opens as if it was never left.
			landing.current = null;
			setFollowing(true);
		}
		if (!left) returning.current = false;
		if (!left || !returning.current || rowCount === 0) return;
		const reached = (r: TranscriptRowNode) =>
			!!r.at && compareKeys(r.at, left.key) >= 0;
		if (rowIndexOf(allRef.current, left.key) < 0) return;
		if (!allRef.current.some(reached)) return;
		returning.current = false;
		setFollowing(false);
		land(left.key, left.top, left.row);
		// Turns left open read their steps again, which can take a while: held until the reader moves.
		landing.current = { ...left, until: Number.POSITIVE_INFINITY };
	}, [left, rowCount, setFollowing, land]);

	// A jump lands its row; instant, since smooth scrollToIndex is unreliable in virtua.
	const targetKey = win.target?.key;
	const targetNonce = win.target?.nonce;
	const holdTarget = win.target?.hold;
	// A jump whose row is not drawn yet waits for the row set to change, not for the next jump.
	useLayoutEffect(() => {
		if (!targetKey || targetNonce === undefined || rowCount === 0) return;
		if (landedNonce.current === targetNonce) return;
		const i = rowIndexOf(allRef.current, targetKey);
		if (i < 0) return;
		landedNonce.current = targetNonce;
		pressed.current = null;
		tailRequested.current = false;
		holdingItem.current = holdTarget === true;
		followAfterPage.current = false;
		if (holdTarget) setFollowing(false);
		else atBottom.current = false;
		land(targetKey);
		landing.current = { key: targetKey, until: Date.now() + LANDING_MS };
	}, [targetKey, targetNonce, holdTarget, setFollowing, rowCount, land]);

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
			const byHand = byReader();
			// An earlier page landing above moves the view down, even to the end for a frame,
			// while the reader goes up.
			const towardTail =
				!holdingItem.current &&
				!(byHand && surelyUp.current) &&
				el.scrollTop > lastTop.current;
			const wantsUp = held.current || (byHand && upward.current);
			const resized = el.scrollHeight !== lastHeight.current;
			const back = el.scrollTop < lastTop.current - 2;
			const from = pinnedAt.current ?? lastTop.current;
			// A move up leaves the tail (a jump, Home, a link), however small by hand. Unless
			// the reader asked to go up, one that comes with a new height is the rows'.
			const up =
				el.scrollTop < from - 2 && (wantsUp || !atBottom.current || !resized);
			const left = up || (wantsUp && el.scrollTop < from);
			lastTop.current = el.scrollTop;
			lastHeight.current = el.scrollHeight;
			pinnedAt.current = null;
			// Layout can scroll during a tail jump and after its new rows start measuring.
			if (tailRequested.current) {
				if (!hasAfter && el.scrollHeight - el.scrollTop - el.clientHeight > 1)
					pinSoon();
				return;
			}
			if (hasAfter) {
				if (towardTail || back || byHand)
					followAfterPage.current = towardTail && near;
				setFollowing(false);
			} else if (
				byHand &&
				up &&
				// Rows shrinking in the same frame can put the reader's scroll back on the end.
				(el.scrollHeight - el.scrollTop - el.clientHeight > LEAVE_PX ||
					(surelyUp.current && resized))
			)
				setFollowing(false);
			else if (
				near &&
				towardTail &&
				// Rows resizing under a reader near the end scroll too; only their own hand takes them back.
				(byHand || el.scrollHeight - el.scrollTop - el.clientHeight <= 1)
			)
				setFollowing(true);
			else if (!near && left) setFollowing(false);
		};
		el.addEventListener("scroll", onNative, { passive: true });
		return () => el.removeEventListener("scroll", onNative);
	}, [hasAfter, pinSoon, setFollowing, byReader]);
	// A box's own scroll moves no row, and does not bubble.
	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const onInner = (e: Event) => {
			if (e.target instanceof Element && e.target.matches(BOX)) keepPlace(true);
		};
		const how = { capture: true, passive: true };
		el.addEventListener("scroll", onInner, how);
		return () => el.removeEventListener("scroll", onInner, how);
	}, [keepPlace]);

	const fresh = Math.max(0, win.messages - seenMessages);
	const dividerKey = win.divider?.key;
	// Before the first row of the first unseen event, so a reply keeps its own buttons
	// (#1101 cat 3). News that draws no row here gets no line: it would point at nothing.
	const dividerAt = useMemo(
		() =>
			dividerKey
				? all.findIndex((r) => !!r.at && compareKeys(r.at, dividerKey) >= 0)
				: -1,
		[all, dividerKey],
	);
	// A row unmounted off screen cancels its own requests; kept rows load once and stay.
	const keepMounted = useMemo(() => {
		const focused = focusedRow
			? all.findIndex((r) => r.key === focusedRow)
			: -1;
		return all.flatMap((r, i) =>
			r.keep || (focused >= 0 && Math.abs(i - focused) <= TAB_ROWS) ? [i] : [],
		);
	}, [all, focusedRow]);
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
					data-testid="transcript"
					data-level={level}
					data-copy-markdown
					className="pb-[max(0.75rem,var(--over-h,0px))] [&>ol]:m-0 [&>ol]:list-none [&>ol]:p-0"
				>
					<Virtualizer
						ref={v}
						scrollRef={scroller}
						as="ol"
						item={Item}
						keepMounted={keepMounted}
						shift={shift}
						onResize={() => onRowsSized.current()}
						onScroll={onScroll}
						onScrollEnd={() => {
							reportRange();
							keepPlace();
						}}
					>
						{all.map((r, i) => (
							<ul
								key={r.key}
								data-row={r.key}
								data-at={r.at ?? undefined}
								// React's focus events also bubble from a menu the row draws elsewhere.
								onFocus={() => setFocusedRow(r.key)}
								onBlur={(e) => {
									// A row about to take focus must still be drawn when it does; its own
									// focus event moves the kept rows.
									if (
										e.relatedTarget?.closest("[data-row]") &&
										scroller.current?.contains(e.relatedTarget)
									)
										return;
									// Another window taking the keyboard leaves the control active here.
									if (
										!e.currentTarget.contains(e.relatedTarget) &&
										document.activeElement !== e.target
									)
										setFocusedRow(null);
								}}
								className={cn(
									"m-0 flex list-none flex-col p-0",
									// A line of work belongs to the words under it, not to the message above.
									all[i - 1]?.work && !r.work && "-mt-2",
								)}
							>
								{i === dividerAt && win.divider && (
									<li>
										<UnseenDivider label={win.divider.label} />
									</li>
								)}
								{r.node}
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
				<div ref={room} aria-hidden data-testid="transcript-room" />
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
				<div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-[calc(3.5rem+var(--over-h,0px))] items-end justify-center bg-linear-to-t from-canvas from-45% to-transparent pb-[calc(0.5rem+var(--over-h,0px))]">
					<button
						type="button"
						onClick={(event) => {
							if (event.detail === 0)
								scroller.current?.focus({ preventScroll: true });
							holdingItem.current = false;
							landing.current = null;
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
						{fresh > 0 ? "New messages" : "Scroll to end"}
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

/** A finished turn the page sent without its work; opening it reads the turn. */
export function RemoteFoldToggle({
	fold,
	state,
	onOpen,
}: {
	fold: FoldedTurn;
	state: "idle" | "loading" | "error";
	onOpen: () => void;
}) {
	return (
		<li>
			<button
				type="button"
				aria-expanded={false}
				aria-busy={state === "loading"}
				onClick={state === "loading" ? undefined : onOpen}
				className={TOOL_LINE}
				data-testid="turn-fold-remote"
			>
				<FoldLine
					{...turnWords({
						seconds: fold.seconds,
						did: fold.did,
						pl: fold.pl,
					})}
				/>
				{fold.failed > 0 && (
					<FailMark n={fold.failed} fixed={fold.did?.fixed} />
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
