// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isWorkflowLive,
	type ThreadRow,
	type ThreadStatus,
} from "@prismalens/wire";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare, MoreHorizontal, Pin } from "lucide-react";
import {
	type KeyboardEvent,
	memo,
	type PointerEvent,
	type ReactElement,
	useContext,
	useRef,
	useState,
} from "react";
import { fact } from "@/components/kit/fact";
import { StartedByMark } from "@/components/kit/MarkBadges";
import { relTime } from "@/components/kit/rel-time";
import { statusWord } from "@/components/kit/Status";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { MARK_SIZE } from "@/components/shared/mark-size";
import { Press } from "@/components/shared/Press";
import { Problem } from "@/components/shared/State";
import {
	type RowAskEntry,
	useAnswerNote,
	useRowAsk,
} from "@/components/shell/RowAsk";
import { RowBadges } from "@/components/shell/RowBadges";
import { RowProjectMark, useRest } from "@/components/shell/RowLines";
import {
	RowUnread,
	rowTitle,
	StatusMark,
} from "@/components/shell/ThreadStatus";
import { Button } from "@/components/ui/button";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { lazyPart } from "@/lib/lazy";
import type { ListNode } from "@/lib/thread-list";
import { threadLink } from "@/lib/thread-rows";
import {
	ageWord,
	elapsedWord,
	infoReason,
	isAskStatus,
	needsYouNow,
	rowSettled,
	shownStatus,
} from "@/lib/thread-status";
import { cn } from "@/lib/utils";
import { intoCard, stageHeld, useRowPop } from "./use-row-pop";

// A row's menus, cards and rename field are not on screen at first paint, so their code
// loads after it (#1101 category 12); the ⋯ stays disabled until then, so no click is lost.
const ThreadMenu = lazyPart(
	() => import("./ThreadMenu").then((m) => m.ThreadMenu),
	() => (
		<button
			type="button"
			aria-label="Thread actions"
			disabled
			className="flex size-6 items-center justify-center rounded-control text-text-2"
			data-testid="thread-menu"
		>
			<MoreHorizontal className="size-3.5" aria-hidden />
		</button>
	),
);
const ThreadContextMenu = lazyPart(
	() => import("./ThreadMenu").then((m) => m.ThreadContextMenu),
	(p: { children: ReactElement }) => p.children,
);
const RowSettle = lazyPart(
	() => import("./RowSettle").then((m) => m.RowSettle),
	null,
	{ afterFirstContent: true },
);
/** The free place under the status mark, so a pin moves and covers nothing. */
const PIN_PLACE =
	"absolute bottom-1 left-1 flex size-6 items-center justify-center";
const RowPin = lazyPart(
	() => import("./RowPin").then((m) => m.RowPin),
	(p: { thread: ThreadRow; className: string }) =>
		p.thread.pinnedAt ? (
			<span className={cn(p.className, "text-text-3 pointer-coarse:hidden")}>
				<Pin role="img" aria-label="Pinned" className="size-3" />
			</span>
		) : null,
	{ afterFirstContent: true },
);
const RenameField = lazyPart(
	() => import("./RenameField").then((m) => m.RenameField),
	null,
	{ now: true },
);
const RowCard = lazyPart(
	() => import("./RowCard").then((m) => m.RowCard),
	null,
	{ now: true },
);
const RowPeek = lazyPart(() => import("./RowPeek").then((m) => m.Peek), null, {
	now: true,
});
const RowAskPop = lazyPart(
	() => import("./RowAskPop").then((m) => m.RowAskPop),
	null,
	{
		now: true,
		// In the row itself: the card's own code may be what did not load.
		failed: (retry, p) => (
			<div className="relative z-10 pt-1" data-testid="row-ask-failed">
				<Problem
					text="The ask did not load."
					onRetry={retry}
					back={
						<Button variant="text" size="sm" onClick={p.onOpen}>
							Open to answer
						</Button>
					}
				/>
			</div>
		),
	},
);
/** A load that fails here says so when its card opens. */
const preloadCards = () => {
	for (const part of [RowCard, RowPeek, RowAskPop])
		part.preload(true).catch(() => {});
};

export interface ListRowProps {
	node: ListNode;
	now: number;
	/** The open thread's row. */
	on: boolean;
	/** The ask to answer here, the oldest of `askCount`. */
	entry?: RowAskEntry | undefined;
	/** The ask the thread waits on, also while the open thread answers it in its own box. */
	askId: string | null;
	/** What that ask is for, on the row itself. */
	asking?: string | null;
	askCount: number;
	/** Its answer card is open and stays until it is closed. */
	answering: boolean;
	onAnswering: (id: string, on: boolean) => void;
	/** Settled a moment ago: it keeps its place, marked, until the list may move. */
	leaving: boolean;
	stopRequestedAt?: number | undefined;
	onSettle?: ((t: ThreadRow) => void) | undefined;
}

/**
 * A row redraws only when what it shows changed: a feed or ask refresh redraws the list in
 * one synchronous pass, which took over a second on a slowed CPU with 50 rows (#1101 cat 1.8).
 */
function sameRow(a: ListRowProps, b: ListRowProps): boolean {
	for (const k of [
		"now",
		"on",
		"entry",
		"askId",
		"asking",
		"askCount",
		"answering",
		"leaving",
		"stopRequestedAt",
		"onSettle",
		"onAnswering",
	] as const)
		if (a[k] !== b[k]) return false;
	const x = a.node;
	const y = b.node;
	if (x === y) return true;
	return (
		x.thread === y.thread &&
		x.at === y.at &&
		// The status info is rebuilt each pass with nested parts (a limit, what it waits on).
		JSON.stringify(x.info) === JSON.stringify(y.info)
	);
}

/** The row's one time and the moment it counts from: elapsed while Working, a limit's reset, else its age. */
function rowTime(n: ListNode, now: number): { at: number; says: string } {
	const t = n.thread;
	const since = t.startedAt ? Date.parse(t.startedAt) : Number.NaN;
	if (n.info.status === "working" && !Number.isNaN(since))
		return {
			at: since,
			// One unit fits the time column.
			says: elapsedWord(Math.max(0, now - since)).split(" ")[0] ?? "",
		};
	if (n.info.status === "limited" && t.limit?.resetsAt)
		return {
			at: Date.parse(t.limit.resetsAt),
			says: relTime(t.limit.resetsAt, now),
		};
	return { at: n.at, says: ageWord(n.at, now) };
}

const isCut = (row: HTMLElement | null) => {
	const title = row?.querySelector<HTMLElement>("[data-list-row]");
	return !!title && title.scrollWidth > title.clientWidth;
};

function ListRowView({
	node,
	now,
	on,
	entry,
	askId,
	asking,
	askCount,
	answering,
	onAnswering,
	leaving,
	stopRequestedAt,
	onSettle,
}: ListRowProps) {
	const t = node.thread;
	const status = node.info.status;
	const unread = useContext(RowUnread)(t);
	const navigate = useNavigate();
	const phone = useMediaQuery(PHONE);
	const box = useRef<HTMLDivElement>(null);
	const [renaming, setRenaming] = useState(false);
	const [peek, setPeek] = useState(false);
	const rest = useRest(450);
	const needs = needsYouNow(t, node.info);
	const asks = !!entry || isAskStatus(status);
	// A stopped row's card holds its fix, so it opens and stays as an answer's does.
	const holds = !entry && needs && !isAskStatus(status);
	const pop = useRowPop(!!entry || holds);
	const askOpen = answering && !!entry;
	const askSeen = !!entry && (askOpen || pop.on);
	const fixSeen = holds && pop.on;
	const setAskOpen = (to: boolean) => onAnswering(node.id, to);
	const ask = useRowAsk(entry);
	// The row and the asks are read apart, so either may name a new ask first.
	const note = useAnswerNote(
		node.id,
		askId ?? t.waitingAsk?.askId ?? null,
		stopRequestedAt,
	);
	const title = rowTitle(node);
	// Just settled, it already wears the mark its section will show.
	const shows: ThreadStatus | "settled" =
		leaving && !asks ? "settled" : shownStatus(t, status);
	const quiet =
		shows === "working" && node.info.quietSince
			? infoReason(node.info, now)
			: null;
	const read =
		shows === "settled" ||
		(status === "done" && !unread) ||
		(rowSettled(t) && !asks && status !== "working");
	const by = t.startedBy && t.startedBy.via !== "agent" ? t.startedBy : null;
	const time = rowTime(node, now);
	const why = isWorkflowLive(t.status)
		? asks
			? "Answer it first"
			: "Stop the run first"
		: asks
			? "Answer it first"
			: undefined;
	const close = () => {
		rest.leave();
		pop.shut();
		setPeek(false);
		if (askOpen) setAskOpen(false);
	};
	const hover = (e: PointerEvent) => {
		if (e.pointerType !== "mouse" || !box.current) return;
		// The open thread's page says the rest, so its row opens a card only for a cut title.
		if (on && !isCut(box.current)) return;
		if (!on && (entry || holds)) pop.enter();
		else rest.enter(box.current);
	};
	const openCard = () => (entry ? setAskOpen(true) : setPeek(true));
	const pressCard = () => {
		rest.leave();
		openCard();
		// The card's keys are read from its row, as after Space on it.
		if (!phone)
			box.current?.querySelector<HTMLElement>("[data-list-row]")?.focus();
	};
	const asked = isAskStatus(status) ? (asking ?? t.waitingAsk?.title) : null;
	const onKey = (e: KeyboardEvent) => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const permission = entry?.ask.kind === "permission";
		const key = e.key.toLowerCase();
		const cardSeen = askSeen || (holds && (fixSeen || peek));
		if (key === "tab" && !e.shiftKey && cardSeen) {
			openCard();
			intoCard();
		} else if (key === " ") {
			rest.leave();
			if (entry) setAskOpen(!askOpen);
			else setPeek((o) => !o);
		} else if (key === "escape" && (peek || askOpen || fixSeen)) close();
		// The first Y or N only shows what it would answer.
		else if (permission && !askSeen && (key === "y" || key === "n"))
			setAskOpen(true);
		else if (key === "arrowdown" || key === "arrowup") {
			const rows = [
				...document.querySelectorAll<HTMLElement>("[data-row] [data-list-row]"),
			].filter((r) => r.getClientRects().length > 0);
			const at = rows.indexOf(e.target as HTMLElement);
			rows[at + (key === "arrowdown" ? 1 : -1)]?.focus();
		} else return;
		e.preventDefault();
	};
	if (renaming)
		return (
			<RenameField id={t.id} title={title} onDone={() => setRenaming(false)} />
		);
	const hold = {
		onPointerEnter: pop.enter,
		onPointerLeave: pop.leave,
	};
	const wash = on ? "--color-row-selected" : "--color-row-hover";
	const settle = onSettle && (() => onSettle(t));
	const mark = (
		<span className={cn("flex", read && "opacity-60 grayscale")}>
			<StatusMark status={shows} quiet={!!quiet} />
		</span>
	);
	return (
		<ThreadContextMenu
			thread={t}
			onRename={() => setRenaming(true)}
			{...(settle ? { onSettle: settle } : {})}
		>
			<div
				ref={box}
				data-testid="thread-row-wrap"
				data-row={node.id}
				data-read={read || undefined}
				// An open card keeps the list still (use-list-hold).
				data-card-open={askSeen || peek || fixSeen || undefined}
				onPointerEnter={(e) => {
					preloadCards();
					hover(e);
				}}
				onPointerLeave={() => {
					rest.leave();
					pop.leave();
				}}
				className={cn(
					"group/row relative flex min-w-0 scroll-mt-9 scroll-mb-20 touch:scroll-mt-12 touch:scroll-mb-25 flex-col gap-0.5 rounded-control py-2 pr-2 pl-2 hover:bg-row-hover",
					(askSeen || peek || fixSeen) && "bg-row-hover",
					askOpen && "ring-1 ring-accent ring-inset",
					on && "bg-row-selected hover:bg-row-selected",
				)}
			>
				<span className="flex min-w-0 items-center gap-1.5">
					{entry || (phone && holds) ? (
						// Pressing the mark opens what it waits for, on a phone also why it stopped; the title opens the thread.
						<button
							type="button"
							aria-label={`${statusWord(shows)}. Show why`}
							// A keyboard has Space on the row itself, so the mark adds no second stop.
							tabIndex={phone ? undefined : -1}
							onClick={pressCard}
							className="relative z-10 flex size-4 shrink-0 items-center justify-center outline-none after:absolute after:-inset-1.5 after:content-[''] touch:after:-inset-3.5 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-0! touch:min-w-0!"
							data-testid="row-why"
							{...fact("status")}
						>
							{mark}
						</button>
					) : (
						<Hint label={quiet ?? ""} when={!!quiet}>
							<span
								role="img"
								aria-label={quiet ?? statusWord(shows)}
								// The tip says what the row's card would, so only one of them shows.
								onPointerEnter={quiet ? rest.leave : undefined}
								onPointerLeave={quiet ? hover : undefined}
								className={cn(
									"flex size-4 shrink-0 items-center justify-center",
									quiet && "relative z-10",
								)}
								{...fact("status")}
							>
								{quiet ? (
									// Above the row's own link to take the pointer, so it opens the thread too.
									<Link
										{...threadLink(t)}
										aria-hidden
										tabIndex={-1}
										className="flex touch:min-h-0!"
									>
										{mark}
									</Link>
								) : (
									mark
								)}
							</span>
						</Hint>
					)}
					<Link
						{...threadLink(t)}
						onClick={(e) => {
							// A finger has no hover: a tap on a waiting row answers it, and its sheet opens the thread.
							const touch =
								(e.nativeEvent as globalThis.PointerEvent).pointerType ===
								"touch";
							if (entry && (phone || touch) && e.detail !== 0) {
								e.preventDefault();
								// The list this row is in closes on a pressed link, and its sheet would go with it.
								e.stopPropagation();
								openCard();
								return;
							}
							close();
							// A plain press ends the row's turn, so Y or N typed in the opened thread never answers its ask.
							if (
								e.button === 0 &&
								!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
							)
								e.currentTarget.blur();
						}}
						onKeyDown={onKey}
						onFocus={(e) => {
							preloadCards();
							if (
								box.current &&
								e.currentTarget.matches(":focus-visible") &&
								isCut(box.current)
							)
								rest.enter(box.current);
						}}
						onBlur={rest.leave}
						onContextMenu={close}
						aria-current={on ? "page" : undefined}
						aria-keyshortcuts={
							entry?.ask.kind === "permission" ? "Y N Space" : "Space"
						}
						dir="auto"
						className={cn(
							"min-w-0 flex-1 truncate outline-none after:absolute after:inset-0 after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-accent touch:min-h-0!",
							leaving
								? "text-text-3"
								: needs
									? "font-medium text-text-1"
									: on ||
											status === "failed" ||
											(unread && status !== "working")
										? "text-text-1"
										: status === "working"
											? "text-text-2"
											: "text-text-3",
						)}
						data-testid="thread-row"
						data-list-row
						data-id={t.id}
						// The slow-link census reads how stale the row is (#1181).
						data-activity={Date.parse(t.lastActivityAt)}
						data-state={shows}
						data-started-by={t.startedBy?.via}
						data-unread={unread || undefined}
						{...fact("title")}
					>
						{title}
					</Link>
					<time
						dateTime={time.at ? new Date(time.at).toISOString() : undefined}
						className="w-9 shrink-0 whitespace-nowrap text-right text-meta text-text-3 tabular-nums"
						data-testid="row-age"
						{...fact("activity")}
					>
						{now ? time.says : null}
					</time>
				</span>
				<span className="flex min-w-0 items-center gap-2 pl-[22px] text-meta text-text-3">
					<span
						className="flex min-w-0 flex-1 items-center gap-2"
						data-testid="row-place"
						{...fact("project")}
					>
						{t.projectName ? (
							<RowProjectMark t={t} named />
						) : (
							<MessageSquare
								aria-hidden
								className={cn(MARK_SIZE.row, "shrink-0")}
							/>
						)}
						<span className="min-w-0 truncate">
							{t.projectName?.split("/").pop() ?? "No project"}
						</span>
					</span>
					{note && (
						<span
							role="status"
							className="shrink-0 text-text-2"
							data-testid="row-ask-answered"
						>
							{note}
						</span>
					)}
					{by && (
						<span className="relative z-10 flex h-4 shrink-0 items-center">
							<StartedByMark by={by} />
						</span>
					)}
					<RowBadges t={t} />
				</span>
				{asked &&
					(entry ? (
						<Press
							dir="auto"
							tabIndex={-1}
							onClick={pressCard}
							className="relative z-10 ml-[22px] flex w-fit min-w-0 max-w-[calc(100%-22px)] text-left text-meta text-text-2 hover:text-text-1 touch:min-h-0!"
							data-testid="row-asks"
						>
							{/* The row's card shows it whole. */}
							<Text
								overflow="truncate"
								told
								className="pointer-coarse:whitespace-nowrap"
							>
								{asked}
							</Text>
						</Press>
					) : (
						<span
							dir="auto"
							className="flex min-w-0 pl-[22px] text-meta text-text-2"
							data-testid="row-asks"
						>
							<Text
								overflow="truncate"
								told
								className="pointer-coarse:whitespace-nowrap"
							>
								{asked}
							</Text>
						</span>
					))}
				{(t.pinnedAt || !rowSettled(t)) && (
					<RowPin thread={t} className={PIN_PLACE} />
				)}
				{t.pinnedAt && (
					// A finger pins from the row's menu; here the pin only shows.
					<span
						className={cn(PIN_PLACE, "hidden pointer-coarse:flex text-text-3")}
					>
						<Pin role="img" aria-label="Pinned" className="size-3" />
					</span>
				)}
				<span
					// Over the time alone, so nothing beside it moves or is cut.
					style={{
						background: `linear-gradient(var(${wash}), var(${wash})), var(--color-sidebar)`,
					}}
					className="pointer-events-none absolute top-px right-0 z-10 flex w-12 items-center justify-end rounded-control opacity-0 pointer-coarse:hidden group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 group-has-[[data-state=open]]/row:pointer-events-auto group-has-[[data-state=open]]/row:opacity-100 touch:[&_button]:min-h-0!"
					data-row-actions
				>
					{settle && !leaving && !rowSettled(t) && (
						<RowSettle id={t.id} why={why} onSettle={settle} />
					)}
					<ThreadMenu
						thread={t}
						where="row"
						onRename={() => setRenaming(true)}
						{...(settle ? { onSettle: settle } : {})}
					/>
				</span>
				{askSeen && entry && (
					<RowAskPop
						node={node}
						ask={ask}
						entry={entry}
						count={askCount}
						now={now}
						phone={phone}
						anchor={box}
						pinned={askOpen}
						hold={{
							...hold,
							onPointerDownCapture: () => !askOpen && setAskOpen(true),
						}}
						onOpen={() => void navigate(threadLink(t))}
						onClose={close}
					/>
				)}
				{!askSeen && (peek || fixSeen || (rest.at && !stageHeld())) && (
					<RowCard
						anchor={box}
						side={phone ? "bottom" : "right"}
						label={title}
						testId="row-rest-card"
						passive={!peek && !fixSeen}
						pinned={peek}
						onClose={close}
						{...(holds
							? {
									hold: { ...hold, onPointerDownCapture: () => setPeek(true) },
								}
							: {})}
					>
						<RowPeek node={node} now={now} titled={isCut(box.current)} />
					</RowCard>
				)}
			</div>
		</ThreadContextMenu>
	);
}

export const ListRow = memo(ListRowView, sameRow);
