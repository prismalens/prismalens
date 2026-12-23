// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Design experiment, not product code: the family list, box and sub-agent history on live data.
// localStorage `f2` picks it: "line", "plain" (no needs-you line), or unset for the list as it ships.
import { agentName, isWorkflowLive, type PrChecks, type PrTone, type PullRequest, type SubagentSummary, type ThreadLink, type ThreadLinks, type ThreadRow, type ThreadStatus } from "@prismalens/contracts";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { ShieldOff, Split, Unplug, ArrowDown, ArrowDownWideNarrow, ArrowLeft, ArrowUp, Bot, CircleCheck, Ellipsis, SquarePen, CalendarClock, Gauge, Layers, ChevronDown, ChevronRight, FolderInput, Folders, Pencil, Ungroup, FileDiff, FolderGit2, FolderOpen, GitBranch, GitPullRequest, ListTree, MessageSquare, Pin, Search, X } from "lucide-react";
import { createPortal } from "react-dom";
import { type CSSProperties, createContext, Fragment, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { linkStates } from "@/components/investigation/transcript/link-states";
import { Row as CardRow } from "@/components/kit/DetailsCard";
import type { DetailsRow } from "@/components/kit/details";
import { StartedByMark } from "@/components/kit/MarkBadges";
import { markLook } from "@/components/kit/marks";
import { Status, type StatusKind, statusWord } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { type RowAskEntry, type RowAskState, useRowAsk } from "@/components/shell/RowAsk";
import { RowAsk } from "@/components/shell/RowAskCard";
import { MERGE_WORD, REVIEW_WORD } from "@/components/thread/panel/PullRequests";
import type { GitAction } from "@/components/thread/panel/git-action";
import { prLabel } from "@/components/shell/RowBadges";
import { RowCard } from "@/components/shell/RowCard";
import { RowProjectIcons, useRest } from "@/components/shell/RowLines";
import { RowSettle } from "@/components/shell/RowSettle";
import { sidebarSettle } from "@/design/f2-settle";
import { bringBack } from "@/hooks/use-settle-undo";
import { ThreadContextMenu, ThreadMenu } from "@/components/shell/ThreadMenu";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { StatusMark } from "@/components/shell/ThreadTree";
import { PR_TONE_WORD } from "@/components/thread/panel/PullRequests";
import { useCancelInvestigation } from "@/lib/api/hooks/use-investigations-orpc";
import { type Band, type TreeRow, treeRows, type Worst } from "@/lib/family-tree";
import { type ListNode, type ThreadListModel } from "@/lib/thread-list";
import { ageWord, elapsedWord, needsYouNow, rowSettled, shownStatus, statusOf, waitingLine } from "@/lib/thread-status";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { type CollisionDetection, DndContext, DragOverlay, type Modifier, MouseSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";
import { Blocks, useBoxPrefs } from "./f2-box";
import MoveDialog, { useMove } from "./f2-move";
import { headAt, landOn, listNotice, rowAt } from "./f2-notice";
import { useListSearch } from "./f2-search";
import { useOpenSearch } from "@/components/shell/SearchHost";
import * as Pop from "@radix-ui/react-popover";
import { SURFACE } from "@/components/kit/Popover";
import { colorOf, GroupEdit, GroupIcon } from "./f2-group";
import { addGroup, besideGroup, groupOf, groupsNow, joinStarted, orderGroup, pathOf, rankThreads, removeGroup, seedGroups, startIn, useGroups } from "./f2-place";
import { ContextMenu, Menu, type MenuEntry } from "@/components/kit/Menu";
import { causeOf } from "@/components/home/needs-cause";
import { useNeedsCtx } from "@/components/home/use-needs-ctx";
import { entryOf } from "@/components/kit/registry";
import { fixActionId } from "@/components/kit/Status";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { threadMenuMutations, useSettleThread } from "@/lib/api/hooks/use-threads-orpc";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { copyText } from "@/lib/clipboard";
import { orpc } from "@/lib/api/orpc-client";
import { useInvestigation } from "@/lib/api/hooks/use-investigations-orpc";
import { useUsageLimits } from "@/lib/api/hooks/use-usage-orpc";
import { percentLeft, warnHint, windowLabel } from "@/components/usage/usage-math";
import { meterPercent, tokenCount } from "@/components/thread/session/session-words";
import type { SubagentCtx } from "@/components/thread/subagent.actions";
import { openContextMeter } from "@/lib/context-meter";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import { usageWindowState } from "@prismalens/contracts";
import { getErrorMessage } from "@/lib/get-error-message";

export const f2Mode = (): "line" | "plain" | null => {
	const v = typeof localStorage === "undefined" ? null : localStorage.getItem("f2");
	return v === "line" || v === "plain" ? v : null;
};

const STEP = 14;
const stepOf = (d: number) => Math.min(d, 4) * STEP;
const starterOf = (n: ListNode) => (n.thread.startedBy?.via === "agent" ? n.thread.startedBy.id : null);
const needs = (n: ListNode) => needsYouNow(n.thread, n.info);
const bandOf = (n: ListNode): Band =>
	asksNow(n) ? "needs" : n.info.status === "failed" || needs(n) ? "failed" : n.info.status === "working" ? "working" : n.thread.unseen ? "unread" : "rest";
/** An agent waits on an answer now; a failure wants a look, and says so in red. */
const asksNow = (n: ListNode) => ["question", "approval"].includes(n.info.status);
const AMBER = "bg-[oklch(0.972_0.028_88)] dark:bg-warn/8";
const BELOW: Record<Worst, ThreadStatus> = { needs: "question", failed: "failed", unread: "done", working: "working" };

/** A total wears its rows' own mark: the group's usual one if any row has it, else the first row's. */
const oneMark = (usual: ThreadStatus, of: readonly ListNode[]) =>
	of.length === 0 || of.some((n) => n.info.status === usual) ? usual : (of[0] as ListNode).info.status;

/** One icon per state: a finished thread is always the tick, bright until it is read. */
const Mark = ({ status, read }: { status: ThreadStatus | "settled"; read: boolean }) => (
	<span className={cn("flex", read && "opacity-45 grayscale")}><StatusMark status={status} /></span>
);

const BANDS: readonly Band[] = ["needs", "failed", "unread", "working", "rest"];
const FRESH = 86_400_000;
const fresh = (at: string | null | undefined) => Date.now() - Date.parse(at ?? "") < FRESH;
/** An ask, or a failure; reading a failure does not fix it, so it counts until it is settled or a day old. */
const wantsYou = (n: ListNode, settled: boolean) =>
	settled ? asksNow(n) : needs(n) || (n.info.status === "failed" && fresh(n.thread.lastActivityAt));
/** What the bar, the phone's badge and the rail all count, questions first. */
function useWanted() {
	const { model } = useThreadListModel();
	const settled = new Set(model.settled);
	return [...model.needs, ...model.pinned, ...model.active, ...model.settled]
		.filter((n) => wantsYou(n, settled.has(n)))
		.sort((a, b) => Number(asksNow(b)) - Number(asksNow(a)) || b.at - a.at);
}
export function useWantCounts() {
	const want = useWanted();
	const answer = want.filter(asksNow).length;
	return { answer, look: want.length - answer };
}
/** Bold is for what wants the person; unread is bright, read is grey. */
const tone = (n: ListNode) =>
	needs(n) ? "font-medium text-text-1" : n.info.status === "failed" || (n.thread.unseen && n.info.status !== "working") ? "text-text-1" : n.info.status === "working" ? "text-text-2" : "text-text-3";

const beat = () => Math.floor(Date.now() / 30_000) * 30_000;
let clockNow = beat();
/** One clock for every surface, so a thread shows one age wherever it is drawn. */
const useClock = () =>
	useSyncExternalStore(
		(tell) => {
			const id = setInterval(() => {
				clockNow = beat();
				tell();
			}, 5_000);
			return () => clearInterval(id);
		},
		() => clockNow,
		() => clockNow,
	);
const timeOf = (n: ListNode, now: number) =>
	n.info.status === "working" && n.thread.startedAt
		? elapsedWord(Math.max(0, now - Date.parse(n.thread.startedAt))).split(" ")[0]
		: ageWord(n.at, now);
/** The line a waiting row adds: the question, or why it stopped. */
const newsOf = (n: ListNode) =>
	wantsYou(n, false)
		? (n.thread.waitingAsk?.title ?? (n.info.status === "failed" ? (n.thread.error ?? (n.thread.pr?.tone === "failing" ? prNews(n.thread.pr) : null)) : null) ?? n.thread.latestText)
		: null;

const Under = ({ status, word, count }: { status?: ThreadStatus | undefined; word?: string | undefined; count?: number | undefined }) => {
	const says = `Under it: ${[count && `${count} open`, word].filter(Boolean).join(", ")}`;
	return (
	<span role="img" aria-label={says} title={says} className="flex items-center gap-0.5 text-text-3 tabular-nums">
		<ListTree aria-hidden className="size-3" />
		{count}
		{status && <StatusMark status={status} />}
	</span>
	);
};

function Rails({ depth, last, tall }: { depth: number; last: readonly boolean[]; tall: boolean }) {
	const line = "pointer-events-none absolute border-(--rail,color-mix(in_oklab,var(--color-text-3)_45%,transparent))!";
	return Array.from({ length: depth }, (_, i) => {
		const left = stepOf(i) + 14;
		return (
			// biome-ignore lint/suspicious/noArrayIndexKey: a rail per level, fixed by depth
			<span key={i} aria-hidden>
				{!last[i + 1] && <span className={cn(line, "top-0 bottom-0 border-l")} style={{ left }} />}
				{i === depth - 1 && <span className={cn(line, "top-0 h-[17px] w-2 border-b", last[i + 1] && "rounded-bl-[5px] border-l", tall && "touch:h-6")} style={{ left }} />}
			</span>
		);
	});
}

const Fold = ({ open, label, onClick, low = false }: { /** Its row has no padding of its own. */ low?: boolean; open: boolean; label: string; onClick: () => void }) => (
	<button
		type="button"
		aria-expanded={open}
		aria-label={label}
		title={label}
		onClick={onClick}
		className={cn("relative z-10 -my-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-row-hover hover:text-text-1 touch:-my-3 touch:h-11 touch:w-9", low && "mt-0.5 touch:-mt-1.5")}
	>
		<ChevronRight aria-hidden className={cn("size-3.5", open && "rotate-90")} />
	</button>
);

const LINE = "-mx-1.5 -my-1 flex h-7 items-center gap-1.5 rounded-control px-1.5 text-left text-meta outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-11";
/** What the row leaves out. The line that needs the person comes first. */
function FCard({ shows, n, cut, waiting, under, from, fix = false, onGo, onMore }: { /** The row's own state, so the two never differ. */ shows: ThreadStatus | "settled"; onGo: (n: ListNode) => void; /** Opens the family in the list. */ onMore: () => void; /** Its failure can be acted on here. */ fix?: boolean;  from?: string | null | undefined; cut: boolean; n: ListNode; waiting: readonly ListNode[]; under: readonly ListNode[] }) {
	const calm = under.filter((u) => !waiting.includes(u));
	const fresh = calm.filter((u) => bandOf(u) === "unread").length;
	const states = new Map<string, number>();
	for (const u of calm) { const w = statusWord(shownStatus(u.thread, u.info.status)); states.set(w, (states.get(w) ?? 0) + 1); }
	// Requests first, yet a failure always keeps a line; the rest are counted by state.
	const asks = waiting.filter(asksNow);
	const broke = waiting.filter((w) => !asksNow(w));
	const shown = [...asks.slice(0, Math.max(3, 4 - broke.length)), ...broke].slice(0, 4);
	const left = ([["question", asks], ["failed", broke]] as const).map(([s, of]) => { const rest = of.filter((w) => !shown.includes(w)); return [oneMark(s, rest), rest.length] as const; }).filter(([, c]) => c > 0);
	const t = n.thread;
	const open = (t.pr?.stack ?? (t.pr ? [{ number: t.pr.number, tone: t.pr.tone, title: t.pr.title ?? null }] : [])).filter((p) => p.tone !== "merged" && p.tone !== "closed");
	const prSays = t.pr && prNews(t.pr);
	const said = newsOf(n) ?? t.error;
	const why = said !== prSays && said;
	const merged = (t.pr?.count ?? (t.pr ? 1 : 0)) - open.length;
	return (
		<div className="flex flex-col gap-2 text-body">
			{cut && <p className="font-medium text-text-1">{t.title ?? "New thread"}</p>}
			{from && <p className="text-meta text-text-2">Started by {from}</p>}
			{shown.map((w) => (
				<button key={w.id} type="button" aria-label={`Go to ${w.thread.title}: ${statusWord(w.info.status)}`} onClick={() => onGo(w)} className={LINE}>
					<StatusMark status={w.info.status} />
					<span className="min-w-0 flex-1 truncate text-text-1">{w.thread.title}</span>
				</button>
			))}
			{left.length > 0 && <button type="button" onClick={onMore} className={cn(LINE, "text-text-2 tabular-nums")}>{left.map(([s, c]) => <span key={s} className="flex items-center gap-1.5"><StatusMark status={s} />{c} more</span>)}</button>}
			{calm.length > 0 && <p className="text-meta text-text-2">{[...[...states].map(([w, c]) => `${c} ${w}`), fresh > 0 && `${fresh} unread`].filter(Boolean).join(" · ")}</p>}
			<p className="flex items-center gap-1.5 text-meta text-text-2">
				<StatusMark status={shows} />
				<span className="flex-1">{statusWord(shows)}</span>
				{fix && <KinFix n={n} />}
			</p>
			{why && <p dir="auto" className="line-clamp-4 text-body text-text-1">{why}</p>}
			{t.latestText && t.latestText !== said && !onlyPr(t) && <p dir="auto" className="line-clamp-3 text-meta text-text-2">{t.latestText}</p>}
			{open.map((p) => (
				<p key={p.number} className="flex min-w-0 items-center gap-1.5 text-meta">
					{/* The words above already name it: the mark alone ties its news to them. */}
					{t.latestText?.includes(`#${p.number}`) && !onlyPr(t) ? <PrMark tone={p.tone} /> : <PrChip pr={{ ...p, count: 1 } as NonNullable<ThreadRow["pr"]>} />}
					<span className="min-w-0 truncate text-text-2">{(p.number === t.pr?.number && prSays) || (p.title !== t.title && p.title)}</span>
				</p>
			))}
			<p className="flex min-w-0 items-center gap-1.5 text-meta text-text-3">
				{t.harness && <AgentMark id={t.harness} className="size-3.5 shrink-0 self-start" />}
				<span className="min-w-0 [overflow-wrap:anywhere]">{[t.model ?? (t.harness && agentName(t.harness)), t.branch, merged > 0 && `${merged} merged`].filter(Boolean).join(" · ")}</span>
			</p>
		</div>
	);
}

/** Last words that only name the PR its line already shows. */
const onlyPr = (t: ThreadRow) => !!t.pr && new RegExp(`^(opened|created) (a )?(pr|pull request) #${t.pr.number}\\.?$`, "i").test(t.latestText?.trim() ?? "");

const subFacts: Record<string, { model?: string; result?: string }> = {};
export const subWhy = (id: string) => subFacts[id]?.result;
let factsAsked: Promise<unknown> | null = null;
/** Stands in for the model and result the server does not send yet. */
function useSubFacts() {
	const [, ready] = useState(false);
	useEffect(() => {
		factsAsked ??= fetch("/f2-subs.json").then((r) => r.json()).then((j) => Object.assign(subFacts, j));
		void factsAsked.then(() => ready(true), () => {});
	}, []);
	return subFacts;
}

const isCut = (el: HTMLElement | null) => {
	const t = el?.querySelector<HTMLElement>("[data-list-row],[data-cut]");
	return !!t && t.scrollWidth > t.clientWidth;
};
const isWhyCut = (el: HTMLElement | null) => {
	const t = el?.querySelector<HTMLElement>("[data-why]");
	return !t || t.scrollWidth > t.clientWidth || t.scrollHeight > t.clientHeight;
};
/** A request open anywhere holds the stage: no resting card beside it. */
const askShown = () => !!document.querySelector("[data-testid=row-ask-card],[role=menu]");
/** What a PR wants said about it; null when its colour says it all. */
const prNews = (pr: { tone: PrTone; checks?: PrChecks | null | undefined }) => {
	const failed = pr.checks?.failed ?? 0;
	if (pr.tone === "failing") return failed ? `${failed} ${failed === 1 ? "check" : "checks"} failing` : "Failing";
	if (pr.tone === "attention") return "Needs attention";
	if (pr.tone === "merged" || pr.tone === "closed" || pr.tone === "draft") return PR_TONE_WORD[pr.tone];
	return pr.checks?.pending ? "Checks running" : null;
};

/** A PR's one colour, wherever it shows. */
export const prTint = (tone: PrTone) =>
	tone === "open" || tone === "ready" ? "text-ok" : tone === "merged" || tone === "closed" || tone === "draft" ? "text-text-3" : markLook("changeRequest", tone).className;
export function PrMark({ tone, className }: { tone: PrTone; className?: string }) {
	const { icon: Icon } = markLook("changeRequest", tone);
	return (
		<span className={cn("flex shrink-0 items-center", prTint(tone), className)}>
			<Icon aria-hidden className="size-3.5" />
		</span>
	);
}
/** Its icon and number together, on a row. */
function PrChip({ pr, brief = false }: { /** Its mark alone, where the starter needs the room. */ brief?: boolean; pr: NonNullable<ThreadRow["pr"]> }) {
	const { icon: Icon } = markLook("changeRequest", pr.tone);
	return (
		<span role="img" aria-label={prLabel(pr)} className={cn("flex shrink-0 items-center gap-0.5 text-meta tabular-nums", prTint(pr.tone))}>
			<Icon aria-hidden className="size-3" />{!brief && `#${pr.number}`}
		</span>
	);
}

const Agent = ({ t }: { t: ThreadRow }) =>
	t.harness ? (
		<span role="img" aria-label={agentName(t.harness)} className="flex size-3.5 shrink-0 items-center justify-center overflow-hidden opacity-80">
			<AgentMark id={t.harness} className="size-3.5" />
		</span>
	) : null;

const AskBody = ({ t, ask, entry, count, now, open }: { t: ThreadRow; ask: RowAskState; entry: RowAskEntry; count: number; now: number; open: () => void }) => (
	<>
		<p className="flex items-center gap-1.5 pb-1.5 text-meta text-text-2">
			<StatusMark status={ask.ask?.kind === "question" ? "question" : "approval"} />
			<span className="min-w-0 truncate">
				{t.title}
				{t.projectName && <span className="text-text-3"> · {t.projectName}</span>}
			</span>
		</p>
		<RowAsk state={ask} ended={entry.ended} accessLevel={entry.accessLevel} now={now} count={count} openHref={open} why={t.latestText ?? null} />
	</>
);

/** Tab from a row goes into the request it opened. */
const intoCard = () => document.querySelector<HTMLElement>(":is([data-testid=row-ask-card],[data-testid=row-rest-card]) :is(button,input,textarea,a):not([aria-label=Close])")?.focus();

/** An open card's keys work wherever focus is: Y and N on an approval, 1 to 9 on a question. */
function useAskKeys(open: boolean, ask: RowAskState) {
	const now = useRef(ask);
	now.current = ask;
	useEffect(() => {
		if (!open) return;
		const on = (e: globalThis.KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("input,textarea,[contenteditable=true]")) return;
			const k = e.key.toLowerCase();
			const permission = now.current.ask?.kind === "permission";
			if (permission && k === "y") now.current.approve();
			else if (permission && k === "n") now.current.decline();
			else if (!permission && /^[1-9]$/.test(k)) now.current.pick(Number(k));
			else if (k === "enter" && !now.current.single && now.current.picked.length) now.current.submit();
			else return;
			e.preventDefault();
			e.stopPropagation();
		};
		window.addEventListener("keydown", on, true);
		return () => window.removeEventListener("keydown", on, true);
	}, [open]);
}

/**
 * A request opens beside its row once the pointer rests there, and stays while the pointer is on
 * either. The row itself never changes shape for it.
 */
function usePop(live: boolean) {
	const [on, set] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const later = (to: boolean, ms: number) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => (to && askShown() ? undefined : set(to)), ms);
	};
	const shut = () => {
		clearTimeout(timer.current);
		set(false);
	};
	useEffect(() => () => clearTimeout(timer.current), []);
	const open = on && live;
	useEffect(() => {
		if (!open) return;
		const away = (e: Event) => {
			if (!(e.target as Element).closest?.("[data-testid=row-ask-card],[data-testid=row-rest-card]")) set(false);
		};
		document.addEventListener("scroll", away, { capture: true, passive: true });
		return () => document.removeEventListener("scroll", away, { capture: true });
	}, [open]);
	return { on: open, enter: () => (open ? clearTimeout(timer.current) : later(true, 350)), leave: () => later(false, 300), shut };
}
/** A press that lands as the card appears was meant for what was there before. */
const Armed = ({ children }: { children: ReactNode }) => {
	const since = useRef(Date.now());
	return (
		<div onClickCapture={(e) => { if (Date.now() - since.current < 400) { e.stopPropagation(); e.preventDefault(); } }}>{children}</div>
	);
};

/** On a phone a request is one sheet at the foot, wherever it was opened. */
const AskSheet = ({ onClose, children }: { onClose: () => void; children: ReactNode }) => (
	<div role="dialog" aria-label="Waiting ask" data-testid="row-ask-card" className="floating pointer-events-auto fixed inset-x-2 bottom-2 z-50 max-h-[70dvh] overflow-y-auto rounded-pool p-3">
		<button type="button" aria-label="Close" onClick={onClose} className="float-right -mt-3 -mr-3 flex size-11 items-center justify-center text-text-3">
			<X aria-hidden className="size-4" />
		</button>
		{children}
	</div>
);

/**
 * One thread. The left slot is its one status: empty once finished and read. A nested row
 * says only what differs from its starter; a row that waits on the person gets a second line.
 */
function FRow({
	r,
	last,
	now,
	on,
	parent,
	from,
	under,
	above,
	time,
	entry,
	askCount,
	answering,
	onAnswering,
	onAnswered,
	onFlip,
	onGo,
	onSettle,
	leaving,
	drag,
	lands,
	dim,
}: {
	/** Not a match itself: it stands here for one under it. */
	dim: boolean;
	/** The drag under way, as this row sees it. */
	drag: "from" | "over" | "on" | null;
	/** Where the held row would land beside this one. */
	lands?: "before" | "after" | null;
	/** Settled a moment ago: it keeps its place until the pointer leaves the list. */
	leaving: boolean;
	r: TreeRow<ListNode>;
	last: readonly boolean[];
	now: number;
	on: boolean;
	parent: ListNode | undefined;
	/** Its starter's title, when it stands apart from it. */
	from?: string | null | undefined;
	under: readonly ListNode[];
	/** Threads it started that stand under Pinned while its family is open here. */
	above: readonly ListNode[];
	time: string | undefined;
	entry: RowAskEntry | undefined;
	askCount: number;
	/** Next opened this row's request in place. */
	answering: boolean;
	onAnswering: (on: boolean) => void;
	onAnswered: () => void;
	onFlip: () => void;
	onGo: (n: ListNode) => void;
	onSettle: ((t: ThreadRow) => void) | undefined;
}) {
	const n = r.item;
	const t = n.thread;
	const icons = useContext(RowProjectIcons);
	const box = useRef<HTMLDivElement>(null);
	const grab = useDraggable({ id: n.id });
	const land = useDroppable({ id: n.id });
	const rest = useRest(450);
	const askOpen = answering && !!entry;
	// A failure's card holds its fix, so it opens and stays as a request's does.
	const fixable = !entry && !asksNow(n) && wantsYou(n, false);
	const waiting = under.filter((u) => wantsYou(u, false));
	// So does the card that lists what waits under it: its lines open those threads.
	const holds = !entry && (fixable || waiting.length > 0);
	const pop = usePop(!!entry || holds);
	const askSeen = !!entry && (askOpen || pop.on);
	const fixSeen = holds && pop.on;
	const setAskOpen = (to: boolean | ((o: boolean) => boolean)) => onAnswering(typeof to === "function" ? to(askOpen) : to);
	const [peek, setPeek] = useState(false);
	const bare = useRowAsk(entry);
	const then = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A) => { if (askOpen) onAnswered(); return f(...a); };
	const ask = { ...bare, approve: then(bare.approve), always: then(bare.always), decline: then(bare.decline), pick: (n: number) => { const took = bare.pick(n); if (askOpen && took && bare.single) onAnswered(); return took; }, submit: then(bare.submit), write: then(bare.write) };
	useAskKeys(askSeen, ask);
	const navigate = useNavigate();
	const phone = useMediaQuery(PHONE);
	const status = n.info.status;
	// Just settled, it already wears the mark its group will show.
	const shows = leaving && !askCount && !asksNow(n) ? "settled" : shownStatus(t, status);
	const quiet = shows === "settled" || (status === "done" && !t.unseen) || (rowSettled(t) && !asksNow(n) && status !== "working");
	const icon = t.repositoryId ? icons.get(t.repositoryId) : undefined;
	const by = t.startedBy && t.startedBy.via !== "agent" ? t.startedBy : null;
	// Two fixed places, so counts and marks stand in columns: who waits, then the worst of the rest.
	const asked = under.find((u) => bandOf(u) === "needs");
	const worst = under.find((u) => bandOf(u) === "failed") ?? (asked ? undefined : (["unread", "working"] as const).map((b) => under.find((u) => bandOf(u) === b)).find(Boolean));
	// A merged PR is history: the card has it.
	const pr = t.pr && t.pr.tone !== "merged" && t.pr.tone !== "closed" && <PrChip pr={t.pr} brief={!!from} />;
	const agent = <Agent t={t} />;
	const settle = onSettle && !leaving && !rowSettled(t);
	const unsettled = isWorkflowLive(t.status) && !askCount ? "Stop the run first" : askCount || asksNow(n) ? "Answer it first" : undefined;
	const close = () => {
		rest.leave();
		pop.shut();
		setPeek(false);
		if (askOpen) setAskOpen(false);
	};
	const onKey = (e: KeyboardEvent) => {
		if (!(e.target as Element).matches("[data-list-row]") || e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === "Tab" && !e.shiftKey && (askSeen || (holds && (fixSeen || peek)))) {
			if (askSeen) setAskOpen(true);
			else setPeek(true);
			intoCard();
		} else if (e.key === " ") {
			rest.leave();
			if (entry) setAskOpen((o) => !o);
			else setPeek((o) => !o);
		} else if (e.key === "Escape" && (peek || askOpen || fixSeen)) close();
		else if (e.key === "ArrowRight" && r.hasChildren && !r.open) onFlip();
		else if (e.key === "ArrowLeft" && r.open) onFlip();
		// The first Y or N only shows what it would answer.
		else if (entry?.ask.kind === "permission" && !askOpen && /^[yn]$/i.test(e.key)) setAskOpen(true);
		else if (entry && e.key.toLowerCase() === "y") ask.approve();
		else if (entry?.ask.kind === "permission" && e.key.toLowerCase() === "n") ask.decline();
		else if (askOpen && /^[1-9]$/.test(e.key)) ask.pick(Number(e.key));
		else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			const rows = [...document.querySelectorAll<HTMLElement>("[data-f2] [data-list-row]")];
			rows[rows.indexOf(e.target as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
		}
		else return;
		e.preventDefault();
	};
	const pick = "relative top-[3px] flex h-6 items-center pb-1.5 touch:top-0 touch:pb-0 rounded-control px-0.5 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-9 touch:min-h-0! touch:min-w-8! after:content-none";
	const to = (u: ListNode) => (
		<button key={u.id} type="button" aria-label={`Go to ${u.thread.title}: ${statusWord(u.info.status)}`} title={`${u.thread.title}: ${statusWord(u.info.status)}`} data-go="" onClick={() => onGo(u)} className={cn(pick, "min-w-6 justify-center")}>
			<StatusMark status={u.info.status} />
		</button>
	);
	const summary = under.length > 0 && (
		<span className="relative z-10 -my-1 flex shrink-0 items-center text-text-3 tabular-nums touch:-my-2.5">
			<button type="button" aria-label={`Open the ${many(under.length, "thread")} under it`} title={`Open the ${many(under.length, "thread")} under it`} onClick={onFlip} className={cn(pick, "min-w-6 gap-1 px-1")}>
				<ListTree aria-hidden className="size-3" />
				{under.length}
			</button>
			{asked ? to(asked) : <span className="w-6 touch:w-8" />}
			{worst ? to(worst) : <span className="w-6 touch:w-8" />}
		</span>
	);
	return (
		<ThreadContextMenu thread={t} {...(onSettle ? { onSettle: () => onSettle(t) } : {})}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the row's keys act on the focused link inside. */}
			<div
				ref={(el) => { box.current = el; grab.setNodeRef(el); land.setNodeRef(el); }}
				// A card drawn from this row is not part of it, and its buttons press, not drag.
				onMouseDown={(e) => { const at = e.target as HTMLElement; if (box.current?.contains(at) && !at.closest("button")) grab.listeners?.onMouseDown?.(e); }}
				data-drag={drag ?? undefined}
				data-f2={n.id}
				data-card-open={askSeen || peek || fixSeen || undefined}
				onKeyDown={onKey}
				onPointerEnter={(e) => e.pointerType === "mouse" && !drag && !on && box.current && (entry || holds ? pop.enter() : rest.enter(box.current))}
				onPointerLeave={() => { rest.leave(); pop.leave(); }}
				onContextMenu={() => { rest.leave(); pop.shut(); onAnswering(false); }}
				className={cn("group/f2 relative flex min-w-0 scroll-mt-20 has-[[data-list-row]:focus-visible]:z-[16] scroll-mb-14 items-start rounded-control py-1.5 pr-2 hover:bg-row-hover", "touch:py-2", (askSeen || peek || fixSeen) && "bg-row-hover", askOpen && "ring-1 ring-accent ring-inset", on && "bg-row-selected hover:bg-row-selected", drag === "from" && "opacity-40", drag === "over" && "bg-accent/12! ring-2 ring-accent ring-inset")}
				style={{ paddingLeft: stepOf(r.depth) }}
			>
				{r.depth > 0 && <Rails depth={r.depth} last={last} tall={false} />}
				{lands && <span aria-hidden data-lands={lands} className={cn("pointer-events-none absolute right-1 left-4 z-10 h-0.5 rounded-full bg-accent", lands === "before" ? "-top-px" : "-bottom-px")} />}
				{r.hasChildren ? (
					<Fold open={r.open} label={`${r.open ? "Close" : "Open"} threads started by ${t.title ?? "this thread"}`} onClick={onFlip} />
				) : (
					<span className="w-2 shrink-0" />
				)}
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex min-w-0 items-center gap-1.5">
						{phone && (entry || holds) ? (
							// A finger has no hover: pressing the mark opens what it waits for, or why it stopped and its fix.
							<button type="button" aria-label={`${statusWord(shows)}. Show why`} onClick={() => { if (entry) setAskOpen(true); else setPeek(true); }} className="relative z-10 flex size-4 shrink-0 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-accent touch:min-h-0! touch:min-w-0! after:absolute after:-inset-3.5 after:content-['']">
								<Mark status={shows} read={quiet} />
							</button>
						) : (
							<span role="img" aria-label={statusWord(shows)} className="flex size-4 shrink-0 items-center justify-center">
								<Mark status={shows} read={quiet} />
							</span>
						)}
						<Link
							to="/threads/$id"
							params={{ id: n.id }}
							onClick={close}
							data-list-row
							data-hit={!dim || undefined}
							data-id={n.id}
							data-testid="thread-row"
							aria-current={on ? "page" : undefined}
							data-leaving={leaving || undefined}
							aria-keyshortcuts={entry ? "Y N Space" : "Space"}
							dir="auto"
							className={cn("min-w-0 flex-1 truncate outline-none touch:min-h-0! after:absolute after:inset-0 after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-accent", leaving || dim ? "text-text-3" : waiting.length ? "font-medium text-text-1" : on ? cn(tone(n), "text-text-1") : under.some((u) => bandOf(u) === "unread") ? cn(tone(n), "text-text-1") : tone(n))}
						>
							{t.title ?? "New thread"}
						</Link>
						{t.pinnedAt && <Pin role="img" aria-label="Pinned" className="size-3 shrink-0 text-text-3" />}
						<span className="w-9 shrink-0 text-right text-meta text-text-3 tabular-nums">{time}</span>
						<span
							// Over the time alone, so nothing beside it moves or is cut.
							style={{ background: `linear-gradient(var(${on ? "--color-row-selected" : "--color-row-hover"}), var(${on ? "--color-row-selected" : "--color-row-hover"})), var(--color-sidebar)` }}
							className="pointer-events-none absolute top-px right-0 z-10 flex w-12 pointer-coarse:hidden group-data-[drag]/f2:hidden touch:[&_button]:min-h-0! items-center justify-end rounded-control opacity-0 group-hover/f2:pointer-events-auto group-hover/f2:opacity-100 group-has-[:focus-visible]/f2:pointer-events-auto group-has-[:focus-visible]/f2:opacity-100 group-has-[[data-state=open]]/f2:pointer-events-auto group-has-[[data-state=open]]/f2:opacity-100"
						>
							{settle && <RowSettle id={t.id} why={unsettled} onSettle={() => onSettle(t)} />}
							<ThreadMenu thread={t} where="row" {...(onSettle ? { onSettle: () => onSettle(t) } : {})} />
						</span>
					</span>
						<span className="flex min-w-0 items-center gap-2 pl-[22px] text-meta text-text-3">
							{t.projectName ? <ProjectMark name={t.projectName} iconUrl={icon ?? null} images size="xs" /> : <span className="flex size-4 shrink-0 items-center justify-center"><MessageSquare aria-hidden className="size-3.5" /></span>}
							<span className={cn("min-w-0 truncate", from ? "max-w-[45%]" : "flex-1")}>
								{[t.projectName?.split("/").pop() ?? "No project", null].filter(Boolean).join(" · ")}
							</span>
							{from && <span title={`Started by ${from}`} className="-ml-1 min-w-0 flex-1 truncate">↳ {from}</span>}
							{by && (
								<span className="relative z-10 flex h-4 shrink-0 items-center">
									<StartedByMark by={by} />
								</span>
							)}
							{pr}
							{above.length > 0 && (
								<button type="button" data-go="" onClick={() => onGo(above[0] as ListNode)} aria-label={`${many(above.length, "thread")} under it, pinned above`} title={`${many(above.length, "thread")} under it, pinned above`} className={cn(pick, "z-10 -my-1 min-w-6 gap-1 px-1 tabular-nums touch:-my-2.5")}>
									<Pin aria-hidden className="size-3" />
									{above.length}
								</button>
							)}
							{summary}
							{agent}
						</span>
				</div>
				{!drag && askSeen && entry && (phone ? (
					<AskSheet onClose={close}>
						<AskBody t={t} ask={ask} entry={entry} count={askCount} now={now} open={() => void navigate({ to: "/threads/$id", params: { id: n.id } })} />
					</AskSheet>
				) : (
					<RowCard anchor={box} side="right" label="Waiting ask" testId="row-ask-card" onClose={close} hold={{ onPointerEnter: pop.enter, onPointerLeave: pop.leave, onPointerDownCapture: () => !askOpen && setAskOpen(true) }}>
						<Armed><AskBody t={t} ask={ask} entry={entry} count={askCount} now={now} open={() => void navigate({ to: "/threads/$id", params: { id: n.id } })} /></Armed>
					</RowCard>
				))}
				{!drag && !askSeen && (peek || fixSeen || (rest.at && !askShown())) && (
					<RowCard anchor={box} side={phone ? "bottom" : "right"} label={t.title ?? "Thread"} testId="row-rest-card" passive={!peek && !fixSeen} onClose={close} hold={holds ? { onPointerEnter: pop.enter, onPointerLeave: pop.leave, onPointerDownCapture: () => setPeek(true) } : undefined}>
						<FCard shows={shows} fix={fixable} n={n} from={from} cut={isCut(box.current)} waiting={waiting} under={under} onGo={(u) => { close(); onGo(u); }} onMore={() => { close(); onFlip(); box.current?.querySelector<HTMLElement>("[data-list-row]")?.focus({ preventScroll: true }); }} />
					</RowCard>
				)}
			</div>
		</ThreadContextMenu>
	);
}

/** The click that ends a drag stops short of the router, so the browser would load the row's link itself. */
const noClick = () => {
	const stop = (e: MouseEvent) => e.preventDefault();
	window.addEventListener("click", stop, { capture: true });
	setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 80);
};
/** The bar's two places win over a row scrolled beneath them. */
let pointerY = 0;
const zoneFirst: CollisionDetection = (a) => {
	const p = a.pointerCoordinates;
	if (p) pointerY = p.y;
	// They stand still while the list scrolls under the held row, so they are read where they stand now.
	const zone = p && a.droppableContainers.find((c) => {
		const r = String(c.id).startsWith("zone:") && !c.disabled && c.node.current?.getBoundingClientRect();
		return r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
	});
	return zone ? [{ id: zone.id }] : pointerWithin(a).filter((h) => !String(h.id).startsWith("zone:"));
};
/** The held row hangs at the pointer's lower right, so what it is over can be read. */
const besidePointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
	const at = activatorEvent as MouseEvent | null;
	return at && draggingNodeRect ? { ...transform, x: transform.x + at.clientX - draggingNodeRect.left + 14, y: transform.y + at.clientY - draggingNodeRect.top + 14 } : transform;
};
function Zone({ id, icon: Icon, label, off, on }: { id: string; icon: typeof Pin; label: string; off: boolean; on: boolean }) {
	const { setNodeRef } = useDroppable({ id, disabled: off });
	return (
		<div ref={setNodeRef} data-zone={id} className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-control bg-surface-2 text-text-1 ring-1 ring-border ring-inset", off && "text-text-3 opacity-45", on && !off && "bg-accent/12 ring-2 ring-accent")}>
			<Icon aria-hidden className="size-3.5" />
			{label}
		</div>
	);
}

/** Pinned, a group and Threads share one heading; a group's also moves, and opens its name, color and icon. */
function GroupHead({ id, name, open, onFlip, entries, drop, held, editing, onEdit, children }: { id: string; name: string; open: boolean; onFlip: () => void; entries: MenuEntry[]; /** Set while a row is held and may land here. */ drop: { on: boolean } | null; /** This group is the one being dragged. */ held: boolean; editing: boolean; onEdit: (on: boolean) => void; children: ReactNode }) {
	const path = pathOf(id);
	const own = path.at(-1);
	const land = useDroppable({ id: `in:${id === "Threads" ? "" : id}` });
	const grab = useDraggable({ id: `g:${id}`, disabled: !own });
	const button = useRef<HTMLButtonElement>(null);
	const row = (
		<div ref={(el) => { land.setNodeRef(el); grab.setNodeRef(el); }} onMouseDown={(e) => !(e.target as HTMLElement).closest("[data-group-menu]") && grab.listeners?.onMouseDown?.(e)} data-group={id} className={cn("group/head sticky top-8 z-[15] mt-3.5 -mb-1 flex h-6 items-center touch:mb-0 rounded-control bg-sidebar text-meta text-text-3 touch:top-11 touch:h-11", held && "opacity-40", drop?.on && "ring-2 ring-accent ring-inset")}>
			<button ref={button} type="button" aria-expanded={open} aria-keyshortcuts={own && "F2"} onClick={onFlip} onKeyDown={(e) => { if (e.key === "F2" && own) { e.preventDefault(); onEdit(true); } }} className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-control pr-2 pl-1.5 text-left font-medium outline-none hover:text-text-1 group-focus-within/head:pr-9 group-hover/head:pr-9 touch:pr-2! focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
				{/* Its icon stands in the arrow's place, so every heading starts on one edge; the arrow is back on hover. */}
				<span className="relative flex size-3.5 shrink-0 items-center justify-center">
					{own?.icon && <span className="flex group-hover/head:opacity-0 touch:opacity-100!"><GroupIcon group={own} /></span>}
					<ChevronRight aria-hidden className={cn("absolute size-3.5", open && "rotate-90", own?.icon && "opacity-0 group-hover/head:opacity-100 touch:opacity-0!")} />
				</span>
				{/* Where it stands, then its name: the name is never the part that is cut. */}
				<span title={path.map((g) => g.name).join(" › ") || undefined} className="flex min-w-0 flex-1 items-center gap-1">
					{path.length > 1 && <span dir="auto" className="min-w-0 shrink truncate font-normal text-text-3">{path[0]?.name}</span>}
					{path.length > 3 && <span className="shrink-0 font-normal">› …</span>}
					{path.length > 2 && <span className="flex min-w-0 shrink items-center gap-1 font-normal text-text-3"><span aria-hidden>›</span><span dir="auto" className="truncate">{path.at(-2)?.name}</span></span>}
					{path.length > 1 && <span aria-hidden className="shrink-0 font-normal">›</span>}
					<span dir="auto" className={cn("min-w-0 truncate", own && "text-text-2", path.length > 1 && (path.length > 2 ? "max-w-[50%] shrink-0" : "max-w-[70%] shrink-0"))}>{name}</span>
				</span>
				{children}
			</button>
			{entries.length > 0 && (
				<span data-group-menu="" className="absolute top-0.5 right-1.5 flex h-5 items-center rounded-control bg-sidebar opacity-0 touch:h-full pointer-events-none group-focus-within/head:pointer-events-auto group-hover/head:pointer-events-auto has-aria-expanded:pointer-events-auto touch:pointer-events-auto touch:static group-focus-within/head:opacity-100 group-hover/head:opacity-100 has-aria-expanded:opacity-100 touch:mr-0 touch:opacity-100">
					<Menu label={`${name} actions`} align="end" entries={entries} trigger={
						<button type="button" aria-label={`${name} actions`} title="Group actions" className="flex size-6 items-center justify-center rounded-control outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:size-11"><Ellipsis aria-hidden className="size-3.5" /></button>
					} />
				</span>
			)}
		</div>
	);
	return (
		<Pop.Root open={editing} onOpenChange={onEdit}>
			{entries.length > 0 ? <ContextMenu label={`${name} actions`} entries={entries}>{row}</ContextMenu> : row}
			<Pop.Anchor virtualRef={button as RefObject<HTMLButtonElement>} />
			<Pop.Portal>
				<Pop.Content side="bottom" align="start" sideOffset={4} collisionPadding={8} aria-label="Edit group" data-float="pop" onCloseAutoFocus={(e) => { e.preventDefault(); button.current?.focus(); }} className={cn(SURFACE, "w-[264px] p-0 touch:w-[344px]")}>
					<GroupEdit id={id} onDone={() => onEdit(false)} />
				</Pop.Content>
			</Pop.Portal>
		</Pop.Root>
	);
}

const BAR = "flex items-center rounded-control px-2 tabular-nums outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:text-text-3 disabled:[&_svg]:opacity-45 disabled:[&_svg]:grayscale";

export function F2List({
	model,
	mode,
	currentId,
	asks,
	onSettle,
	hasMore,
	onMore,
	still,
	leaving,
}: {
	/** Rows just settled: they stay where they are, marked, until the list may move. */
	leaving: (id: string) => boolean;
	model: ThreadListModel;
	asks: ReadonlyMap<string, RowAskEntry[]>;
	onSettle?: ((t: ThreadRow) => void) | undefined;
	mode: "line" | "plain";
	currentId: string | null;
	hasMore: boolean;
	/** Changes when the list may move; null while it may. The order it last drew stands until then. */
	still: number | null;
	onMore: () => void;
}) {
	const now = useClock();
	const { groups: named, rank } = useGroups();
	const settleThread = useSettleThread();
	const move = useMove();
	const navigate = useNavigate();
	const all = [...model.needs, ...model.pinned, ...model.active, ...model.settled];
	const byId = new Map(all.map((n) => [n.id, n]));
	useEffect(() => { if (all.length > 0) seedGroups(all.map((n) => n.thread)); });
	useEffect(() => { if (currentId) joinStarted(currentId); }, [currentId]);
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(JSON.parse(sessionStorage.getItem("f2open") ?? "[]") as string[]));
	useEffect(() => sessionStorage.setItem("f2open", JSON.stringify([...open])), [open]);
	const [settled, setSettled] = useState(false);
	// A result just read keeps its place until its family opens again, so nothing moves under the pointer.
	const wasUnread = useRef(new Set<string>());
	const place = (n: ListNode): Band => {
		// A branch stands where its most pressing thread would, closed or open.
		const own = bandOf(n);
		const inner = own === "needs" ? "rest" : (below(n.id).map(bandOf).sort((a, b) => BANDS.indexOf(a) - BANDS.indexOf(b))[0] ?? "rest");
		const b = BANDS[Math.min(BANDS.indexOf(own), BANDS.indexOf(inner))] as Band;
		if (b === "unread") wasUnread.current.add(n.id);
		return hold(`p:${n.id}`, b === "rest" && wasUnread.current.has(n.id) ? "unread" : b);
	};
	const [at, setAt] = useState<string | null>(null);
	const [answering, setAnswering] = useState<string | null>(null);
	// Rows are equals: neither a group nor who started a thread puts one under another.
	const parentOf = (_: ListNode): string | null => null;
	const rootOf = (n: ListNode): ListNode => {
		const seen = new Set<string>();
		let r = n;
		for (let p = parentOf(r); p && byId.has(p) && !seen.has(p); p = parentOf(r)) {
			seen.add(p);
			r = byId.get(p) as ListNode;
		}
		return r;
	};
	// While the reader is in the list a row keeps the place it was drawn at, even once answered.
	const order = useRef<{ still: number | null; was: Map<string, unknown> }>({ still: null, was: new Map() });
	if (still === null || order.current.still !== still) order.current = { still, was: order.current.still === null && still !== null ? order.current.was : new Map() };
	const hold = <V,>(key: string, now: V): V => {
		const { was } = order.current;
		if (!was.has(key)) was.set(key, now);
		return was.get(key) as V;
	};
	const families = new Map<string, ListNode[]>();
	for (const n of all) {
		const r = rootOf(n).id;
		families.set(r, [...(families.get(r) ?? []), n]);
	}
	const isSettled = new Set(model.settled.map((n) => n.id));
	const newest = (r: ListNode) => Math.max(...(families.get(r.id) ?? [r]).map((n) => n.at));
	const wants = (n: ListNode) => wantsYou(n, isSettled.has(n.id));
	// A question anywhere in a family goes before a failure; both go before the rest.
	const needy = (r: ListNode) => Math.max(0, ...(families.get(r.id) ?? []).map((n) => (wants(n) ? (asksNow(n) ? 2 : 1) : 0)));
	const roots = all
		.filter((n) => rootOf(n) === n)
		.sort((a, b) => hold(`n:${b.id}`, needy(b)) - hold(`n:${a.id}`, needy(a)) || hold(`t:${b.id}`, newest(b)) - hold(`t:${a.id}`, newest(a)));
	const quiet = (r: ListNode) =>
		isSettled.has(r.id) && !(families.get(r.id) ?? []).some((n) => asksNow(n) || n.info.status === "working");
	// A settled thread leaves its open family; the starter's details box still lists it.
	const hidden = (_: ListNode) => false;
	/** In the order the person left; one they never placed stands on top, by activity. */
	const ranked = (key: string, rs: ListNode[]) => {
		const at = rank?.[key];
		return at ? [...rs].sort((a, b) => at.indexOf(a.id) - at.indexOf(b.id)) : rs;
	};
	const groups = {
		// A pin holds its place; only the person moves it.
		pinned: ranked("Pinned", roots.filter((r) => r.thread.pinnedAt && !quiet(r)).sort((a, b) => (a.thread.pinnedAt ?? "").localeCompare(b.thread.pinnedAt ?? ""))),
		active: roots.filter((r) => !r.thread.pinnedAt && !quiet(r)),
		settled: [...roots.filter(quiet), ...all.filter((n) => hidden(n) && !quiet(rootOf(n)))].sort((a, b) => b.at - a.at),
	};
	// Requests come first: one answer unblocks an agent now.
	const inOne = new Map(named.map((g) => [g.id, ranked(g.id, groups.active.filter((n) => groupOf(n.id) === g.id))]));
	const loose = ranked("Threads", groups.active.filter((n) => !inOne.has(groupOf(n.id) ?? "")));
	// Groups stand where the person puts them; the count bar finds what waits.
	const inside = (id: string) => named.filter((g) => (g.up ?? null) === id);
	/** Its own threads, then those of every group in it. */
	const held2 = (id: string, seen: readonly string[] = []): ListNode[] => (seen.includes(id) ? [] : [...(inOne.get(id) ?? []), ...inside(id).flatMap((g) => held2(g.id, [...seen, id]))]);
	// Nested groups follow the one they stand in, each under its own heading.
	const inOrder = (gs: typeof named): typeof named => gs.flatMap((g) => [g, ...inOrder(inside(g.id))]);
	const shownGroups = inOrder(named.filter((g) => !named.some((x) => x.id === g.up)));
	const waiting = [...groups.pinned, ...shownGroups.flatMap((g) => inOne.get(g.id) ?? []), ...loose, ...groups.settled]
		.flatMap((r) => (families.get(r.id) ?? []).filter(wants))
		.sort((a, b) => Number(!asks.get(a.id)?.length) - Number(!asks.get(b.id)?.length));
	const flip = (id: string) => {
		setOpen((o) => {
			const next = new Set(o);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	};
	const reveal = (n: ListNode) => {
		const root = rootOf(n);
		if (quiet(root)) setSettled(true);
		else unfold(...(root.thread.pinnedAt ? ["Pinned"] : groupOf(n.id) ? pathOf(groupOf(n.id) as string).map((g) => g.id) : ["Threads"]));
	};
	const onceDrawn = (id: string, then: (row: HTMLElement) => void, tries = 40) => {
		const row = document.querySelector<HTMLElement>(`[data-f2="${id}"]`);
		if (row) then(row);
		else if (tries > 0) setTimeout(() => onceDrawn(id, then, tries - 1), 50);
	};
	const go = (n: ListNode) => {
		reveal(n);
		void navigate({ to: "/threads/$id", params: { id: n.id } });
		setTimeout(() => onceDrawn(n.id, (row) => {
			row.scrollIntoView({ block: "center" });
			if (row.getClientRects().length) row.querySelector<HTMLElement>("[data-list-row]")?.focus({ preventScroll: true });
		}), 80);
	};
	const upNext = waiting[(waiting.findIndex((n) => n.id === at) + 1) % Math.max(waiting.length, 1)];
	// A request opens in place, ready to answer; anything else opens its thread.
	const step = (n: ListNode, onward = true) => {
		run.current = onward;
		setAt(n.id);
		if (!asks.get(n.id)?.length || n.id === currentId) return go(n);
		reveal(n);
		setTimeout(() => onceDrawn(n.id, (row) => {
			// On a phone the request covers the foot of the list, so its row goes above that.
			row.scrollIntoView({ block: window.matchMedia(PHONE).matches ? "start" : "nearest" });
			row.querySelector<HTMLElement>("[data-list-row]")?.focus({ preventScroll: true });
			setAnswering(n.id);
		}), 80);
	};
	// Only Next runs through the requests; one the person opened themselves is the only one they answer.
	const run = useRef(false);
	const [sent, setSent] = useState<string | null>(null);
	const answered = !!sent && !asks.get(sent)?.length;
	// The open thread answers in its own box, so the run never moves the page to it.
	const following = waiting.find((n) => n.id !== sent && n.id !== currentId && asks.get(n.id)?.length);
	const nextRef = useRef(following);
	nextRef.current = following;
	const stepRef = useRef(step);
	stepRef.current = step;
	// The next request waits a moment, so a double press never answers it too.
	useEffect(() => {
		if (!answered) return;
		// The card goes with its request, so focus goes back to the row it stood beside.
		if (sent && !run.current && document.activeElement === document.body) landOn(rowAt(sent));
		const timer = setTimeout(() => {
			setSent(null);
			if (run.current && nextRef.current) stepRef.current(nextRef.current);
			else setAnswering(null);
		}, 700);
		return () => clearTimeout(timer);
	}, [answered]);
	// Family counts need every page; the real list gets them from the server.
	useEffect(() => {
		if (hasMore) onMore();
	}, [hasMore, onMore]);
	const time = (n: ListNode) => timeOf(n, now);
	// Rows never drop in above others: the list draws once, whole, or after four seconds.
	const [drawn, setDrawn] = useState(!hasMore);
	useEffect(() => {
		if (!hasMore) return setDrawn(true);
		const t = setTimeout(() => setDrawn(true), 4000);
		return () => clearTimeout(t);
	}, [hasMore]);
	const say = (n: ListNode) => (wants(n) ? newsOf(n) : ["limited", "interrupted", "blocked", "waiting"].includes(n.info.status) ? (n.thread.error ?? statusWord(n.info.status)) : null);
	const asking = waiting.filter(asksNow);
	const broken = waiting.filter((n) => !asksNow(n));
	const nextBroken = broken[(broken.findIndex((n) => n.id === at) + 1) % Math.max(broken.length, 1)];
	// One that opens its thread also closes the phone's drawer.
	const leaves = (n: ListNode | undefined) => (n && (!asks.get(n.id)?.length || n.id === currentId) ? { "data-go": "" } : {});
	const goes = (n: ListNode | undefined) => n && `${n.thread.title} (${n.thread.projectName ?? "No project"}): ${say(n) ?? statusWord(n.info.status)}`;

	const below = (_: string): ListNode[] => [];

	const [drag, setDrag] = useState<{ id: string; over: string | null; after: boolean; at: { top: number; left: number; width: number } } | null>(null);
	const listBox = useRef<HTMLElement>(null);
	/** The top of the list as it is seen: it stays put while the rows scroll under a held one. */
	const listTop = () => {
		let el = listBox.current?.parentElement;
		while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
		const r = (el ?? document.body).getBoundingClientRect();
		return { top: r.top, left: r.left, width: r.width };
	};
	const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }));
	const held = drag ? byId.get(drag.id) : undefined;
	/** What a drop there means: the group of the row or heading under it, "" for none. */
	const landsIn = (to: string) => (to.startsWith("in:") ? to.slice(3) : byId.has(to) ? (byId.get(to)?.thread.pinnedAt || isSettled.has(to) ? undefined : (groupOf(to) ?? "")) : undefined);
	const isGroup = (id: string) => named.some((g) => g.id === id);
	/** Where a row stands; the person can put its rows in an order of their own. */
	const listOf = (id: string): string | null => (byId.get(id)?.thread.pinnedAt ? "Pinned" : isSettled.has(id) || !byId.has(id) ? null : isGroup(groupOf(id) ?? "") ? groupOf(id) : "Threads");
	const idsOf = (key: string) => (key === "Pinned" ? groups.pinned : key === "Threads" ? loose : (inOne.get(key) ?? [])).map((n) => n.id);
	const mayGo = (id: string, to: string): boolean => {
		if (id.startsWith("g:")) {
			const g = id.slice(2);
			const by = landsIn(to);
			return !!by && isGroup(by) && !pathOf(by).some((x) => x.id === g);
		}
		const n = byId.get(id);
		if (!n || id === to) return false;
		if (to === "zone:pin") return !n.thread.pinnedAt;
		if (to === "zone:new") return true;
		// Beside a row of its own list it only changes places.
		if (byId.has(to) && listOf(to) && listOf(to) === listOf(id)) return true;
		const into = landsIn(to);
		return into !== undefined && into !== (groupOf(id) ?? "");
	};
	const queryClient = useQueryClient();
	const pinThread = (id: string) => {
		userMovedThreads([id]);
		void threadMenuMutations.pin(queryClient).mutate({ id, on: true }).catch(() => {});
	};
	const [movingGroup, setMovingGroup] = useState<string | null>(null);
	const [naming, setNaming] = useState<string | null>(null);
	const drop = (id: string, to: string | null, after: boolean) => {
		if (id.startsWith("g:")) return to && mayGo(id, to) ? orderGroup(id.slice(2), landsIn(to) as string, groupAfter(id, to)) : undefined;
		const n = byId.get(id);
		if (!n || !to || !mayGo(id, to)) return;
		if (to === "zone:pin") return pinThread(id);
		if (to === "zone:new") {
			// A group starts out named for its first thread, ready to be renamed.
			const made = addGroup(n.thread.title ?? "New group");
			move(n.thread, made, true);
			return setNaming(made);
		}
		const key = byId.has(to) ? listOf(to) : null;
		if (key !== listOf(id) || !key) move(n.thread, landsIn(to) || null);
		if (!key) return;
		const ids = idsOf(key).filter((x) => x !== id);
		ids.splice(ids.indexOf(to) + (after ? 1 : 0), 0, id);
		userMovedThreads([id]);
		rankThreads(key, ids);
	};
	/** A group dragged down lands after the one under it, dragged up before it. */
	const groupAfter = (id: string, to: string) => shownGroups.findIndex((g) => g.id === id.slice(2)) < shownGroups.findIndex((g) => g.id === landsIn(to));
	const landing = drag?.over && mayGo(drag.id, drag.over) ? drag.over : null;
	const inGroup = (rs: readonly ListNode[]) => rs.reduce((sum, r) => sum + Math.max(1, (families.get(r.id) ?? []).filter((n) => n === r || quiet(r) || !hidden(n)).length), 0);
	// Searching keeps the list's own rows and places: matches, and dim, the starters they stand under.
	const openSearch = useOpenSearch();
	const words = useListSearch().trim().toLowerCase().split(/\s+/).filter(Boolean);
	const seeking = words.length > 0;
	const isHit = (n: ListNode) => {
		const t = n.thread;
		const text = [t.title, t.projectName, t.branch, t.pr && `#${t.pr.number}`, t.waitingAsk?.title, t.error, t.latestText, statusWord(shownStatus(t, n.info.status))].filter(Boolean).join(" ").toLowerCase();
		return words.every((w) => text.includes(w));
	};
	const hits = new Set(seeking ? all.filter(isHit).map((n) => n.id) : []);
	const kept = new Set(hits);
	if (seeking)
		for (const n of all)
			if (hits.has(n.id) && !hidden(n))
				for (let p = parentOf(n); p && byId.has(p) && !kept.has(p); p = parentOf(byId.get(p) as ListNode)) kept.add(p);
	const seen = (rs: readonly ListNode[]) => (seeking ? rs.filter((r) => kept.has(r.id)) : rs);
	const hitsIn = (rs: readonly ListNode[]) => rs.reduce((sum, r) => sum + (families.get(r.id) ?? [r]).filter((n) => hits.has(n.id) && (n === r || quiet(r) || !hidden(n))).length, 0);
	const list = (rs: readonly ListNode[], away = false, grouped = false) => {
		const rows: TreeRow<ListNode>[] = treeRows(
			rs.flatMap((r) => [r, ...(families.get(r.id) ?? []).filter((n) => n !== r && (!seeking || kept.has(n.id)) && (quiet(r) || !hidden(n))).sort((a, b) => hold(`c:${b.id}`, b.at) - hold(`c:${a.id}`, a.at))]),
			(n) => n.id,
			parentOf,
			bandOf,
			(id) => seeking || open.has(id),
			place,
		);
		const last: boolean[] = [];
		return rows.map((r, i) => {
			const n = r.item;
			last[r.depth] = true;
			for (let j = i + 1; j < rows.length; j++) {
				const d = rows[j]?.depth ?? 0;
				if (d <= r.depth) {
					last[r.depth] = d < r.depth;
					break;
				}
			}
			const parent = r.depth > 0 ? byId.get(starterOf(n) ?? "") : undefined;
			// Closed, a row counts all it started, as its details box does; open, it says which stand elsewhere.
			const kin = below(n.id).filter((u) => isSettled.has(n.id) || !hidden(u));
			const pinnedAway = kin.filter((u) => u.thread.pinnedAt);
			const shut = r.hasChildren && !r.open;
			const under = shut ? kin : [];
			return (
				<FRow
					key={n.id}
					r={grouped ? { ...r, depth: 1 } : r}
					last={grouped ? [false, i === rows.length - 1] : [...last]}
					now={now}
					on={currentId === n.id || (!!currentId && r.hasChildren && !r.open && below(n.id).some((u) => u.id === currentId && rootOf(u) === rootOf(n) && !hidden(u)))}
					parent={parent}
					from={undefined}
					under={under}
					above={shut ? [] : pinnedAway}
					time={time(n)}
					// The open thread answers in its own message box, once.
					entry={currentId === n.id ? undefined : asks.get(n.id)?.[0]}
					askCount={asks.get(n.id)?.length ?? 0}
					answering={answering === n.id}
					onAnswering={(to) => { if (to) run.current = false; setAnswering(to ? n.id : null); }}
					onAnswered={() => setSent(n.id)}
					onFlip={() => flip(n.id)}
					onGo={go}
					onSettle={onSettle}
					leaving={!away && (leaving(n.id) || rowSettled(n.thread))}
					dim={seeking && !hits.has(n.id)}
					drag={!drag ? null : drag.id === n.id ? "from" : "on"}
					lands={landing === n.id && !drag?.id.startsWith("g:") && listOf(n.id) ? (drag?.after ? "after" : "before") : null}
				/>
			);
		});
	};
	const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set(JSON.parse(localStorage.getItem("f2shut") ?? "[]") as string[]));
	// Every group has the same head: arrow, name, count. Closing one lasts.
	const headMenu = (key: string, name: string): MenuEntry[] => {
		const start = (up: string | null) => { const made = addGroup("New group", up); if (up) unfold(up); setNaming(made); };
		const sort: MenuEntry = { id: "f2-group-sort", label: "Sort by activity", icon: ArrowDownWideNarrow, disabled: !rank?.[key], ...(rank?.[key] ? {} : { why: "Already" }), onSelect: () => rankThreads(key, null) };
		if (key === "Threads") return [{ id: "f2-group-new", label: "New group", icon: Folders, onSelect: () => start(null) }, sort];
		if (!isGroup(key)) return [];
		const [before, after] = [besideGroup(key, -1), besideGroup(key, 1)];
		const own = inOne.get(key) ?? [];
		const can = held2(key).filter((n) => n.info.status === "done");
		return [
			{ id: "f2-group-thread", label: "New thread in group", icon: SquarePen, onSelect: () => {
				const near = [...own].sort((a, b) => b.at - a.at).find((n) => n.thread.repositoryId)?.thread.repositoryId;
				startIn(key, all.map((n) => n.id));
				void navigate({ to: "/new", search: near ? { project: near } : {} });
			} },
			{ id: "f2-group-in", label: "New group inside", icon: Folders, onSelect: () => start(key) },
			{ id: "f2-group-sep", separator: true },
			{ id: "f2-group-edit", label: "Name, color and icon", icon: Pencil, keys: "F2", onSelect: () => setNaming(key) },
			{ id: "f2-group-up", label: "Move up", icon: ArrowUp, disabled: !before, onSelect: () => before && orderGroup(key, before, false) },
			{ id: "f2-group-down", label: "Move down", icon: ArrowDown, disabled: !after, onSelect: () => after && orderGroup(key, after, true) },
			{ id: "f2-group-to", label: "Move to group…", icon: FolderInput, onSelect: () => setMovingGroup(key) },
			sort,
			{ id: "f2-group-sep2", separator: true },
			{ id: "f2-group-settle", label: "Settle finished", icon: CircleCheck, disabled: can.length === 0, ...(can.length === 0 ? { why: "None" } : {}), onSelect: () => void settleAll(name, can, held2(key).length - can.length) },
			{ id: "f2-group-gone", label: "Ungroup", icon: Ungroup, onSelect: () => {
				const back = removeGroup(key);
				listNotice(`Ungrouped ${name}`, () => { back(); landOn(headAt(key)); }, "ungroup-undo");
			} },
		];
	};
	/** Settles what is finished. Settling ends a thread's waits, and a failure still wants a look, so those stay. */
	const settleAll = async (name: string, of: readonly ListNode[], stay: number) => {
		userMovedThreads(of.map((n) => n.id));
		const each = of.map(async (n) => ({ id: n.id, previous: (await settleThread.mutateAsync({ id: n.id, settled: true })).previous }));
		const work = Promise.allSettled(each);
		listNotice(`Settled ${of.length} in ${name}${stay > 0 ? `, kept ${stay}` : ""}`, () => {
			userMovedThreads(of.map((n) => n.id));
			for (const one of each) void one.then((d) => bringBack(settleThread.mutateAsync, d.id, d.previous)).catch(() => {});
		}, "settle-all-undo");
		const failed = (await work).filter((x) => x.status === "rejected").length;
		if (failed) toast({ title: `Couldn't settle ${many(failed, "thread")} in ${name}` });
	};
	const head = (key: string, name: string, rs: readonly ListNode[], isOpen: boolean, onFlip: () => void, inside?: { status: ThreadStatus; ask: boolean; count: number } | false) => (
		<GroupHead key={`h:${key}`} id={key} name={name} open={isOpen} onFlip={onFlip} entries={headMenu(key, name)} held={drag?.id === `g:${key}`} drop={landing && !drag?.id.startsWith("g:") && landsIn(landing) === (key === "Threads" ? "" : key) && landsIn(landing) !== (groupOf(drag?.id ?? "") ?? "") ? { on: true } : null} editing={naming === key} onEdit={(on) => setNaming(on ? key : null)}>
			{!isOpen && inside && <span role="img" aria-label={`${inside.count} ${inside.ask ? "to answer" : "to look at"}`} className="flex items-center"><StatusMark status={inside.status} /></span>}
			{/* Open, its rows are there to see; folded, the number says how many are not. */}
			<span className="ml-1 font-normal tabular-nums empty:hidden">{!hasMore && (seeking ? hitsIn(rs) : !isOpen && (inside ? inside.count : rs.length))}</span>
		</GroupHead>
	);
	const keepShut = (next: ReadonlySet<string>) => {
		localStorage.setItem("f2shut", JSON.stringify([...next]));
		setShut(next);
	};
	const unfold = (...names: string[]) => names.some((x) => shut.has(x)) && keepShut(new Set([...shut].filter((x) => !names.includes(x))));
	const group = (key: string, rs: readonly ListNode[], name = key) => {
		const most = Math.max(0, ...rs.map(needy));
		return head(key, name, rs, seeking || !shut.has(key), () => (shut.has(key) ? unfold(key) : keepShut(new Set([...shut, key]))), most > 0 && (() => { const of = rs.flatMap((x) => families.get(x.id) ?? []).filter((n) => wants(n) && asksNow(n) === (most === 2)); return { status: oneMark(most === 2 ? "question" : "failed", of), ask: most === 2, count: of.length }; })());
	};
	if (!drawn)
		return (
			<div aria-busy className="flex flex-col gap-4 px-8 pt-12" data-testid="f2-list-wait">
				{[60, 44, 52, 38, 56, 48].map((w) => <Skeleton key={w} className="h-3" style={{ width: `${w}%` }} />)}
			</div>
		);
	return (
		<DndContext
			sensors={sensors}
			collisionDetection={zoneFirst}
			onDragStart={(e) => setDrag({ id: String(e.active.id), over: null, after: false, at: listTop() })}
			onDragMove={(e) => {
				const over = e.over ? String(e.over.id) : null;
				const row = over && byId.has(over) ? document.querySelector(`[data-testid=f2-list] [data-f2="${CSS.escape(over)}"]`)?.getBoundingClientRect() : null;
				const after = !!row && pointerY > row.top + row.height / 2;
				setDrag((d) => (d && (d.over !== over || d.after !== after) ? { ...d, over, after } : d));
			}}
			onDragCancel={() => { noClick(); setDrag(null); }}
			onDragEnd={(e) => { noClick(); const after = !!drag?.after; setDrag(null); drop(String(e.active.id), e.over ? String(e.over.id) : null, after); }}
		>
		<nav ref={listBox} aria-label="Threads" className="flex flex-col pb-4 text-body" data-testid="f2-list">
			{/* While a row is held, the two places that are not a thread stand over the bar. */}
			{held && drag && createPortal(
				<div className="fixed z-50 px-2" style={{ top: drag.at.top, left: drag.at.left, width: drag.at.width }}>
					<div className="flex h-8 gap-1 bg-sidebar" data-testid="f2-zones">
						<Zone id="zone:new" icon={Folders} label="New group" off={false} on={drag?.over === "zone:new"} />
						<Zone id="zone:pin" icon={Pin} label="Pinned" off={!mayGo(held.id, "zone:pin")} on={drag?.over === "zone:pin"} />
					</div>
				</div>,
				document.body,
			)}
			{/* The same three parts whatever waits; a zero is dim, never gone. */}
			{mode === "line" && (
				<div className="sticky top-0 z-20 -mx-1 mb-1 bg-sidebar px-2">
				<div className="flex h-8 items-stretch rounded-control bg-surface-2 text-text-1 touch:h-11" data-testid="f2-bar">
					<button type="button" {...leaves(asking[0])} disabled={asking.length === 0} title={goes(asking[0])} onClick={() => asking[0] && step(asking[0])} className={cn(BAR, "gap-2")}>
						<StatusMark status="question" />
						{asking.length} to answer
					</button>
					<button
						type="button"
						{...leaves(nextBroken)}
						disabled={broken.length === 0}
						aria-label={`${broken.length} ${broken.length === 1 ? "needs" : "need"} a look${nextBroken ? `. Go to ${nextBroken.thread.title}` : ""}`}
						title={goes(nextBroken)}
						onClick={() => nextBroken && step(nextBroken)}
						className={cn(BAR, "mr-auto gap-1")}
					>
						<StatusMark status="failed" />
						{broken.length}
					</button>
					<button type="button" {...leaves(upNext)} disabled={!upNext} title={goes(upNext)} onClick={() => upNext && step(upNext)} className={cn(BAR, "gap-1 text-meta text-text-2")}>
						Next
						<ChevronRight aria-hidden className="size-3.5" />
					</button>
				</div>
				</div>
			)}
			{seen(groups.pinned).length > 0 && group("Pinned", seen(groups.pinned))}
			{(seeking || !shut.has("Pinned")) && list(seen(groups.pinned))}
			{shownGroups.map((g) => {
				const above = pathOf(g.id).slice(0, -1);
				const isShut = !seeking && shut.has(g.id);
				const rs = seen(isShut ? held2(g.id) : (inOne.get(g.id) ?? []));
				if (!seeking && above.some((x) => shut.has(x.id))) return null;
				// One that holds only groups needs no line of its own: their headings carry its name.
				if (rs.length === 0 && (seeking || inside(g.id).length > 0)) return null;
				const on = landing && drag?.id.startsWith("g:") && landsIn(landing) === g.id && drag.id !== `g:${g.id}` ? (groupAfter(drag.id, landing) ? "after" : "before") : null;
				const line = <span aria-hidden data-lands={on} className="pointer-events-none mx-1 -my-px h-0.5 shrink-0 rounded-full bg-accent" />;
				return (
					<Fragment key={g.id}>
						{on === "before" && line}
						{group(g.id, rs, g.name)}
						{!seeking && !shut.has(g.id) && rs.length === 0 && (
							<button type="button" onClick={() => { startIn(g.id, all.map((n) => n.id)); void navigate({ to: "/new" }); }} className="flex h-7 items-center rounded-control pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-11">No threads. Start one</button>
						)}
						{(seeking || !shut.has(g.id)) && rs.length > 0 && <div style={{ "--rail": colorOf(pathOf(g.id).findLast((x) => x.color)) } as CSSProperties}>{list(rs, false, true)}</div>}
						{on === "after" && line}
					</Fragment>
				);
			})}
			{(!seeking || seen(loose).length > 0) && group("Threads", seen(loose))}
			{(seeking || !shut.has("Threads")) && list(seen(loose))}
			{hasMore && !seeking && (
				<button type="button" onClick={onMore} className="mx-3 h-8 text-left text-text-3 hover:text-text-1">
					Show more
				</button>
			)}
			{(!seeking || seen(groups.settled).length > 0) && head("Settled", "Settled", seen(groups.settled), seeking || settled, () => setSettled((x) => !x))}
			{(seeking || settled) && list(seen(groups.settled), true)}
			{seeking && (
				<>
					{hits.size === 0 && <p className="m-0 px-3 pt-4 pb-1 text-text-3">No thread matches</p>}
					<button type="button" data-go="" onClick={() => openSearch(words.join(" "))} className="mt-3 flex min-h-8 items-center gap-2 rounded-control px-3 py-1 text-left text-text-2 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-11" data-testid="f2-search-more">
						<Search aria-hidden className="size-3.5 shrink-0 text-text-3" />
						Search all threads, messages and commands
					</button>
				</>
			)}
		</nav>
		{movingGroup && <MoveDialog group={movingGroup} onClose={() => setMovingGroup(null)} />}
		{held && createPortal(
			<DragOverlay dropAnimation={null} modifiers={[besidePointer]}>
				<span className="inline-flex h-7 max-w-60 items-center gap-2 rounded-control bg-surface-3 px-2.5 text-body text-text-1 shadow-(--shadow-raised)" data-testid="f2-drag">
					<StatusMark status={held.info.status} />
					<span className="truncate">{held.thread.title ?? "New thread"}</span>
				</span>
			</DragOverlay>,
			document.body,
		)}
		{drag?.id.startsWith("g:") && createPortal(
			<DragOverlay dropAnimation={null} modifiers={[besidePointer]}>
				<span className="inline-flex h-7 max-w-60 items-center gap-2 rounded-control bg-surface-3 px-2.5 text-body text-text-1 shadow-(--shadow-raised)"><Folders aria-hidden className="size-3.5 text-text-3" /><span className="truncate">{named.find((g) => `g:${g.id}` === drag.id)?.name}</span></span>
			</DragOverlay>,
			document.body,
		)}
		</DndContext>
	);
}

const SUB = { running: "working", completed: "done", failed: "failed", cancelled: "stopped" } as const;
const subTree = (subs: readonly SubagentSummary[], open: ReadonlySet<string>) =>
	treeRows(
		subs,
		(s) => s.sessionId,
		(s) => s.parentSessionId,
		(s): Band => (s.state === "failed" ? "failed" : s.state === "running" ? "working" : "rest"),
		(id) => open.has(id),
	);
/** Since it finished, or since it started while it runs: the same age on its row, its card and its page. */
const subAge = (s: SubagentSummary) => ageWord(Date.parse(s.endedAt ?? s.startedAt), Date.now());
const took = (s: SubagentSummary) =>
	elapsedWord((s.endedAt ? Date.parse(s.endedAt) : Date.now()) - Date.parse(s.startedAt));

/** Beside its row, or under it where the row has no room to its left. */
const cardSide = (row: HTMLElement | null) => {
	const at = row?.getBoundingClientRect();
	return (at?.left ?? 0) >= 360 ? "left" : window.innerWidth - (at?.right ?? 0) >= 340 ? "right" : "bottom";
};

/** A resting pointer's card and the right-click menu, for a row in the panel. */
function PanelRow({ roomy = true, card, label, menu, entry, request, children }: { /** False in a list its own card would cover. */ roomy?: boolean; entry?: RowAskEntry | undefined; request?: (() => ReactNode) | undefined; card: (cut: boolean, whyCut: boolean) => ReactNode; label: string; menu: (row: ReactElement) => ReactElement; children: ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	const rest = useRest(450);
	const pop = usePop(!!request);
	const [pinned, setPinned] = useState(false);
	const asked = !!request && (pop.on || pinned);
	const ask = useRowAsk(entry);
	useAskKeys(asked, ask);
	const shut = () => { rest.leave(); pop.shut(); setPinned(false); };
	return (
		<>
			{menu(
				// biome-ignore lint/a11y/noStaticElementInteractions: Space acts on the focused link inside.
				<div
					ref={box}
					data-card-open={asked || undefined}
					onPointerEnter={(e) => e.pointerType === "mouse" && box.current && (request ? pop.enter() : rest.enter(box.current))}
					onPointerLeave={() => { rest.leave(); pop.leave(); }}
					onFocus={(e) => !request && box.current && (e.target as HTMLElement).matches(":focus-visible") && rest.enter(box.current)}
					onBlur={rest.leave}
					onClickCapture={shut}
					onContextMenuCapture={(e) => {
						shut();
						// The menu gives focus back to its row, not to the panel around it.
						if (!e.currentTarget.contains(document.activeElement)) e.currentTarget.querySelector<HTMLElement>("[data-open-sub],a")?.focus({ preventScroll: true });
					}}
					onKeyDown={(e) => {
						if (e.key === "Tab" && !e.shiftKey && asked) { setPinned(true); intoCard(); }
						else if (e.key === " " && request) setPinned((x) => !x);
						else if (e.key === "Escape" && asked) shut();
						else return;
						e.preventDefault();
					}}
				>
					{children}
				</div>,
			)}
			{asked && (
				<RowCard anchor={box} side={cardSide(box.current)} label="Waiting ask" testId="row-ask-card" onClose={shut} hold={{ onPointerEnter: pop.enter, onPointerLeave: pop.leave, onPointerDownCapture: () => setPinned(true) }}>
					<Armed>{request()}</Armed>
				</RowCard>
			)}
			{!asked && rest.at && !askShown() && (roomy || cardSide(box.current) !== "bottom") && (
				<RowCard anchor={box} side={cardSide(box.current)} label={label} testId="f2-panel-card" passive onClose={rest.leave}>
					{card(isCut(box.current), isWhyCut(box.current))}
				</RowCard>
			)}
		</>
	);
}

function PanelCard({ title, kind, lines }: { title: string | false; kind: StatusKind; lines: readonly (string | null | false | undefined)[] }) {
	return (
		<div className="flex flex-col gap-1.5 text-body">
			{title && <p className="font-medium text-text-1">{title}</p>}
			<Status kind={kind} fact={null} />
			{lines.filter(Boolean).map((l) => (
				<p key={String(l)} className="text-meta text-text-2">{l}</p>
			))}
		</div>
	);
}

const agentOf = (model: string) => (model.startsWith("claude") ? "claude-code" : model.startsWith("gpt") ? "codex" : model.startsWith("gemini") ? "antigravity" : null);
/** `claude-opus-5-5` is "Opus 5.5", `gpt-6.2-sol` is "GPT-6.2 Sol". */
const niceModel = (id: string) =>
	id.replace(/^claude-/, "").replace(/(\d)-(?=\d)/g, "$1.").split("-").map((w) => (w === "gpt" ? "GPT" : w.replace(/^[a-z]/, (c) => c.toUpperCase()))).join(" ").replace(/^GPT /, "GPT-");

/** What a sub-agent's menu acts on, the same on its row and its tab; the tab is open, so it has no Open. */
export const subCtx = (s: SubagentSummary, thread: string | undefined, onOpen?: () => void): SubagentCtx => ({
	title: s.title,
	...(onOpen ? { onOpen } : {}),
	...(thread ? { onRetry: () => void retrySub(s, thread) } : {}),
	onCopyResult: () => void copyText(subFacts[s.sessionId]?.result ?? ""),
	facts: { is: { openable: !!onOpen, retryable: !!thread, running: s.state === "running", hasResult: !!subFacts[s.sessionId]?.result } },
});

function SubRow({ thread, r, kids, parent, onOpen, onFlip, brief = false, find, dim = false, home }: { /** The thread its menu's Retry writes to. */ home?: string | undefined; /** Not a match itself: it stands here for one under it. */ dim?: boolean; find?: readonly string[] | undefined; brief?: boolean; /** Set where a failed one can be retried from its row. */ thread?: string; r: TreeRow<SubagentSummary>; kids: number; parent: string | undefined; onOpen: (id: string) => void; onFlip?: () => void }) {
	const s = r.item;
	const kind = SUB[s.state];
	const live = s.state === "running";
	const f = useSubFacts()[s.sessionId];
	const agent = f?.model && agentOf(f.model);
	const facts = f?.model && niceModel(f.model);
	const failed = s.state === "failed";
	return (
		<PanelRow
			label={s.title}
			card={(cut, whyCut) =>
				<PanelCard
					title={cut && s.title}
					kind={kind}
					lines={[whyCut && f?.result, f?.model && niceModel(f.model), live ? `Running for ${took(s)}` : `Took ${took(s)}, finished ${subAge(s)} ago`, parent && `Started by ${parent}`] }
				/>
			}
			menu={(row) => (
				<Surface id="subagent.node" ctx={subCtx(s, home ?? thread, () => onOpen(s.sessionId))}>
					{row}
				</Surface>
			)}
		>
			<div data-sub={s.sessionId} title={dim ? "Started the match below" : undefined} className={cn(dim && "[&_[data-cut]]:text-text-3!", "relative flex min-w-0 items-start gap-1 rounded-control pr-2 hover:bg-row-hover", "group/sub", "has-[[data-open-sub]:focus-visible]:ring-2 has-[[data-open-sub]:focus-visible]:ring-accent has-[[data-open-sub]:focus-visible]:ring-inset")} style={{ paddingLeft: onFlip ? stepOf(r.depth) : 8 }}>
				{thread && failed && <SubRetry s={s} thread={thread} className="absolute! top-1 right-11 touch:-top-0.5" />}
				{onFlip && (r.hasChildren ? <Fold low open={r.open} label={`${r.open ? "Close" : "Open"} ${s.title}`} onClick={onFlip} /> : <span className="w-6 shrink-0 touch:w-9" />)}
				<button type="button" data-open-sub data-hit={!!find || undefined} onClick={() => onOpen(s.sessionId)} className={cn("flex min-w-0 flex-1 flex-col gap-0.5 rounded-control text-left text-body outline-none", brief ? "py-1 touch:min-h-0! touch:py-3" : "py-1.5")}>
					<span className="flex w-full min-w-0 items-center gap-2">
						<span className="flex size-4 shrink-0 items-center justify-center">
							<span className="sr-only">{statusWord(kind)}</span>
							<Mark status={kind} read={s.state === "completed" || s.state === "cancelled"} />
						</span>
						<span dir="auto" data-cut className={cn("min-w-0 flex-1 truncate", failed && "font-medium", thread && failed && "mr-11", "text-text-1")}>{s.title}</span>
						{!r.open && kids > 0 && <Under count={kids} status={r.worstBelow ? BELOW[r.worstBelow] : undefined} word={r.worstBelow ?? undefined} />}
						<span className="w-9 shrink-0 text-right text-meta text-text-3 tabular-nums">{subAge(s)}</span>
					</span>
					{!brief && <span className="flex w-full min-w-0 items-center gap-1.5 pl-6 text-meta text-text-3">
						<span className="flex size-3.5 shrink-0 items-center justify-center opacity-80">{agent ? <AgentMark id={agent} className="size-3.5" /> : <Bot aria-hidden className="size-3.5" />}</span>
						<span data-why className="min-w-0 flex-1 truncate">
							{f?.result && <span className="mr-1.5 text-text-2">{f.result}</span>}
							<span className={cn(f?.result && "@max-[28rem]/subs:hidden")}>{facts}</span>
						</span>
						<span className="shrink-0 pl-2 text-right tabular-nums">{!live && took(s)}</span>
					</span>}
				</button>
			</div>
		</PanelRow>
	);
}

export interface Family {
	/** The thread whose family this is. */
	id: string;
	/** Threads anywhere under it that wait on the person or failed today, most pressing first. */
	wants: ListNode[];
	failedSubs: SubagentSummary[];
	/** Threads at any depth that are unread or at work. */
	live: ListNode[];
	/** Every open thread under it, most pressing branch first. */
	tree: TreeRow<ListNode>[];
	busySubs: TreeRow<SubagentSummary>[];
	loaded: boolean;
	threads: number;
	/** Not settled, at any depth: the number the sidebar's row shows. */
	open: number;
	subagents: readonly SubagentSummary[];
	/** Settled threads it started. */
	done: readonly ThreadLink[];
	place: (n: ListNode) => Band;
	byId: ReadonlyMap<string, ListNode>;
	asks: ReadonlyMap<string, RowAskEntry[]>;
	mark: "failed" | null;
}

/** One reading of a thread's family, from the rows the sidebar draws, so the two never disagree. */
export function useFamily(id: string, links: ThreadLinks | undefined): Family {
	const { model, asks } = useThreadListModel();
	useClock();
	const byId = new Map([...model.needs, ...model.pinned, ...model.active, ...model.settled].map((n) => [n.id, n]));
	const settled = new Set(model.settled.map((n) => n.id));
	const isUnder = (n: ListNode) => {
		const seen = new Set<string>();
		for (let p = starterOf(n); p && !seen.has(p); ) {
			if (p === id) return true;
			seen.add(p);
			const up = byId.get(p);
			p = up ? starterOf(up) : null;
		}
		return false;
	};
	const under = [...byId.values()].filter((n) => n.id !== id && isUnder(n));
	const urgency = (n: ListNode) => (asks.get(n.id)?.length ? 0 : asksNow(n) ? 1 : 2);
	const wants = under.filter((n) => wantsYou(n, settled.has(n.id))).sort((a, b) => urgency(a) - urgency(b) || b.at - a.at);
	const wanted = new Set(wants.map((n) => n.id));
	const live = under
		.filter((n) => !wanted.has(n.id) && !settled.has(n.id) && ["unread", "working"].includes(bandOf(n)))
		.sort((a, b) => Number(bandOf(a) === "working") - Number(bandOf(b) === "working") || b.at - a.at);
	const open = under.filter((n) => !settled.has(n.id) || wanted.has(n.id)).sort((a, b) => b.at - a.at);
	const treeOf = (place?: (n: ListNode) => Band) => treeRows(open, (n) => n.id, starterOf, bandOf, () => true, place);
	const inside = new Map(treeOf().map((r) => [r.id, r.worstBelow]));
	const order: Band[] = ["needs", "failed", "unread", "working", "rest"];
	// A branch stands where its most pressing thread would.
	const place = (n: ListNode) => order[Math.min(order.indexOf(bandOf(n)), order.indexOf(inside.get(n.id) ?? "rest"))] as Band;
	open.sort((a, b) => order.indexOf(place(a)) - order.indexOf(place(b)));
	const tree = treeOf(place);
	const subagents = links?.subagents ?? [];
	// Threads a person moved in or out count where they stand now.
	const started = (links?.started ?? []);
	const had = new Set(started.map((l) => l.id));
	const put = under.filter((n) => settled.has(n.id) && !had.has(n.id) && false).map((n): ThreadLink => ({ id: n.id, title: n.thread.title ?? null, status: n.info.status }) as unknown as ThreadLink);
	const mine = [...started, ...put];
	const failedSubs = subagents.filter((s) => s.state === "failed");
	return {
		id,
		wants,
		failedSubs,
		live,
		tree,
		busySubs: subTree(subagents, new Set()).filter((r) => r.item.state === "running"),
		loaded: !!links,
		threads: Math.max(mine.length, open.length),
		open: open.length,
		subagents,
		done: [...mine].reverse().filter((l) => !open.some((n) => n.id === l.id)),
		place,
		byId,
		asks,
		// Threads under it are marked in the sidebar; the box, and so its button, speaks for sub-agents.
		mark: failedSubs.length ? "failed" : null,
	};
}

/** A thread in the box or the tab: the sidebar's marks, colours and time; more lines only when it wants something. */
function KinRow({ n, link, entry, count = 0, depth = 0, named = false, settled = false }: { settled?: boolean; /** Off its family, a row says its project. */ named?: boolean; depth?: number; n?: ListNode | undefined; link?: ThreadLink | undefined; entry?: RowAskEntry | undefined; count?: number }) {
	const navigate = useNavigate();
	const cancel = useCancelInvestigation();
	const here = useLocation({ select: (l) => l.pathname });
	const ask = useRowAsk(entry);
	// The open thread's own request is answered in the thread, once.
	const answers = !!entry && !here.endsWith(n?.id ?? "-");
	const phone = useMediaQuery(PHONE);
	const id = n?.id ?? link?.id ?? "";
	const title = n?.thread.title ?? link?.title ?? "Thread";
	const status = (n?.info.status ?? link?.status ?? linkStates.get(link?.state ?? "answered").status) as ThreadStatus;
	const shows = n ? shownStatus(n.thread, status) : settled && (status === "done" || status === "stopped") ? "settled" : status;
	const quiet = shows === "settled" || (status === "done" && !n?.thread.unseen);
	const now = useClock();
	const news = n && !link && newsOf(n);
	const time = n ? timeOf(n, now) : link?.startedAt ? ageWord(Date.parse(link.endedAt ?? link.startedAt), Date.now()) : undefined;
	const pr = n?.thread.pr && n.thread.pr.tone !== "merged" && n.thread.pr.tone !== "closed" ? n.thread.pr : null;
	const open = () => void navigate({ to: "/threads/$id", params: { id } });
	const from = n?.thread.startedAt ?? link?.startedAt;
	const harness = n?.thread.harness ?? link?.harness;
	return (
		<PanelRow
			roomy={!named}
			label={title}
			entry={entry}
			request={answers && entry && n && !phone ? () => <AskBody t={n.thread} ask={ask} entry={entry} count={count} now={now} open={open} /> : undefined}
			card={(cut) => (
				<PanelCard
					title={cut && title}
					kind={shows}
					lines={[
						news !== (pr && prNews(pr)) && news,
						n?.thread.latestText !== news && n?.thread.latestText,
						pr && [`#${pr.number}`, prNews(pr) ?? "Open"].join(" · "),
						[n?.thread.model ?? (harness && agentName(harness)), from && `started ${ageWord(Date.parse(from), Date.now())} ago`].filter(Boolean).join(" · "),
					]}
				/>
			)}
			menu={(row) => n ? (
				<ThreadContextMenu thread={n.thread} onSettle={() => sidebarSettle.run?.(n.thread)}>{row}</ThreadContextMenu>
			) : (
				<Surface
					id="child.card"
					ctx={{ href: `${window.location.origin}/threads/${id}`, open, stop: () => cancel.mutate({ id }), facts: { is: { running: status === "working" } } }}
				>
					{row}
				</Surface>
			)}
		>
			<div className="relative flex min-w-0 items-start gap-2 rounded-control px-2 py-1 hover:bg-row-hover touch:py-3" style={{ paddingLeft: 8 + stepOf(depth) }}>
				<span role="img" aria-label={statusWord(shows)} className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
					<Mark status={shows} read={quiet} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex min-w-0 items-center gap-2">
						<Link
							to="/threads/$id"
							params={{ id }}
							data-cut
							dir="auto"
							className={cn(
								"min-w-0 flex-1 truncate text-body outline-none touch:min-h-0! after:absolute after:inset-0 after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-accent",
								n ? tone(n) : status === "failed" ? "text-text-1" : status === "working" ? "text-text-2" : "text-text-3",
							)}
						>
							{title}
						</Link>
						{pr && <span role="img" aria-label={prLabel(pr)} className="flex"><PrMark tone={pr.tone} /></span>}
						{n && !link && !asksNow(n) && wantsYou(n, false) && <KinFix n={n} />}
						{time && <span className="w-7 shrink-0 text-right text-meta text-text-3 tabular-nums">{time}</span>}
					</span>
					{phone && !named && n && !asksNow(n) && news && <span dir="auto" className="line-clamp-2 text-meta text-text-2">{news}</span>}
					{named && <span className="truncate text-meta text-text-3">{[n?.thread.projectName ?? "No project", n && !asksNow(n) && news].filter(Boolean).join(" · ")}</span>}
				</div>
			</div>
		</PanelRow>
	);
}

/** The one step that moves a stuck thread on, at the end of its row: its registered fix, else a message to its agent. */
function KinFix({ n }: { n: ListNode }) {
	const ctx = useNeedsCtx(n, () => {});
	const [sent, setSent] = useState(false);
	const id = fixActionId(n.info.status, causeOf(n));
	const own = id && id !== "needs.open" && id !== "needs.answer" ? entryOf(id, ctx) : null;
	const tell = (text: string) => () => {
		setSent(true);
		orpc.investigations.message.call({ id: n.id, text, mode: "queue", kind: "chat" }).catch((e: unknown) => {
			setSent(false);
			toast({ title: "Message not sent", description: getErrorMessage(e), variant: "destructive" });
		});
	};
	const pr = n.thread.pr;
	const act =
		own && !("separator" in own)
			? { label: id === "needs.signIn" ? "Sign in" : own.label, title: own.label, run: own.onSelect as () => void }
			: pr?.tone === "failing"
				? { label: "Fix", title: `Ask its agent to fix the checks on #${pr.number}`, run: tell(`Checks fail on #${pr.number}. Find the cause, fix it on this branch and push.`) }
				: n.info.status === "failed"
					? { label: "Retry", title: "Ask its agent to try again", run: tell("Try that again.") }
					: null;
	if (!act) return null;
	return (
		<button type="button" aria-disabled={sent} title={act.title} aria-label={`${act.title}: ${n.thread.title ?? "thread"}`} onClick={() => !sent && act.run()} className={cn(ACT, "text-danger")}>
			{sent ? "Sent" : act.label}
		</button>
	);
}
const ACT = "relative z-10 -my-0.5 flex h-6 shrink-0 items-center rounded-control px-1.5 font-medium text-meta outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:text-text-3! touch:-my-2 touch:h-9 touch:min-h-0!";

/** One alarm, one tint: amber waits for an answer, red failed. */
const alarm = (n: ListNode) => (asksNow(n) ? AMBER : "bg-danger/10");

/** Asks the agent that started it to run it again; false when the message did not go. */
const retrySub = (s: SubagentSummary, thread: string) =>
	orpc.investigations.message.call({ id: thread, text: s.state === "failed" ? `The sub-agent "${s.title}" failed. Find out why and try it again.` : `Run the sub-agent "${s.title}" again.`, mode: "queue", kind: "chat" }).then(() => true, (e: unknown) => {
		toast({ title: "Message not sent", description: getErrorMessage(e), variant: "destructive" });
		return false;
	});
/** A failed sub-agent is retried by the agent that started it. */
function SubRetry({ s, thread, className }: { className?: string; s: SubagentSummary; thread: string }) {
	const [sent, setSent] = useState(false);
	const failed = s.state === "failed";
	const off = s.state === "running";
	const say = off ? "Still running" : `Ask the main agent to ${failed ? "retry" : "run"} ${s.title}${failed ? "" : " again"}`;
	return (
		<button
			type="button"
			aria-disabled={sent || off}
			title={say}
			aria-label={say}
			onClick={() => {
				if (sent || off) return;
				setSent(true);
				void retrySub(s, thread).then((went) => !went && setSent(false));
			}}
			className={cn(ACT, "my-0!", failed ? "text-danger" : "text-text-2", off && "opacity-45", className)}
		>
			{sent ? "Sent" : "Retry"}
		</button>
	);
}
const FailedSub = ({ s, thread, onOpen }: { s: SubagentSummary; thread: string; onOpen: (id: string) => void }) => (
	<div className="relative rounded-control bg-danger/10 [&_[data-cut]]:mr-11">
		<SubRetry s={s} thread={thread} className="absolute! top-1/2 right-11 -translate-y-1/2" />
		<SubRow home={thread} brief r={{ item: s, id: s.sessionId, depth: 0, hasChildren: false, open: false, worstBelow: null }} kids={0} parent={undefined} onOpen={onOpen} />
	</div>
);

/** The phone's and the rail's list: the same threads their two counts add up. */
export function F2WantList() {
	const { asks } = useThreadListModel();
	const want = useWanted();
	return (
		<div className="flex flex-col gap-1" data-testid="needs-list">
			{([["question", "Questions", (n: ListNode) => n.info.status === "question"], ["approval", "Approvals", (n: ListNode) => n.info.status === "approval"], ["failed", "To look at", (n: ListNode) => !asksNow(n)]] as const).map(([s, word, is]) => {
				const of = want.filter(is);
				return of.length > 0 && (
					<section key={s} aria-label={`${word}: ${of.length}`} className="flex flex-col gap-1 not-first:mt-2">
						<h3 className="m-0 flex h-6 items-center gap-2 px-2 font-medium text-meta text-text-3"><StatusMark status={oneMark(s, of)} /><span className="flex-1">{word}</span><span className="tabular-nums">{of.length}</span></h3>
						{of.map((n) => (
							<div key={n.id} className={cn("rounded-control", alarm(n))}>
								<KinRow named n={n} entry={asks.get(n.id)?.[0]} count={asks.get(n.id)?.length ?? 0} />
							</div>
						))}
					</section>
				);
			})}
			{want.length === 0 && <p className="m-0 px-2 py-1.5 text-body text-text-3">Nothing needs you</p>}
		</div>
	);
}

const CountRow = ({ icon: Icon, text, end, open, onClick }: { end?: ReactNode; icon: typeof Bot; text: string; open?: boolean; onClick: () => void }) => (
	<button type="button" onClick={onClick} aria-expanded={open} className="flex h-7 items-center gap-2 rounded-control px-2 text-left text-body text-text-2 hover:bg-row-hover hover:text-text-1 touch:h-11">
		<span className="flex size-4 shrink-0 items-center justify-center">
			<Icon aria-hidden className="size-3.5 text-text-3" />
		</span>
		<span className="flex-1 whitespace-nowrap">{text}</span>
		{end}
		<ChevronRight aria-hidden className={cn("size-3.5 text-text-3", open && "rotate-90")} />
	</button>
);
/** How many are in each state, in one order everywhere; the parts add up to the total beside them. */
const Tally = ({ of, plain = false }: { /** Of sub-agents, which are never idle or stuck. */ plain?: boolean; of: readonly (readonly [ThreadStatus | "read", number, string?])[] }) => (
	<span className="flex shrink-0 items-center text-meta text-text-3 tabular-nums">
		{of.map(([s, c, words]) => {
			const say = words || `${c} ${statusWord(s === "read" ? "done" : s)}`;
			return <span key={s} role="img" aria-label={say} title={say} className="group/tally flex items-center gap-0.5 pl-1.5 [&_svg]:size-3.5"><span className={cn("flex", c === 0 && "opacity-45 grayscale")}><Mark status={s === "read" ? "done" : s} read={s === "read" || s === "stopped"} /></span><span className="min-w-[2ch] group-last/tally:min-w-0">{c}</span></span>;
		})}
	</span>
);
/** The bar's own two groups, then what runs and what is finished: four at most, so they fit one line. */
const tallyThreads = (f: Family) => {
	const count = (is: (n: ListNode) => boolean) => f.tree.filter((r) => is(r.item)).length;
	// Said in the words its rows carry: "2 Failed, 1 Blocked".
	const words = (is: (n: ListNode) => boolean) => [...f.tree.filter((r) => is(r.item)).reduce((m, r) => { const w = statusWord(r.item.info.status); return m.set(w, (m.get(w) ?? 0) + 1); }, new Map<string, number>())].map(([w, c]) => `${c} ${w}`).join(", ");
	const asks = count(asksNow);
	const stuck = (n: ListNode) => !asksNow(n) && ["failed", "blocked", "stopped", "limited", "interrupted"].includes(n.info.status);
	// A thread that waits on its own timer or watch is still at it.
	const busy = (n: ListNode) => n.info.status === "working" || n.info.status === "waiting";
	const rest = (n: ListNode) => !asksNow(n) && !stuck(n) && !busy(n);
	const mark = (usual: ThreadStatus, is: (n: ListNode) => boolean) => oneMark(usual, f.tree.map((r) => r.item).filter(is));
	return [[mark("question", asksNow), asks, words(asksNow)], [mark("failed", stuck), count(stuck), words(stuck)], [mark("working", busy), count(busy), words(busy)], ["read", count(rest) + (f.open ? 0 : f.done.length), f.open ? words(rest) : `${f.done.length} Settled`]] as const;
};
const tallySubs = (subs: readonly SubagentSummary[]) => {
	const count = (s: SubagentSummary["state"]) => subs.filter((x) => x.state === s).length;
	return [["working", count("running")], ["failed", count("failed")], ["read", count("completed")], ["stopped", count("cancelled")]] as const;
};
/** While the panel's own list stands beside the box, only a failure shows: a search there can hide it. */
const SubEnd = ({ family: { subagents, failedSubs } }: { family: Family }) => (
	<>
		<span className="[html:has([data-testid=f2-history])_&]:hidden"><Tally plain of={tallySubs(subagents)} /></span>
		{failedSubs.length > 0 && <span className="hidden [html:has([data-testid=f2-history])_&]:flex"><StatusMark status="failed" /></span>}
	</>
);
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The Details tab's family: the same threads the box counts, once each, as a tree with its answers in place. */
export function F2Box({ threadId, links, onOpen }: { threadId: string; links: ThreadLinks; onOpen: (id: string) => void }) {
	const family = useFamily(threadId, links);
	const { tree, busySubs, failedSubs, done, subagents, byId, asks, place, open } = family;
	const [all, setAll] = useState(true);
	const [old, setOld] = useState(false);
	const settled = (n: ListNode) => !tree.some((r) => r.id === n.id);
	return (
		<div className="flex flex-col" data-testid="f2-box">
			{subagents.length > 0
				? <CountRow icon={Bot} text={many(subagents.length, "sub-agent")} end={<SubEnd family={family} />} onClick={() => onOpen("*")} />
				: <CardRow row={none("subs", Bot, "No sub-agents")} />}
			{failedSubs.slice(0, 3).map((s) => <FailedSub key={s.sessionId} thread={family.id} s={s} onOpen={onOpen} />)}
			{busySubs.map((r) => (
				<SubRow key={r.id} home={threadId} brief r={r} kids={subagents.filter((s) => s.parentSessionId === r.id).length} parent={undefined} onOpen={onOpen} />
			))}
			{open > 0 && (
				<div className="flex flex-col gap-px">
					<CountRow icon={ListTree} text={many(open, "thread")} end={<Tally of={tallyThreads(family)} />} open={all} onClick={() => setAll((o) => !o)} />
					{all && tree.map((r, i) => {
						const n = r.item;
						const before = tree.slice(0, i).reverse().find((x) => x.depth === 0);
						// A gap where the top rows change from one state to the next.
						const gap = r.depth === 0 && before && place(before.item) !== place(n);
						return (
							<div key={r.id} className={cn("rounded-control", gap && "mt-2", wantsYou(n, settled(n)) && alarm(n))}>
								<KinRow n={n} depth={r.depth} entry={asks.get(n.id)?.[0]} count={asks.get(n.id)?.length ?? 0} />
							</div>
						);
					})}
				</div>
			)}
			{open === 0 && done.length === 0 && <CardRow row={none("threads", ListTree, "No threads")} />}
			<div className={cn("flex flex-col", open > 0 && "mt-3")}>
				{done.length > 0 && <CountRow icon={ListTree} text={`${done.length} settled`} open={old} onClick={() => setOld((o) => !o)} />}
				{old && done.map((l) => <KinRow settled key={l.id} n={byId.get(l.id)} link={l} />)}
			</div>
		</div>
	);
}

export const wantLabel = (answer: number, look: number) => [answer && `${answer} to answer`, look && `${look} ${look === 1 ? "needs" : "need"} a look`].filter(Boolean).join(", ");
/** Two digits would outgrow the icon it sits on; the list has the exact number. */
export const capped = (n: number) => (n > 9 ? "9+" : String(n));
/** One number for all that wants the person, in the colour of the most pressing. Its list says which kind. */
export function F2Counts({ countClassName }: { countClassName?: string | undefined }) {
	const { answer, look } = useWantCounts();
	return <><StatusMark status={answer ? "question" : "failed"} /><span className={countClassName}>{capped(answer + look)}</span></>;
}

/** Under an opened sub-agent's name: its state, age and model, then why it failed. */
export function F2SubFacts({ threadId, agent, at }: { threadId: string; agent: { sessionId: string; state: SubagentSummary["state"] }; at?: SubagentSummary | undefined }) {
	const f = useSubFacts()[agent.sessionId];
	const age = at && (agent.state === "running" ? took(at) : `${subAge(at)} ago`);
	const all = (
		<div className="flex flex-col">
			<div className="-mt-1 flex h-6 items-center gap-2 touch:h-9">
			<p className={cn("m-0 min-w-0 flex-1 truncate pl-6 text-meta", agent.state === "failed" ? "text-danger" : "text-text-3")}>
				{statusWord(SUB[agent.state])}
				<span className="text-text-3">{[null, age, f?.model && niceModel(f.model)].filter((x) => x !== undefined).join(" · ")}</span>
			</p>
			{at && <SubRetry s={at} thread={threadId} />}
			</div>
			<section aria-label="Result" className={cn("my-1.5 max-h-[40vh] overflow-y-auto rounded-control px-2.5 py-2", f?.result ? "text-text-1" : "text-text-3", agent.state === "failed" ? "bg-danger/10" : "bg-surface-2")}>
				<p dir="auto" className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{f?.result ?? (agent.state === "running" ? "No result yet" : "No result")}</p>
			</section>
		</div>
	);
	return at ? <Surface id="subagent.node" ctx={subCtx(at, threadId)}>{all}</Surface> : all;
}

/** The page's title offers the menu its row does. */
export const F2Title = ({ thread, children }: { thread: ThreadRow | undefined; children: ReactElement }) =>
	f2Mode() && thread ? <ThreadContextMenu thread={thread} {...(sidebarSettle.run ? { onSettle: () => sidebarSettle.run?.(thread) } : {})}>{children}</ThreadContextMenu> : children;

interface HistoryPlace { q: string; top: number; row: string | null }
const historyAt = new Map<string, HistoryPlace>();
/** Puts focus on the row a sub-agent was opened from, when its list is already on screen. */
let landInHistory: (() => void) | null = null;
/** Every sub-agent as a tree, newest first, live branches open. */
export function F2History({
	threadId,
	subagents,
	open,
	setOpen,
	onOpen,
}: {
	threadId: string;
	subagents: readonly SubagentSummary[];
	open: ReadonlySet<string> | null;
	setOpen: (o: ReadonlySet<string>) => void;
	onOpen: (id: string) => void;
}) {
	const facts = useSubFacts();
	const key = subagents.map((s) => s.sessionId).sort()[0] ?? "";
	const [q, setQ] = useState(() => historyAt.get(key)?.q ?? "");
	const box = useRef<HTMLDivElement>(null);
	const keep = (more: Partial<HistoryPlace>) => historyAt.set(key, { q, top: 0, row: null, ...historyAt.get(key), ...more });
	// Back from one sub-agent lands on the same words, scroll and row.
	useLayoutEffect(() => {
		const at = historyAt.get(key);
		if (!at || !box.current) return;
		box.current.scrollTop = at.top;
		if (at.row) box.current.querySelector<HTMLElement>(`[data-sub="${CSS.escape(at.row)}"] [data-open-sub]`)?.focus({ preventScroll: true });
	}, [key]);
	useEffect(() => {
		landInHistory = () => {
			const row = historyAt.get(key)?.row;
			const el = row && box.current?.querySelector<HTMLElement>(`[data-sub="${CSS.escape(row)}"] [data-open-sub]`);
			if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); }
		};
		return () => { landInHistory = null; };
	}, [key]);
	const newest = [...subagents].sort((a, b) => Number(!b.endedAt) - Number(!a.endedAt) || (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt));
	const everything = new Set(subagents.map((s) => s.sessionId));
	const now = open ?? new Set(subTree(newest, everything).filter((r) => r.worstBelow).map((r) => r.id));
	const byId = new Map(subagents.map((s) => [s.sessionId, s]));
	const hits = new Set<string>();
	const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const direct = new Set<string>();
	if (words.length)
		for (const s of subagents) {
			const f = facts[s.sessionId];
			const text = `${s.title} ${f?.result ?? ""} ${f?.model ? niceModel(f.model) : ""}`.toLowerCase();
			if (!words.every((w) => text.includes(w))) continue;
			direct.add(s.sessionId);
				for (let p: SubagentSummary | undefined = s; p && !hits.has(p.sessionId); p = p.parentSessionId ? byId.get(p.parentSessionId) : undefined)
					hits.add(p.sessionId);
		}
	const openSub = (id: string) => {
		keep({ top: box.current?.scrollTop ?? 0, row: id });
		onOpen(id);
	};
	const move = (e: KeyboardEvent<HTMLElement>) => {
		const all = [...(box.current?.querySelectorAll<HTMLElement>(words.length ? "[data-open-sub][data-hit]" : "[data-open-sub]") ?? [])];
		const at = all.indexOf(document.activeElement as HTMLElement);
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const next = at + (e.key === "ArrowDown" ? 1 : -1);
			if (next < 0) input.current?.focus();
			else all[Math.min(next, all.length - 1)]?.focus();
		} else if (e.key === "Enter" && at < 0) {
			const first = rows.find((r) => direct.has(r.id));
			if (first) openSub(first.id);
		}
	};
	const input = useRef<HTMLInputElement>(null);
	const rows = q.trim() ? subTree(newest.filter((s) => hits.has(s.sessionId)), everything) : subTree(newest, now);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the arrows move between the search and its rows
		<div className="flex min-h-0 flex-1 flex-col outline-none" data-testid="f2-history" onKeyDown={move} data-f2-land="list" tabIndex={-1}>
			<input ref={input} value={q} onChange={(e) => { setQ(e.target.value); keep({ q: e.target.value, top: 0, row: null }); }} placeholder="Find a sub-agent" aria-label="Find a sub-agent" className="mx-2 my-2 h-8 rounded-control bg-surface-2 px-2 text-body text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
			<div ref={box} className="@container/subs min-h-0 flex-1 overflow-y-auto px-1">
				{rows.map((r) => (
					<SubRow
						key={r.id}
						thread={threadId}
						find={direct.has(r.id) ? words : undefined}
						dim={words.length > 0 && !direct.has(r.id)}
						r={r}
						kids={subagents.filter((s) => s.parentSessionId === r.id).length}
						parent={r.item.parentSessionId ? byId.get(r.item.parentSessionId)?.title : undefined}
						onOpen={openSub}
						onFlip={() => {
							const next = new Set(now);
							if (!next.delete(r.id)) next.add(r.id);
							setOpen(next);
						}}
					/>
				))}
				{rows.length === 0 && <p className="m-0 flex items-center gap-2 px-2 py-4 text-text-3">No match<button type="button" onClick={() => { setQ(""); keep({ q: "", top: 0, row: null }); input.current?.focus(); }} className={cn(ACT, "text-accent")}>Clear</button></p>}
			</div>
			<div className="flex h-8 shrink-0 items-center gap-3 px-3 text-meta text-text-3 tabular-nums">
				<Tally plain of={tallySubs(words.length ? subagents.filter((s) => direct.has(s.sessionId)) : subagents)} />
				<span className="flex-1 text-right">{words.length ? `${direct.size} of ` : ""}{many(subagents.length, "sub-agent")}</span>
			</div>
		</div>
	);
}

export const F2Back = ({ path, onBack, to = "All sub-agents" }: { to?: string; path: readonly string[]; onBack: () => void }) => (
	<button type="button" data-f2-land onClick={() => { onBack(); setTimeout(() => landInHistory?.(), 120); }} className="flex h-9 shrink-0 items-center gap-2 px-3 text-left text-body text-text-3 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
		<ArrowLeft aria-hidden className="size-4 shrink-0" />
		<span className="min-w-0 truncate">{to}{path.map((p) => ` › ${p}`).join("")}</span>
	</button>
);

/** The titles above one sub-agent, outermost first. */
export function f2Path(subs: readonly SubagentSummary[], id: string): string[] {
	const byId = new Map(subs.map((s) => [s.sessionId, s]));
	const out: string[] = [];
	const seen = new Set<string>();
	for (let p = byId.get(id)?.parentSessionId; p && !seen.has(p); p = byId.get(p)?.parentSessionId) {
		seen.add(p);
		const t = byId.get(p)?.title;
		if (t) out.unshift(t);
	}
	return out;
}

/** Open pull requests show, or the newest finished one when none is open; the rest wait behind one line. */
export function F2Cap<T extends { state: string }>({ items, children, unfold = false }: { /** Asked for by "N more": the whole list, open. */ unfold?: boolean; items: T[]; children: (shown: T[]) => ReactNode }) {
	const [all, setAll] = useState(unfold);
	useEffect(() => { if (unfold) setAll(true); }, [unfold]);
	if (!f2Mode()) return children(items);
	const opened = items.filter((p) => p.state !== "merged" && p.state !== "closed");
	const live = opened.length > 0 ? opened : items.slice(0, 1);
	const past = items.length - live.length;
	return (
		<>
			{(live.length > 0 || all) && children(all ? items : live)}
			{past > 0 && (
				<button type="button" aria-expanded={all} onClick={() => setAll((o) => !o)} className="flex h-7 items-center gap-1 rounded-control px-2 text-left text-meta text-text-3 hover:bg-surface-3 hover:text-text-1">
					<ChevronRight aria-hidden className={cn("size-3", all && "rotate-90")} />
					{past} {opened.length > 0 ? "" : "more "}merged or closed
				</button>
			)}
		</>
	);
}

/** Flips the list between the versions under review. */
export function F2Switch() {
	const on = f2Mode();
	return (
		<div role="group" aria-label="Sidebar version" className="mx-1 flex rounded-control bg-surface-2 p-0.5 text-meta">
			{([[null, "Today"], ["line", "New + line"], ["plain", "New, no line"]] as const).map(([v, label]) => (
				<button
					key={label}
					type="button"
					aria-pressed={on === v}
					onClick={() => {
						if (v) localStorage.setItem("f2", v);
						else localStorage.removeItem("f2");
						location.reload();
					}}
					className={cn("h-6 flex-1 rounded-control text-text-3 hover:text-text-1", on === v && "bg-surface-3 text-text-1")}
				>
					{label}
				</button>
			))}
		</div>
	);
}

const BOX_KEY = "f2box";
/** Whether the person folded the floating box away; it stays that way on every thread. */
export function useBoxOpen() {
	const [open, setOpen] = useState(() => typeof localStorage === "undefined" || localStorage.getItem(BOX_KEY) !== "off");
	return [open, () => setOpen((o) => { localStorage.setItem(BOX_KEY, o ? "off" : "on"); return !o; })] as const;
}

type BoxPr = { number: number; tone: PrTone; checks?: PrChecks | null | undefined; title?: string | null | undefined } & Partial<Pick<PullRequest, "review" | "mergeState" | "conflicts" | "checkRuns">>;
/** What is wrong, by name: the checks that failed, or what it waits for. */
export const prCause = (pr: BoxPr) => {
	const names = [...new Set(pr.checkRuns?.filter((c) => c.state === "failing" && !c.cancelled).map((c) => c.name))];
	if (pr.tone === "failing" && names.length) return `${names.join(", ")} failed`;
	if (pr.tone !== "attention") return prNews(pr);
	if (pr.conflicts || pr.mergeState === "conflicts") return "Merge conflict";
	if (pr.review === "changes_requested") return REVIEW_WORD.changes_requested ?? null;
	const merge = pr.mergeState && MERGE_WORD[pr.mergeState];
	return merge && merge[1] === "attention" ? merge[0] : prNews(pr);
};
type StepRow = "branch" | "changes" | "pr";
/** Which row a Git step belongs to: it sits where its fact is. */
const STEP_ROW: Partial<Record<GitAction, StepRow>> = {
	commit: "changes", push: "branch", publish: "branch", update: "branch", compare: "branch", createBranch: "branch", branchAndPush: "branch", restoreBranch: "branch", reread: "branch",
	createPr: "pr", markReady: "pr", fixChecks: "pr", resolveConflicts: "pr",
};
interface Step { control: ReactNode; row: StepRow | null; id: GitAction | null }
const stepOn = (row: DetailsRow | false | undefined, id: GitAction | null | undefined): Step | null => (row ? { control: row.control, id: id ?? null, row: (id && STEP_ROW[id]) || null } : null);
/** A row with its one step at the end, as plain coloured words. */
const Acts = ({ step, on, idle, end, children }: { /** Stands where the step would. */ end?: ReactNode;  /** The dim word, when it is not the row's usual one. */ idle?: string | undefined; step: Step | null; on: StepRow; children: ReactNode }) =>
	step?.row === on ? (
		<div className={cn("flex min-w-0 items-center rounded-control [&_[data-tone]]:bg-transparent!", "has-[[data-tone=failing]]:bg-danger/10 has-[[data-tone=attention]]:bg-[oklch(0.972_0.028_88)] dark:has-[[data-tone=attention]]:bg-warn/8")} data-testid={`f2-step-${on}`}>
			<div className="min-w-0 flex-1">{children}</div>
			<div className={cn("shrink-0 [&>*]:px-0 [&_button[aria-label^=More]]:hidden [&_fieldset]:hidden [&_svg]:hidden", "[&_[data-action]]:border-transparent! [&_[data-action]]:bg-transparent! [&_[data-action]]:px-2! [&_[data-action]]:font-medium! [&_[data-action]]:text-meta! [&_[data-action]]:shadow-none! [&_[data-action]:hover]:bg-surface-3!", step.id === "fixChecks" || step.id === "resolveConflicts" ? "[&_[data-action]]:text-danger!" : "[&_[data-action]]:text-accent!")}>{step.control}</div>
		</div>
	) : (
		<div className="flex min-w-0 items-center">
			<div className="min-w-0 flex-1">{children}</div>
			{end || <Idle say={idle ?? IDLE[on][0]} why={!idle ? IDLE[on][1] : step?.row ? `${IDLE[step.row][0]} first` : "No commits to open one from"} />}
		</div>
	);
const IDLE: Record<StepRow, readonly [string, string]> = { branch: ["Push", "Nothing to push"], changes: ["Commit", "Nothing to commit"], pr: ["Fix", "Nothing to fix"] };
/** Holds an action's place while there is nothing for it to do. */
const Idle = ({ say, why }: { say: string; why: string }) => (
	<button type="button" disabled title={why} className="flex h-6 shrink-0 items-center rounded-control px-2 font-medium text-meta text-text-3 opacity-45 touch:min-h-0!">{say}</button>
);
/** The other Git steps, one press away beside the Code label. */
const MoreGit = ({ step }: { step: Step | null }) => !step ? (
	<button type="button" disabled aria-label="More Git actions" className="flex h-7 items-center px-2 text-text-3 opacity-40"><ChevronDown aria-hidden className="size-3.5" /></button>
) : (
	<div className="[&>*]:px-0 [&_[data-action]]:hidden [&_button[aria-label^=More]]:border-transparent! [&_button[aria-label^=More]]:bg-transparent! [&_button[aria-label^=More]]:text-text-3! [&_button[aria-label^=More]]:shadow-none!">{step.control}</div>
);
/** A pull request that fails or waits is put right by the thread's agent. */
function PrFix({ pr, thread }: { pr: BoxPr; thread: string }) {
	const [sent, setSent] = useState(false);
	const why = prCause(pr);
	const say = `Ask the agent to fix #${pr.number}${why ? `: ${why}` : ""}`;
	return (
		<button
			type="button"
			aria-disabled={sent}
			title={say}
			aria-label={say}
			onClick={() => {
				if (sent) return;
				setSent(true);
				orpc.investigations.message.call({ id: thread, text: `#${pr.number} needs work${why ? ` (${why})` : ""}. Find the cause, fix it on its branch and push.`, mode: "queue", kind: "chat" }).catch((e: unknown) => {
					setSent(false);
					toast({ title: "Message not sent", description: getErrorMessage(e), variant: "destructive" });
				});
			}}
			className={cn(ACT, "my-0! px-2 text-danger")}
		>
			{sent ? "Sent" : "Fix"}
		</button>
	);
}
const inTrouble = (pr: BoxPr | undefined) => pr?.tone === "failing" || pr?.tone === "attention";

/**
 * The floating box: the same blocks and rows, in the same places, on every thread. A fact the thread
 * lacks is a dim stand-in, so what differs is what stands out; only the list at the foot changes length.
 */
const BOX_ROWS = 7;
export const F2SubMark = ({ state }: { state: SubagentSummary["state"] }) => <Mark status={SUB[state]} read={state === "completed" || state === "cancelled"} />;

export interface BoxNotes { sandbox?: string | null; tools?: string | null; allowed?: boolean; /** Unset until it is known whether this device may; null when it may not. */ onRevoke?: (() => void) | null | undefined }
/** What holds for this thread only sometimes: last in its block, so the rows above keep their places. */
function NoteRow({ icon: Icon, text, title, warn = false, act }: { icon: typeof Bot; text: string; title: string; warn?: boolean; act?: ReactNode }) {
	return (
		<div title={title} className={cn("flex h-7 min-w-0 items-center gap-2 rounded-control px-2 text-body touch:h-11")}>
			<Icon aria-hidden className={cn("size-4 shrink-0 p-px", warn ? "text-warn" : "text-text-3")} />
			<span className="min-w-0 flex-1 truncate text-text-1">{text}</span>
			{act}
		</div>
	);
}

export function F2Card({ notes, failed, retry, rows, family, pr, others = [], step: next, changes, known, onOpen, bare = false, prMenu }: {
	notes?: BoxNotes | undefined;
	/** A pull request's own menu, the same one its tab offers. */
	prMenu?: ((id: string) => MenuEntry[]) | undefined;
	/** The thread did not load: what is not known says so. */
	failed?: (() => void) | undefined;
	/** Set when the threads under it did not load. */
	retry?: (() => void) | undefined;
	/** Its other pull requests. */
	others?: readonly (BoxPr & { id: string; title?: string | null })[];
	step?: GitAction | null | undefined;
	rows: readonly DetailsRow[] | null;
	family: Family;
	pr?: BoxPr | undefined;
	changes?: { added: number; removed: number } | null | undefined;
	/** What the sidebar already knows, shown while the rest loads. */
	known?: ThreadRow | undefined;
	onOpen: (id: string) => void;
	bare?: boolean;
}) {
	const { shows } = useBoxPrefs();
	const room = useMediaQuery(PHONE) ? 5 : BOX_ROWS;
	const [allPrs, setAllPrs] = useState(false);
	const more = others.length;
	const { failedSubs, busySubs, subagents, loaded } = family;
	const row = (id: string) => rows?.find((r) => r.id === id && !r.quiet);
	const step = stepOn(shows("git") && row("actions"), (next === "createBranch" && row("branch")) || (next === "createPr" && pr) ? null : next);
	// Threads it started stand under it in the sidebar, so the box lists only its sub-agents.
	const lines = [
		...failedSubs.map((s) => <FailedSub key={s.sessionId} thread={family.id} s={s} onOpen={onOpen} />),
		...busySubs.map((r) => <SubRow key={r.id} home={family.id} brief r={r} kids={subagents.filter((s) => s.parentSessionId === r.id).length} parent={undefined} onOpen={onOpen} />),
	];
	const most = lines.length > room ? room - 1 : room;
	const rest = Math.max(0, lines.length - most);
	const place = row("place");
	const workspace = [
		shows("place") && (rows ? <CardRow key="place" row={place ? { ...place, value: undefined } : none("place", FolderGit2, "No folder")} /> : known?.projectName ? <CardRow key="place" row={{ ...none("place", FolderGit2, known.projectName), quiet: false }} /> : <Wait key="place" icon={FolderGit2} />),
		shows("machine") && row("machine") && <CardRow key="machine" row={row("machine") as DetailsRow} />,
	].filter(Boolean);
	const code = [...codeRows({ rows, changes, shows, step, known }), shows("pr") && (rows || known ? <Acts key="pr" step={step} on="pr" end={rows && pr && inTrouble(pr) && <PrFix pr={pr} thread={family.id} />} idle={(rows ? pr : known?.pr) ? undefined : "Create PR"}><OwnPr pr={rows ? pr : (known?.pr ?? undefined)} more={rows ? more : (known?.pr?.count ?? 1) - 1} row={row("pr")} inside={others.some((p) => p.tone === "failing") ? "failed" : others.some((p) => p.tone === "attention") ? "question" : null} open={allPrs} onMore={() => setAllPrs((o) => !o)} /></Acts> : <Acts key="pr" step={null} on="pr" idle="Create PR"><Wait icon={GitPullRequest} /></Acts>), ...(allPrs ? others.map((p) => (
		<ContextMenu key={p.id} label={`#${p.number} actions`} entries={prMenu?.(p.id) ?? []}>
		<div className={cn("flex min-w-0 items-center rounded-control", p.tone === "failing" ? "bg-danger/10" : p.tone === "attention" && AMBER)}>
		<button type="button" title={[prCause(p), p.title].filter(Boolean).join(" · ")} onClick={() => onOpen(`pr:${p.id}`)} className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left text-body outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent touch:h-11">
			<PrMark tone={p.tone} className="size-4 shrink-0 justify-center" />
			<span className="shrink-0 text-text-1">#{p.number}</span>
			<span dir="auto" className="min-w-0 truncate text-text-2">{(inTrouble(p) && prCause(p)) || p.title}</span>
		</button>
		{inTrouble(p) && <PrFix pr={p} thread={family.id} />}
		</div>
		</ContextMenu>
	)) : [])].filter(Boolean);
	const agents = [
		shows("context") && <ContextLine key="context" id={family.id} />,
		shows("limits") && <LimitLine key="limits" id={family.id} />,
		shows("schedule") && <ScheduleLine key="schedule" id={family.id} known={known} />,
		shows("subs") && (subagents.length > 0
			? <CountRow key="subs" icon={Bot} text="Sub-agents" end={<SubEnd family={family} />} onClick={() => onOpen("*")} />
			: retry ? <CardRow key="subs" row={{ ...none("subs", Bot, "Not loaded. Retry"), quiet: false, onOpen: failed ?? retry }} /> : loaded ? <CardRow key="subs" row={none("subs", Bot, "No sub-agents")} /> : <Wait key="subs" icon={Bot} />),
		shows("subs") && lines.length > 0 && (
			<div key="live" className="mt-1.5 flex flex-col gap-px [html:has([data-testid=f2-history])_&]:hidden" data-testid="f2-card-live">
				{lines.slice(0, most)}
				{rest > 0 && <button type="button" onClick={() => onOpen("*")} className="flex h-7 items-center rounded-control pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-11">{rest} more</button>}
			</div>
		),
		notes?.sandbox && <NoteRow key="sandbox" warn icon={ShieldOff} text="No sandbox" title={notes.sandbox} />,
		notes?.tools && <NoteRow key="tools" warn icon={Unplug} text="Tools not connected" title={notes.tools} />,
		notes?.allowed && <NoteRow key="allowed" icon={Split} text="May start threads" title="You let agents start threads from here without asking" act={notes.onRevoke !== null && <button type="button" disabled={!notes.onRevoke} onClick={notes.onRevoke} className={cn(ACT, "-mr-2 my-0! px-2 text-accent disabled:text-text-3 disabled:opacity-45")}>Revoke</button>} />,
	].filter(Boolean);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: only notes whether the reader is in the box
		<Unread.Provider value={failed ?? retry ?? null}>
		<div className="contents">
		<Blocks
			className={cn("flex max-h-[min(38rem,calc(100vh-9rem))] flex-col max-md:max-h-[calc(100dvh-9rem)] overflow-y-auto overscroll-contain", HUSH, "rounded-pool bg-surface-2", !bare && "shadow-(--shadow-raised)")}
			blocks={{
				...(workspace.length ? { workspace: { body: workspace, end: shows("place") && <div className="mr-0.5">{place?.value ?? <button type="button" disabled title="No folder" className="flex h-7 items-center gap-1 px-1.5 text-meta text-text-3 opacity-45"><FolderOpen aria-hidden className="size-3.5" />Open<ChevronDown aria-hidden className="ml-2 size-3.5" /></button>}</div> } } : {}),
				...(code.length ? { code: { body: code, end: <MoreGit step={step} /> } } : {}),
				...(agents.length ? { agents: { body: agents } } : {}),
			}}
		/>
		</div>
		</Unread.Provider>
	);
}

const factEnd = (tone: string, text: string) => <span className={cn("text-meta tabular-nums", tone)}>{text}</span>;
/** The same reading as the mark under the message box; pressing it opens that mark's breakdown. */
function ContextLine({ id }: { id: string }) {
	const inv = useInvestigation(id);
	const u = inv.data?.usage;
	if (!inv.data) return <Wait icon={Layers} />;
	if (!u) return <CardRow row={none("context", Layers, "No context reported")} />;
	const percent = meterPercent(u.used, u.size);
	const auto = HARNESS_REGISTRY[inv.data.harness as HarnessId]?.autoCompactPercent;
	const near = !!auto && percent >= auto - 10;
	return <CardRow row={{ ...none("context", Layers, "Context"), quiet: false, onOpen: openContextMeter, value: factEnd(near ? "text-warn" : "text-text-3", `${tokenCount(u.used)}/${tokenCount(u.size)}`) }} />;
}
/** The plan window with the least left; the others are in its hint. */
function LimitLine({ id }: { id: string }) {
	const navigate = useNavigate();
	const agent = useInvestigation(id).data?.harness;
	const limits = useUsageLimits(!!agent);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
	if (limits.isError) return <CardRow row={{ ...none("limits", Gauge, "Not loaded. Retry"), quiet: false, onOpen: () => void limits.refetch() }} />;
	if (!agent || !limits.data) return <Wait icon={Gauge} />;
	const mine = limits.data.agents.find((a) => a.agent === agent);
	const all = (mine?.windows ?? []).filter((w) => w.usedPercent !== null && !(w.resetsAt && Date.parse(w.resetsAt) <= now));
	const w = [...all].sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];
	if (!w) return <CardRow row={none("limits", Gauge, mine?.empty === "not-reported" ? "No plan limits" : "Limits not read yet")} />;
	const state = usageWindowState(w);
	return (
		<div title={all.map((x) => warnHint(x, now)).join("\n")}>
			<CardRow row={{ ...none("limits", Gauge, windowLabel(w)), quiet: false, onOpen: () => void navigate({ to: "/settings", search: { tab: "usage" } }), value: factEnd(state === "full" ? "text-danger" : state === "near" ? "text-warn" : "text-text-3", `${Math.round(percentLeft(w.usedPercent) ?? 0)}% left`) }} />
		</div>
	);
}

/** How the two readings above stand, for the Details button while the box is closed. */
export function useNearLimit(id: string | undefined): "failed" | "question" | null {
	const { shows } = useBoxPrefs();
	const inv = useInvestigation(id ?? "").data;
	const limits = useUsageLimits(!!inv?.harness && !!f2Mode());
	const now = useClock();
	const states = shows("limits") ? (limits.data?.agents.find((a) => a.agent === inv?.harness)?.windows ?? []).filter((w) => w.usedPercent !== null && !(w.resetsAt && Date.parse(w.resetsAt) <= now)).map((w) => usageWindowState(w)) : [];
	if (states.includes("full")) return "failed";
	const auto = inv && HARNESS_REGISTRY[inv.harness as HarnessId]?.autoCompactPercent;
	const u = inv?.usage;
	const full = shows("context") && !!auto && !!u && meterPercent(u.used, u.size) >= auto - 10;
	return full || states.includes("near") ? "question" : null;
}

/** What wakes this thread by itself: the next one when the list knows it, else how many there are. */
function ScheduleLine({ id, known }: { id: string; known?: ThreadRow | undefined }) {
	const held = useQuery(orpc.threads.settlePreview.queryOptions({ input: { id } }));
	const on = known ? statusOf(known).waitingOn : undefined;
	const n = held.data ? held.data.crons + held.data.wakes : 0;
	const say = on && on.kind !== "pr" ? waitingLine(on) : n > 0 ? many(n, "schedule") : null;
	if (say) return <div title={say}><CardRow row={{ ...none("schedule", CalendarClock, say), quiet: false }} /></div>;
	if (held.isError) return <CardRow row={{ ...none("schedule", CalendarClock, "Not loaded. Retry"), quiet: false, onOpen: () => void held.refetch() }} />;
	return held.data ? <CardRow row={none("schedule", CalendarClock, "No schedule")} /> : <Wait icon={CalendarClock} />;
}

/** Every row opens something, so no row says so with an arrow. */
const HUSH = "[&_svg.lucide-chevron-right]:hidden";
const none = (id: string, icon: DetailsRow["icon"], label: string): DetailsRow => ({ id, group: id, priority: 1, icon, label, quiet: true });

/** The Details tab: the box's own frame with everything opened out, so nothing changes place between them. */
export function F2Tab({ rows, changes, step: next, prs, agents, filter }: { step?: GitAction | null | undefined; rows: readonly DetailsRow[] | null; changes?: { added: number; removed: number } | null | undefined; prs: ReactNode; agents: ReactNode; filter: ReactNode }) {
	const row = (id: string) => rows?.find((r) => r.id === id && !r.quiet);
	const place = row("place");
	const step = stepOn(row("actions"), next === "createBranch" && row("branch") ? null : next);
	return (
		<Blocks
			className="-mx-1.5 flex flex-col [&_[data-testid=details-changes]_svg.lucide-chevron-right]:hidden"
			blocks={{
				workspace: { body: <CardRow row={place ? { ...place, value: undefined } : none("place", FolderGit2, "No folder")} />, end: place?.value },
				code: {
					body: (
						<div id="panel-section-pull-requests" data-testid="panel-section-pull-requests" className="flex flex-col">
							{codeRows({ rows, changes, step, shows: () => true })}
							{prs || <Acts step={step} on="pr"><CardRow row={none("pr", GitPullRequest, "No pull request")} /></Acts>}
						</div>
					),
					end: <MoreGit step={step} />,
				},
				agents: {
					body: (
						<div id="panel-section-threads" className="flex flex-col">
							{agents || <><CardRow row={none("subs", Bot, "No sub-agents")} /><CardRow row={none("threads", ListTree, "No threads")} /></>}
						</div>
					),
					end: filter,
				},
			}}
		/>
	);
}

/** A row whose fact is still loading: its place is held, and it never says "No" before it knows. */
const Unread = createContext<(() => void) | null>(null);
const Wait = ({ icon: Icon }: { icon: typeof Bot }) => { const again = useContext(Unread); return again ? <CardRow row={{ ...none("unread", Icon as DetailsRow["icon"], "Not loaded. Retry"), quiet: false, onOpen: again }} /> : (
	<div className="flex h-7 items-center gap-2 px-2 touch:h-11" aria-busy>
		<span className="flex size-4 items-center justify-center"><Icon aria-hidden className="size-3.5 text-text-3" /></span>
		<Skeleton className="h-2.5 w-24" />
	</div>
); };

/** Branch, then changes: the box and the tab draw the same two rows. */
function codeRows({ rows, changes, shows, step, known }: { step: Step | null; known?: ThreadRow | undefined; rows: readonly DetailsRow[] | null; changes?: { added: number; removed: number } | null | undefined; shows: (id: "branch" | "changes") => boolean }) {
	const row = (id: string) => rows?.find((r) => r.id === id && !r.quiet);
	const changed = !!changes && changes.added + changes.removed > 0;
	const branch = row("branch");
	return [
		shows("branch") && (rows ? <Acts key="branch" step={step} on="branch"><CardRow row={branch ? { ...branch, mono: false } : none("branch", GitBranch, known?.branch ?? "No branch")} /></Acts> : <Acts key="branch" step={null} on="branch">{known?.branch ? <CardRow row={{ ...none("branch", GitBranch, known.branch), quiet: false }} /> : <Wait icon={GitBranch} />}</Acts>),
		shows("changes") && (rows ? <Acts key="changes" step={step} on="changes"><CardRow row={(changed && row("changes")) || none("changes", FileDiff, "No changes")} /></Acts> : <Acts key="changes" step={null} on="changes"><Wait icon={FileDiff} /></Acts>),
	].filter(Boolean);
}

/** The thread's own pull request on one line: always here, its colour says how it is. */
function OwnPr({ pr, more, row, onMore, open = false, inside = null }: { /** The worst state among the ones behind "N more". */ inside?: "failed" | "question" | null;  open?: boolean; onMore: () => void; more: number; pr: BoxPr | undefined; row: DetailsRow | undefined }) {
	if (!pr) return <CardRow row={none("pr", GitPullRequest, "No pull request")} />;
	const trouble = inTrouble(pr);
	const past = pr.tone === "merged" || pr.tone === "closed";
	const line = (
		<button
			type="button"
			onClick={row?.onOpen}
			data-testid="details-pr"
			data-tone={pr.tone}
			title={[prCause(pr), pr.title].filter(Boolean).join(" · ")}
			className={cn("flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-body outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent touch:h-11", trouble && (pr.tone === "failing" ? "bg-danger/10" : AMBER))}
		>
			<PrMark tone={pr.tone} className="size-4 shrink-0 justify-center" />
			<span className={cn("min-w-0 flex-1 truncate", trouble ? "font-medium text-text-1" : past ? "text-text-3" : "text-text-1")}>
				<span className={cn("tabular-nums", prTint(pr.tone))}>#{pr.number}</span> {(more > 0 && pr.tone === "failing" && pr.checks?.failed ? `${pr.checks.failed} failing` : prCause(pr)) ?? (pr.checks?.total ? "Checks passed" : "Open")}
			</span>
		</button>
	);
	return (
		<div className="flex min-w-0 items-center">
			<div className="min-w-0 flex-1">{row?.wrap ? row.wrap(line) : line}</div>
			{more > 0 && (
				<button type="button" onClick={onMore} aria-expanded={open} aria-label={open ? "Show fewer pull requests" : `${more} more pull requests${inside === "failed" ? ", one failing" : inside ? ", one needs attention" : ""}`} className="flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:h-11">
					{!open && inside && <PrMark tone={inside === "failed" ? "failing" : "attention"} />}
					{open ? "Fewer" : `+${more}`}
				</button>
			)}
		</div>
	);
}
