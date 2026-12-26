// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type Artifact,
	type ChipAttrs,
	compareKeys,
	isNeedsYou,
	type LinkTarget,
	type MessageCause,
	parseMessageRefId,
	type Quote,
	type ReferenceRef,
	type ResumeCause,
	type TurnDid,
	withoutStartedByLine,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	Brain,
	CircleCheck,
	FileText,
	FoldVertical,
	ShieldAlert,
	Wrench,
	X,
} from "lucide-react";
import {
	type ComponentPropsWithRef,
	createContext,
	Fragment,
	memo,
	type ReactElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from "@/components/ai/conversation";
import { type MessageLinks, MessageResponse } from "@/components/ai/message";
import {
	type MessageEdit,
	messageCtx,
} from "@/components/investigation/message.actions";
import { errorDetailBlock } from "@/components/investigation/transcript.blocks";
import { Block } from "@/components/kit/Block";
import { Clamp } from "@/components/kit/Clamp";
import { FoldArea } from "@/components/kit/FoldArea";
import { Mark } from "@/components/kit/Mark";
import { MARKS, markLook } from "@/components/kit/marks";
import { ResponseActions } from "@/components/kit/ResponseActionsPart";
import { Status, type StatusKind } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import { ArtifactCard } from "@/components/run/ArtifactCard";
import type { RunStep } from "@/components/run/run-steps";
import { failLine } from "@/components/run/StepCard";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import {
	CitedIn,
	useCitedTurn,
	useCitingThread,
} from "@/components/thread/composer/citations";
import { chipView } from "@/components/thread/composer/editor/chip-kinds";
import { messageQuote } from "@/components/thread/composer/quote-target";
import { rememberPageOpener } from "@/components/thread/panel/PagePane";
import {
	EditableMessage,
	EditProvider,
	type TranscriptEdit,
} from "@/components/thread/rewind-edit";
import { SubagentNode } from "@/components/thread/SubagentNode";
import {
	TurnInputButton,
	TurnInputRow,
	TurnInputs,
	turnInputFold,
} from "@/components/thread/session/TurnInput";
import { useSecondClock } from "@/hooks/use-clock";
import { useToast } from "@/hooks/use-toast";
import { useResolvedLinks } from "@/lib/api/hooks/use-thread-context-orpc";
import { useAppCommand } from "@/lib/app-commands";
import { commandSummary } from "@/lib/ask-command";
import { chipData, fileChipData, placeReferences } from "@/lib/copy-chip";
import { estimateLines } from "@/lib/estimate-lines";
import { sizeWord } from "@/lib/evidence-files";
import { failureSentence } from "@/lib/failure-sentence";
import {
	META_ROW,
	META_SENDER,
	META_STATE,
	OWN_LINES,
	timeBreak,
} from "@/lib/fold";
import { formatClock, formatElapsed } from "@/lib/format-time";
import { plainExcerpt } from "@/lib/inbound-rows";
import type { TurnInputRef } from "@/lib/investigation-events";
import {
	type AttachmentView,
	OPERATOR_STATE_LABEL,
	type OperatorState,
	seconds,
	type TranscriptItem,
} from "@/lib/investigation-events";
import { whenIdle } from "@/lib/lazy";
import { linkCandidates, linkify, targetsByText } from "@/lib/link-candidates";
import { plLabel } from "@/lib/pl-tools";
import { useRenderProbe } from "@/lib/render-probe";
import { shortPath } from "@/lib/report-view";
import { type RestartVia, restartDivider, restartSent } from "@/lib/restart";
import {
	type AskRecord,
	askEnd,
	askTitle,
	askWho,
	refusedVerb,
} from "@/lib/run-asks";
import type { MessageSender } from "@/lib/sender";
import { type RunFold, runFolds, type TurnFold, turnFolds } from "@/lib/spine";
import { STOP_SOURCE_WORDS } from "@/lib/stop-causes";
import { stoppedWords } from "@/lib/stopped-by";
import {
	nextTranscriptView,
	onTranscriptViewSwitch,
	transcriptViewLabel,
	useTranscriptView,
} from "@/lib/transcript-view";
import {
	capital,
	didOf,
	type LiveFold,
	liveFold,
	sayDid,
	turnWords,
	type WorkSegment,
	workSegments,
} from "@/lib/transcript-work";
import { type ChangedFile, reviewTurn } from "@/lib/turn-review";
import { type TurnSummary, turnSummary } from "@/lib/turn-summary";
import { cn } from "@/lib/utils";
import { stopReasons } from "@/registry/closed/stop-reason";
import { AskReceipts, isAnswered } from "./AskReceipt";
import { FailMark } from "./FailMark";
import { FoldLine } from "./FoldLine";
import { FoldProvider, useFold, useFoldState } from "./fold-state";
import { TurnEnd, type TurnSeq, useTurnFiles } from "./TurnEnd";
import { AppName, AUTHOR_LINK, Stopper } from "./transcript/Author";
import { InboundRowView } from "./transcript/InboundRow";
import { MessageMeta, useMessageMeta } from "./transcript/MessageMeta";
import { TranscriptNode } from "./transcript/registry";
import {
	itemEventKey,
	RemoteFoldToggle,
	rowIndexOf,
	ShowFull,
	type TranscriptRowNode,
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";
import {
	AskLine,
	type GroupSteps,
	type RowSteps,
	TIGHT,
	WorkRow,
} from "./WorkRow";

export { unfence } from "@/components/run/run-steps";

const ENTER =
	"motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200";

/** The statuses a run's stop can leave a thread in that need you (the `stopReason` set). */
const STOP_KINDS: ReadonlySet<StatusKind> = new Set(
	stopReasons.members.map((r) => stopReasons.get(r).status).filter(isNeedsYou),
);

/** A message sent with Ctrl+Enter: drawn as the delivery mark's arrow, the word in its hint. */
const STEERED_WORD = "sent now";

/** The delivery word beside a message (decision 18): Enter waits for the agent's next pause. */
function deliveryWord(
	state: OperatorState,
	mode: "queue" | "now",
	waitingOn?: "limit",
): string {
	if (state === "queued" && waitingOn === "limit")
		return "waiting for the limit";
	if (state === "not_delivered") return "not delivered";
	if (state === "started" || state === "resumed" || state === "asked")
		return OPERATOR_STATE_LABEL[state].toLowerCase();
	if (state === "queued") return "waits for the next pause";
	if (state === "answered") return "answered";
	return mode === "now" ? STEERED_WORD : "delivered at the next pause";
}

/** What the page tells the transcript about its steps; absent, tool calls read as plain steps. */
export interface TranscriptSteps {
	all: RunStep[];
	open: ReadonlySet<number>;
	onToggle: (n: number) => void;
	highlight: number | null;
	flagged: ReadonlySet<number>;
	onSeeFlag?: () => void;
	/** The run's asks, each on its step (#820). */
	asks?: readonly AskRecord[];
	/** A read step's file at the run's commit, and opening it. */
	fileOf?: (s: RunStep) => { sha: string } | null;
	onOpenFile?: (s: RunStep) => void;
}

const NONE: ReadonlySet<number> = new Set();

function liveTurn(
	items: readonly TranscriptItem[],
	f: LiveFold,
	end: number,
): TurnFold {
	const first = items[f.start];
	return {
		key: `fold-${first?.key ?? "start"}`,
		at: f.at,
		hidden: f.hidden,
		seconds: null,
		start: f.start,
		end,
	};
}

/** A segment's view of the run's steps. */
function rowSteps(
	steps: TranscriptSteps | undefined,
	group: GroupSteps | undefined,
	has: (set: ReadonlySet<number> | undefined) => ReadonlySet<number>,
	lit: number | null,
): RowSteps {
	return {
		hasSteps: !!steps,
		group,
		open: has(steps?.open),
		flagged: has(steps?.flagged),
		highlight: lit !== null && group?.own.some((s) => s.n === lit) ? lit : null,
		onToggle: steps?.onToggle,
		onSeeFlag: steps?.onSeeFlag,
		fileOf: steps?.fileOf,
		onOpenFile: steps?.onOpenFile,
	};
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Each tool group's lookups, so a memoized row sees new props only when its own steps change (#874). */
function useGroupSteps(
	items: TranscriptItem[],
	steps: TranscriptSteps | undefined,
): Map<string, GroupSteps> {
	const cache = useRef(new Map<string, GroupSteps>());
	const all = steps?.all;
	const allAsks = steps?.asks;
	return useMemo(() => {
		const byCall = new Map(all?.map((s) => [s.callId, s]));
		const next = new Map<string, GroupSteps>();
		for (const item of items) {
			if (item.kind !== "tools") continue;
			const own = item.callIds.flatMap((id) => byCall.get(id) ?? []);
			const asks = own.map((s) => allAsks?.findLast((a) => a.step === s.n));
			const prev = cache.current.get(item.key);
			next.set(
				item.key,
				prev && sameList(prev.own, own) && sameList(prev.asks, asks)
					? prev
					: { own, asks },
			);
		}
		cache.current = next;
		return next;
	}, [items, all, allAsks]);
}

/** A segment with its items and steps, each kept by identity while unchanged (#874). */
interface SegmentRow extends WorkSegment {
	items: TranscriptItem[];
	group?: GroupSteps;
}

function useSegments(
	items: TranscriptItem[],
	groups: ReadonlyMap<string, GroupSteps>,
	asks: readonly AskRecord[] | undefined,
): SegmentRow[] {
	const cache = useRef(new Map<string, SegmentRow>());
	return useMemo(() => {
		const silent = (it: TranscriptItem) => {
			if (it.kind !== "ask") return false;
			const ask = asks?.find((a) => a.askId === it.askId);
			// A no keeps its own line, with your words; a yes shows on the work it let run.
			return !ask || (ask.step !== undefined && ask.state !== "denied");
		};
		const next = new Map<string, SegmentRow>();
		for (const seg of workSegments(items, silent)) {
			const mine = seg.members
				.map((i) => items[i] as TranscriptItem)
				.filter((it) => it.kind !== "ask");
			const parts = mine.flatMap((it) => groups.get(it.key) ?? []);
			const group = parts.length
				? {
						own: parts.flatMap((g) => g.own),
						asks: parts.flatMap((g) => g.asks),
					}
				: undefined;
			const prev = cache.current.get(seg.key);
			const kept =
				prev?.group && group
					? sameList(prev.group.own, group.own) &&
						sameList(prev.group.asks, group.asks)
						? prev.group
						: group
					: group;
			next.set(seg.key, {
				...seg,
				items: prev && sameList(prev.items, mine) ? prev.items : mine,
				group: kept,
			});
		}
		cache.current = next;
		return Array.from(next.values());
	}, [items, groups, asks]);
}

/**
 * A run's transcript (#811): the brief and your messages on the right,
 * the agent's prose, each tool call a numbered step, and how the run ended.
 * A pane: it scrolls itself and follows the tail while live.
 */
export const Transcript = memo(function Transcript({
	items,
	cwd,
	agent,
	steps,
	runName,
	briefBy = "You",
	briefFrom,
	empty,
	lead,
	loginHint,
	runId,
	foldsOf = runId,
	foldTurns,
	chat = false,
	onOpenSubagent,
	links,
	window,
	onFork,
	status,
	edit,
}: {
	/** Edit a sent message and run it again (#1193); absent, no message offers Edit. */
	edit?: TranscriptEdit;
	/**
	 * The thread's one status, the header's own: the run's last end draws its word from it,
	 * so a Blocked thread never reads "Run failed" below a Blocked header (#1101).
	 */
	status?: StatusKind;
	/** Prose links resolve against this thread and open through the page (#1024). */
	links?: TranscriptLinks;
	/** A long thread read in windows: rows are virtualized and pages load at the edges (#1101). */
	window?: TranscriptWindow;
	/** Fork a new thread from this response; the row shows Fork only when it is set. */
	onFork?: (itemKey: string) => void;
	items: TranscriptItem[];
	/** The run's workspace, shown as `repo/` (walk f16). */
	cwd?: string | null;
	agent: string;
	steps?: TranscriptSteps;
	/** `Run 2`, in the brief's line. */
	runName?: string;
	/** Who wrote the brief: you, or PrismaLens when the alert started the run. */
	briefBy?: string;
	/** The starter thread's id: its name on the first prompt links there (#1101 cat 10.2). */
	briefFrom?: string;
	/** What shows before anything is sent: the new conversation's box. */
	empty?: boolean;
	/** The agent's sign-in line, so a signed-out failure names its command. */
	loginHint?: string;
	/** The first node: what started the thread, when it came from the world (#1020). */
	lead?: ReactNode;
	/** The run a waiting ask's inline card answers (#1020). */
	runId?: string;
	/** Whose folds these are while the app is open: the run's own, unless a sub-agent's pane names its own. */
	foldsOf?: string;
	/** Each finished turn's work folds behind `Worked for …`; the answer stays out (#1020). */
	foldTurns?: { live: boolean };
	/** A thread that owes an answer: its first message is a message, never a brief (#1020). */
	chat?: boolean;
	/** Opens one sub-agent's read-only view (#1025). */
	onOpenSubagent?: (sessionId: string) => void;
}) {
	useRenderProbe("Transcript", { items, steps });
	// The markdown converter loads once the page is idle; a copy before then is the browser's own.
	useEffect(() => {
		let copy: ((e: ClipboardEvent) => void) | null = null;
		const cancel = whenIdle(
			() =>
				void import("@/lib/markdown").then((m) => {
					copy = m.copySelectionAsMarkdown;
				}),
		);
		const onCopy = (e: ClipboardEvent) => copy?.(e);
		document.addEventListener("copy", onCopy);
		return () => {
			cancel();
			document.removeEventListener("copy", onCopy);
		};
	}, []);
	const groups = useGroupSteps(items, steps);
	const segments = useSegments(items, groups, steps?.asks);
	const live = foldTurns?.live;
	const windowed = !!window;
	const answersKeys = !!window && !window.beside;
	// The saved view level, or Full while Expand all holds for this thread (#1101 cat 12).
	const view = useTranscriptView();
	const [expandAll, setExpandAll] = useState(false);
	// Alt+V leaves Expand all, so the level its notice names is the one on screen.
	useAppCommand(
		"transcriptView",
		() => {
			setExpandAll(false);
			nextTranscriptView();
		},
		answersKeys,
	);
	// Alt+V has no control on screen (Settings › Appearance holds it), so a notice says where it went.
	const { toast } = useToast();
	useEffect(
		() =>
			answersKeys
				? onTranscriptViewSwitch((v) =>
						toast({
							title: `${transcriptViewLabel(v)} view`,
							description: markLook("viewLevel", v).word,
							duration: 2500,
						}),
					)
				: undefined,
		[toast, answersKeys],
	);
	useAppCommand("expandAll", () => setExpandAll((e) => !e), answersKeys);
	const level = expandAll ? "full" : view;
	const fold = useFoldState(level, foldsOf);
	const { turnStarts, turnKey, openedStep } = useMemo(() => {
		const turnStarts = items.flatMap((it, i) =>
			it.kind === "operator" && it.state !== "queued" ? [i] : [],
		);
		const from = turnStarts.at(-1) ?? -1;
		return {
			turnStarts,
			turnKey: items[from]?.key,
			openedStep: segments.some(
				(seg) =>
					(seg.members[0] as number) > from &&
					(fold.isOpen(`group:${seg.key}`, false) ||
						seg.group?.own.some((s) => steps?.open.has(s.n))),
			),
		};
	}, [items, segments, steps?.open, fold]);
	// A run that starts again before anything new is said leaves its last turn as it ended.
	const bodyCount = items.filter((it) => it.kind !== "thinking").length;
	const over = useRef<{ turn?: string; count: number } | null>(null);
	if (live === false) over.current = { turn: turnKey, count: bodyCount };
	const working =
		!!live &&
		!(over.current?.turn === turnKey && over.current?.count === bodyCount);
	// While the reader is away from the tail or has a step open, a turn's rows stay as they
	// were, also past its end: finished work must not close over what they read.
	const [away, setAway] = useState(false);
	const held = useRef(new Map<string, string | null>());
	const { turns, early } = useMemo(() => {
		const early = new Set<TurnFold>();
		if (live === undefined) return { turns: [] as TurnFold[], early };
		const byKey = new Map(
			turnFolds(items, working, level === "focus", !windowed).map((t) => [
				t.key,
				t,
			]),
		);
		turnStarts.forEach((start, n) => {
			const key = (items[start] as TranscriptItem).key;
			const last = n === turnStarts.length - 1;
			const holds = held.current.has(key) && (away || (last && openedStep));
			if (!holds && !(last && working)) {
				held.current.delete(key);
				return;
			}
			const end = turnStarts[n + 1] ?? items.length;
			const f = liveFold(
				items,
				holds ? held.current.get(key) : undefined,
				start,
				end,
			);
			if (!holds) held.current.set(key, f?.until ?? null);
			byKey.delete(`fold-${key}`);
			if (!f) return;
			const t = liveTurn(items, f, end);
			early.add(t);
			byKey.set(t.key, t);
		});
		return { turns: Array.from(byKey.values()), early };
	}, [items, live, working, level, away, windowed, openedStep, turnStarts]);
	const ends = useMemo(
		() => turnEnds(items, groups, working),
		[items, groups, working],
	);
	const { segAt, inSegment, liveKey } = useMemo(() => {
		const segAt = new Map<number, SegmentRow>();
		const inSegment = new Set<number>();
		for (const seg of segments) {
			segAt.set(seg.members[0] as number, seg);
			for (const i of seg.members) inSegment.add(i);
		}
		const working = segments.findLast((seg) =>
			seg.items.some(
				(it) =>
					it.kind === "thinking" ||
					(it.kind === "tools" && it.running > 0 && !it.unfinished),
			),
		);
		return { segAt, inSegment, liveKey: working?.key };
	}, [segments]);
	// Sub-agents still at work since your last message: what an idle run waits for.
	const waitsOn = useMemo(() => {
		const from = items.findLastIndex((it) => it.kind === "operator");
		return items.filter(
			(it, i) =>
				i > from && it.kind === "subagent" && it.agent.state === "running",
		).length;
	}, [items]);
	const fullFor = useRef(window?.fullFor);
	fullFor.current = window?.fullFor;
	const fullOf = useCallback(
		(item: TranscriptItem) => fullFor.current?.(item) ?? null,
		[],
	);
	const { turnAt, turnHidden, turnShut, turnShown } = useMemo(() => {
		const turnAt = new Map<number, TurnFold>();
		const turnHidden = new Set<number>();
		const turnShut = new Set<number>();
		const turnShown = new Set<number>();
		for (const t of turns) {
			turnAt.set(t.at, t);
			if (!fold.isOpen(t.key)) {
				for (const i of t.hidden) turnHidden.add(i);
				turnShut.add(t.start);
			} else for (const i of t.hidden) turnShown.add(i);
		}
		return { turnAt, turnHidden, turnShut, turnShown };
	}, [turns, fold]);
	// A turn's own fold already holds its rows; a long run folds only where none does.
	const runs = useMemo(() => {
		const covered = new Set(turns.flatMap((t) => t.hidden));
		// A turn whose rows are held in view is not folded a second way.
		const loose = turnStarts.flatMap((start, n) =>
			held.current.has((items[start] as TranscriptItem).key)
				? [[start, turnStarts[n + 1] ?? items.length] as const]
				: [],
		);
		return runFolds(items).filter(
			(r) =>
				!r.hidden.some(
					(i) =>
						covered.has(i) || loose.some(([from, to]) => i > from && i < to),
				),
		);
	}, [items, turns, turnStarts]);
	const runOpen = (r: RunFold) => fold.isOpen(r.key) || fold.isOpen(r.endKey);
	const { runAt, runHidden } = useMemo(() => {
		const runAt = new Map<number, RunFold>();
		const runHidden = new Set<number>();
		for (const r of runs) {
			runAt.set(r.at, r);
			if (!fold.isOpen(r.key) && !fold.isOpen(r.endKey))
				for (const i of r.hidden) runHidden.add(i);
		}
		return { runAt, runHidden };
	}, [runs, fold]);
	const toggleArea = (key: string) =>
		setAreaOff((s) => {
			if (!s.has(key)) return s;
			const next = new Set(s);
			next.delete(key);
			return next;
		});
	const toggleFold = (key: string) => {
		fold.set(key, !fold.isOpen(key));
		setAreaOff((s) => {
			if (!s.has(key)) return s;
			const next = new Set(s);
			next.delete(key);
			return next;
		});
	};
	// An open turn whose steps the page left out reads them: on a click, and again when the
	// reader comes back to a turn they had open.
	const [turnLoad, setTurnLoad] = useState<
		ReadonlyMap<string, "loading" | "error">
	>(new Map());
	const turnAsked = useRef(new Set<string>());
	const onUnfold = useRef(window?.onUnfold);
	onUnfold.current = window?.onUnfold;
	const leftOut = window?.folded;
	useEffect(() => {
		if (!leftOut?.size) return;
		for (const it of items) {
			const turnKey = itemEventKey(it.key);
			const key = `fold-${it.key}`;
			if (!turnKey || !leftOut.has(turnKey) || !fold.isOpen(key, false))
				continue;
			if (turnAsked.current.has(key)) continue;
			turnAsked.current.add(key);
			const say = (state?: "loading" | "error") =>
				setTurnLoad((m) => {
					const next = new Map(m);
					if (state) next.set(key, state);
					else next.delete(key);
					return next;
				});
			say("loading");
			void onUnfold
				.current?.(turnKey)
				.then(
					() => say(),
					() => {
						fold.set(key, false);
						say("error");
					},
				)
				.finally(() => turnAsked.current.delete(key));
		}
	}, [items, leftOut, fold]);
	// Folds opened all the way past their scroll area, until closed again.
	const [areaOff, setAreaOff] = useState<ReadonlySet<string>>(new Set());
	// Each finished turn's end, by fold and by index, so its row carries the turn's summary.
	const { endOf, turnOfEnd } = useMemo(() => {
		const endOf = new Map<string, TurnEndData>();
		const turnOfEnd = new Map<number, TurnFold>();
		ends.forEach((data, i) => {
			const t = turns.find((t) => i >= t.start && i < t.end);
			if (!t) return;
			endOf.set(t.key, data);
			turnOfEnd.set(i, t);
		});
		return { endOf, turnOfEnd };
	}, [ends, turns]);
	// A jump or a find hit inside a fold opens the path to it (#1101 cat 12, cat 13).
	const jumpKey = window?.target?.key;
	const jumpNonce = window?.target?.nonce;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new nonce repeats the jump.
	useEffect(() => {
		// Arriving at news only scrolls there: nobody asked for what a fold holds.
		if (!jumpKey || window?.target?.quiet) return;
		let at = -1;
		items.forEach((item, i) => {
			const k = itemEventKey(item.key);
			if (k && compareKeys(k, jumpKey) <= 0) at = i;
		});
		const path = [
			...turns.filter((t) => t.hidden.includes(at)).map((t) => t.key),
			...runs.filter((r) => r.hidden.includes(at)).map((r) => r.key),
		];
		if (path.length) fold.open(path);
	}, [jumpKey, jumpNonce]);
	// A row left inside a fold that has closed since (its turn ended) opens the way to it again.
	const left = window?.left;
	const leftOpened = useRef(false);
	useEffect(() => {
		if (!left || leftOpened.current) return;
		const seg = segments.find((s) => s.key === left.row);
		const at = seg?.members[0] ?? items.findIndex((it) => it.key === left.row);
		if (at < 0) return;
		leftOpened.current = true;
		const path = [...turns, ...runs]
			.filter((f) => f.hidden.includes(at))
			.map((f) => f.key);
		if (path.length) fold.open(path);
	}, [left, items, segments, turns, runs, fold]);
	const onFollow = window?.onFollow;
	const win = window && {
		...window,
		onFollow: (on: boolean) => {
			setAway(!on);
			onFollow?.(on);
		},
	};
	// A message still streaming is not resolved: its text keeps changing.
	const liveProse = live
		? items.findLast((i) => i.kind === "prose")?.key
		: undefined;
	const linkValue = useMemo(
		() => (links ? { ...links, liveProse } : null),
		[links, liveProse],
	);
	// A response ends at its last prose before your next message or the run's end.
	const responseEnds = new Set<string>();
	let atEnd = true;
	for (let i = items.length - 1; i >= 0; i--) {
		const it = items[i];
		if (it.kind === "operator" || it.kind === "end") atEnd = true;
		else if (it.kind === "prose" && it.text) {
			if (atEnd && it.key !== liveProse) responseEnds.add(it.key);
			atEnd = false;
		}
	}
	// One row per node, so the same list renders whole or windowed (#1101 cat 12).
	const rows: TranscriptRowNode[] = [];
	if (lead) rows.push({ key: "lead", at: null, node: lead, keep: true });
	const lastEnd = items.findLastIndex((x) => x.kind === "end");
	// A status row with no decision in it joins the next message's hover (`META_ROW`).
	const notes = new Map<number, string>();
	const noted = new Set<number>();
	if (META_ROW.get("resumed").place === "hover")
		items.forEach((it, i) => {
			if (it.kind !== "divider" || !it.key.startsWith("resumed-")) return;
			const next = items.findIndex((x, j) => j > i && x.kind === "operator");
			if (next < 0) return;
			notes.set(next, it.text);
			noted.add(i);
		});
	items.forEach((it, i) => {
		if (it.kind === "operator" && it.code) notes.set(i, `code at ${it.code}`);
	});
	// Filled from the end, so the first is the latest response.
	const lastResponse = responseEnds.values().next().value;
	const now = Date.now();
	let prevAt: string | undefined;
	// Which item each row shows, so an opened fold's rows can share one scroll area.
	const rowItem: number[] = rows.map(() => -1);
	const push = (i: number, r: TranscriptRowNode) => {
		rows.push(r);
		rowItem.push(i);
	};
	items.forEach((item, i) => {
		const stamp =
			"at" in item && typeof item.at === "string" ? item.at : undefined;
		const pause = timeBreak(prevAt, stamp, now);
		if (stamp) prevAt = stamp;
		if (pause && (item.kind === "operator" || item.kind === "inbound"))
			push(i, {
				key: `${item.key}:time`,
				at: itemEventKey(item.key),
				node: <TimeBreak label={pause} at={stamp ?? ""} />,
			});
		if (noted.has(i)) return;
		// The refused act's own line already says what happened.
		if (item.kind === "operator" && item.system === "action_refused") return;
		const seg = segAt.get(i);
		const group = seg?.group;
		const has = (set: ReadonlySet<number> | undefined) =>
			set && group?.own.some((s) => set.has(s.n)) ? set : NONE;
		const lit = steps?.highlight ?? null;
		const at = itemEventKey(item.key);
		const turn = turnAt.get(i);
		// A turn the server sent folded draws its own toggle; the local fold would repeat it.
		const remoteTurn =
			!!turn && !!window?.folded.has(itemEventKey(turn.key.slice(5)) ?? "");
		if (turn && !remoteTurn)
			push(i, {
				work: true,
				key: `${turn.key}:turn`,
				at,
				node: (
					<TurnToggle
						fold={turn}
						early={early.has(turn)}
						{...foldCounts(turn.hidden, items, groups)}
						open={fold.isOpen(turn.key)}
						onToggle={toggleFold}
					/>
				),
			});
		const run = runAt.get(i);
		if (run && !turnHidden.has(i))
			push(i, {
				work: true,
				key: `${item.key}:run`,
				at,
				node: (
					<RunToggle
						fold={run}
						did={foldCounts(run.hidden, items, groups).did}
						open={runOpen(run)}
						onToggle={() => {
							const open = !runOpen(run);
							fold.set(run.key, open);
							fold.set(run.endKey, open);
							if (!open) toggleArea(run.key);
						}}
					/>
				),
			});
		const shown = !turnHidden.has(i) && !runHidden.has(i);
		const asked =
			item.kind === "ask"
				? steps?.asks?.find((a) => a.askId === item.askId)
				: undefined;
		if (isAnswered(asked)) {
			const work = segments.find((s) => s.members.includes(i));
			// The row of the work it let run says so itself, while that row is in view.
			const said = work?.members.some(
				(m) =>
					items[m]?.kind !== "ask" && !turnHidden.has(m) && !runHidden.has(m),
			);
			if (said) return;
			const last = rows.at(-1);
			const before = last?.receipts ?? [];
			const receipts = [...before, asked];
			if (before.length) rows.pop();
			if (before.length) rowItem.pop();
			push(i, {
				key: `ask-${receipts[0]?.askId}`,
				at: before.length ? (last?.at ?? at) : at,
				receipts,
				node: <AskReceipts asks={receipts} steps={steps?.all} cwd={cwd} />,
			});
			return;
		}
		// Your no has its own line, which names what never ran.
		const [no] = group?.asks ?? [];
		const declined =
			seg?.items.length === 1 &&
			group?.asks.length === 1 &&
			no?.state === "denied" &&
			items.some((it) => it.kind === "ask" && it.askId === no.askId);
		if (shown && declined) return;
		if (shown && seg)
			push(i, {
				work: true,
				key: seg.key,
				at,
				node: (
					<WorkRow
						foldKey={seg.key}
						items={seg.items}
						{...rowSteps(steps, group, has, lit)}
						cwd={cwd}
						agent={agent}
						live={live !== false && seg.key === liveKey}
						waitsOn={seg.key === liveKey ? waitsOn : 0}
						fullOf={fullOf}
						tight={rows.at(-1)?.work}
					/>
				),
			});
		else if (shown && item.kind === "subagent") {
			// Helpers started together read as one list, one line each.
			if (items[i - 1]?.kind === "subagent" && !turnHidden.has(i - 1)) return;
			const list: TranscriptItem[] = [];
			for (let j = i; items[j]?.kind === "subagent"; j++)
				list.push(items[j] as TranscriptItem);
			push(i, {
				work: true,
				key: item.key,
				at,
				node: (
					<li className={cn(rows.at(-1)?.work && TIGHT)}>
						<ul className="m-0 flex list-none flex-col p-0">
							{list.map((it) =>
								it.kind === "subagent" ? (
									<SubagentNode
										key={it.key}
										agent={it.agent}
										onOpen={onOpenSubagent}
									/>
								) : null,
							)}
						</ul>
					</li>
				),
			});
		} else if (shown && !inSegment.has(i))
			push(i, {
				key: item.key,
				at,
				node: (
					<TranscriptRow
						item={item}
						cwd={cwd}
						agent={agent}
						runName={runName}
						briefBy={briefBy}
						briefFrom={briefFrom}
						chat={chat}
						loginHint={loginHint}
						endStatus={i === lastEnd ? status : undefined}
						ask={
							item.kind === "ask"
								? steps?.asks?.find((a) => a.askId === item.askId)
								: undefined
						}
						runId={runId}
						onFork={responseEnds.has(item.key) ? onFork : undefined}
						note={notes.get(i)}
						hoverActions={
							responseEnds.has(item.key) &&
							item.key !== lastResponse &&
							META_ROW.get("responseActions").place === "hover"
						}
					/>
				),
			});
		if (
			shown &&
			item.kind === "prose" &&
			responseEnds.has(item.key) &&
			(item.key === lastResponse ||
				META_ROW.get("responseActions").place === "shown")
		)
			push(i, {
				key: `${item.key}:actions`,
				at,
				node: (
					<li className="-mt-2">
						<ResponseActions
							text={item.text}
							onFork={onFork ? () => onFork(item.key) : undefined}
						/>
					</li>
				),
			});
		const remote = window && at ? window.folded.get(at) : undefined;
		if (remote)
			push(i, {
				work: true,
				// The same row as the turn's own, so its line stays put when the steps arrive.
				key: `fold-${item.key}:turn`,
				at,
				node: (
					<RemoteFoldToggle
						fold={remote}
						state={turnLoad.get(`fold-${item.key}`) ?? "idle"}
						onOpen={() => fold.open([`fold-${item.key}`])}
					/>
				),
			});
		const full = shown && !inSegment.has(i) ? window?.fullFor?.(item) : null;
		if (full)
			push(i, {
				key: `${item.key}:full`,
				at,
				node: <ShowFull onShow={full} />,
			});
		const turnEnd = ends.get(i);
		const endTurn = turnEnd ? turnOfEnd.get(i) : undefined;
		const shut = !!endTurn && turnShut.has(endTurn.start);
		// A closed turn is its row and its answer, the same before and after its steps load.
		if (turnEnd && !shut)
			push(i, {
				key: `${item.key}:turn-end`,
				at,
				node: (
					<TurnEnd
						summary={turnEnd.summary}
						steps={turnEnd.steps}
						runId={runId}
						turnSeq={turnEnd.seq}
						cwd={cwd}
						// The turn's own row above already counts its work, open or shut.
						quiet={!!endTurn}
						onOpenDiff={
							links ? () => links.open({ type: "diff", path: "" }) : undefined
						}
					/>
				),
			});
	});
	// An opened turn's rows sit one step in from its line, so its end shows without a box.
	rows.forEach((r, n) => {
		if (!turnShown.has(rowItem[n] ?? -1) || r.key.endsWith(":turn")) return;
		rows[n] = {
			...r,
			node: (
				<li>
					<ul className={OPENED_TURN}>{r.node}</ul>
				</li>
			),
		};
	});
	// An opened long run keeps your place: its rows scroll in one area (#1101 cat 12 item 6).
	if (level !== "full")
		for (const f of runs) {
			if (!runOpen(f) || areaOff.has(f.key)) continue;
			const hidden = new Set(f.hidden);
			const first = rowItem.findIndex(
				(x, r) => hidden.has(x) && !rows[r]?.key.endsWith(":turn"),
			);
			if (first < 0) continue;
			let last = first;
			while (last + 1 < rows.length && hidden.has(rowItem[last + 1] ?? -1))
				last++;
			const inner = rows.slice(first, last + 1);
			if (inner.length < 2) continue;
			const target = window?.target;
			const index = target ? rowIndexOf(inner, target.key) : -1;
			const area: TranscriptRowNode = {
				key: `${f.key}:area`,
				at: inner[0]?.at ?? null,
				node: (
					<li>
						<FoldArea
							label="Opened steps"
							onOpenAll={() => setAreaOff((s) => new Set(s).add(f.key))}
							jump={
								target && index >= 0 ? { index, nonce: target.nonce } : null
							}
						>
							<ol className="m-0 flex list-none flex-col gap-3 p-0">
								{inner.map((r) => (
									<Fragment key={r.key}>{r.node}</Fragment>
								))}
							</ol>
						</FoldArea>
					</li>
				),
			};
			rows.splice(first, inner.length, area);
			rowItem.splice(first, inner.length, -1);
		}
	if (win)
		return (
			<FoldProvider value={fold}>
				<TranscriptLinksContext.Provider value={linkValue}>
					<EditProvider edit={edit}>
						<WindowedTranscript
							rows={rows}
							win={win}
							live={!!live}
							level={level}
						/>
					</EditProvider>
				</TranscriptLinksContext.Provider>
			</FoldProvider>
		);
	return (
		<FoldProvider value={fold}>
			<TranscriptLinksContext.Provider value={linkValue}>
				<EditProvider edit={edit}>
					<Conversation className="h-full" data-testid="transcript-scroller">
						<ConversationContent className="pt-5 pr-4 pb-2 pl-(--lane-pl)">
							<ol
								className="mx-auto flex w-full max-w-(--lane-w) min-w-0 list-none flex-col gap-3 p-0"
								data-testid="transcript"
								data-level={level}
								data-copy-markdown
								data-empty={empty ? "" : undefined}
							>
								{rows.map((r) => (
									<Fragment key={r.key}>{r.node}</Fragment>
								))}
							</ol>
						</ConversationContent>
						<ConversationScrollButton />
						<ReleaseOnUnfold open={turns.some((t) => fold.isOpen(t.key))} />
						{/* A jump to a step unfolds its group; the growth must not pull the reader back to the bottom. */}
						<ReleaseOnUnfold open={(steps?.highlight ?? null) !== null} />
					</Conversation>
				</EditProvider>
			</TranscriptLinksContext.Provider>
		</FoldProvider>
	);
});

/** Its lines always show they open: a phone has no pointer to find that out with. */
const OPENED_TURN =
	"m-0 flex min-w-0 list-none flex-col p-0 pl-[22px] max-md:pl-3 [&_svg.lucide-chevron-right]:opacity-60";

/**
 * Where each finished turn ends and what it did (#1101 cat 9): a turn runs from one of
 * your messages to the next; the live one has no summary until it ends.
 */
/** A finished turn's end: its summary, its steps for the tests it ran, and its span of seqs. */
interface TurnEndData {
	summary: TurnSummary;
	/** The same count with every group's work in it, for the turn's folded row. */
	full: TurnSummary;
	steps: RunStep[];
	seq?: TurnSeq;
}

function turnEnds(
	items: readonly TranscriptItem[],
	groups: ReadonlyMap<string, GroupSteps>,
	live: boolean,
): Map<number, TurnEndData> {
	const out = new Map<number, TurnEndData>();
	const starts = items.flatMap((it, i) =>
		it.kind === "operator" && it.state !== "queued" ? [i] : [],
	);
	for (let n = 0; n < starts.length; n++) {
		const next = starts[n + 1];
		if (next === undefined && live) continue;
		const end = next ?? items.length;
		const steps: RunStep[] = [];
		const pl: string[] = [];
		let toolGroups = 0;
		for (let i = (starts[n] as number) + 1; i < end; i++) {
			const it = items[i];
			if (it?.kind === "tools") {
				toolGroups++;
				// Only a completed edit can contribute its proposed changes.
				const g = groups.get(it.key);
				if (g)
					steps.push(
						...g.own.filter((step, j) => {
							if (step.ok !== true && (step.edit || step.node === "edit"))
								return false;
							const ask = g.asks[j];
							return !ask || refusedVerb(ask.state) === null;
						}),
					);
			} else if (it?.kind === "gateway") pl.push(it.name);
		}
		const summary = turnSummary(steps, pl, { groups: toolGroups });
		// It sits after the turn's last line, before a run-end line or the Settled divider.
		let at = end - 1;
		while (
			at > (starts[n] as number) &&
			(items[at]?.kind === "end" || items[at]?.kind === "divider")
		)
			at--;
		const first = items[starts[n] as number];
		const start = first?.kind === "operator" ? first.seq : undefined;
		const after = next === undefined ? undefined : items[next];
		const nextSeq = after?.kind === "operator" ? after.seq : undefined;
		if (summary)
			out.set(at, {
				summary,
				full: turnSummary(steps, pl) ?? summary,
				steps,
				...(start !== undefined
					? { seq: { start, next: nextSeq ?? null } }
					: {}),
			});
	}
	return out;
}

/** How a page opens a prose link: the thread to resolve against, the address, the action. */
export interface TranscriptLinks {
	threadId: string;
	href: MessageLinks["href"];
	open: MessageLinks["open"];
}

const TranscriptLinksContext = createContext<
	(TranscriptLinks & { liveProse?: string }) | null
>(null);

const NO_TARGETS: ReadonlyMap<string, LinkTarget> = new Map();

/** A published page; on a thread page it also opens beside the chat. */
function TranscriptPage({ artifact, at }: { artifact: Artifact; at: string }) {
	const links = useContext(TranscriptLinksContext);
	return (
		<ArtifactCard
			artifact={artifact}
			onOpenBeside={
				links
					? (el) => {
							rememberPageOpener(el);
							links.open({
								type: "artifact",
								id: artifact.id,
								title: artifact.title,
								key: at,
							});
						}
					: undefined
			}
		/>
	);
}

/** One agent message; with a page's links, they resolve once it has settled. */
function ProseText({ id, text }: { id: string; text: string }) {
	const links = useContext(TranscriptLinksContext);
	if (!links) return <MessageResponse>{text}</MessageResponse>;
	return <LinkedProse id={id} text={text} links={links} />;
}

/** One `links/resolve` call per message, cached by its key. */
function LinkedProse({
	id,
	text,
	links,
}: {
	id: string;
	text: string;
	links: TranscriptLinks & { liveProse?: string };
}) {
	const candidates = useMemo(() => linkCandidates(text), [text]);
	const resolved = useResolvedLinks(
		links.threadId,
		id,
		candidates,
		links.liveProse !== id,
	);
	const targets = useMemo(
		() =>
			resolved.data
				? targetsByText(candidates, resolved.data.targets)
				: NO_TARGETS,
		[resolved.data, candidates],
	);
	const shown = useMemo(() => linkify(text, targets), [text, targets]);
	const value = useMemo(
		() => ({
			targets,
			href: links.href,
			open: links.open,
			threadId: links.threadId,
		}),
		[links.href, links.open, links.threadId, targets],
	);
	return <MessageResponse links={value}>{shown}</MessageResponse>;
}

/** Unfolding grows the log; without this the follow-the-tail lock pulls a jump back to the bottom. */
function ReleaseOnUnfold({ open }: { open: boolean }) {
	const { stopScroll } = useStickToBottomContext();
	useEffect(() => {
		if (open) stopScroll();
	}, [open, stopScroll]);
	return null;
}

interface FoldCounts {
	did: TurnDid | null;
	/** The PrismaLens tools called, by name. */
	pl: string[];
	failed: number;
	/** The last failure's reason. */
	why: string | null;
}

/** What a fold's rows did, PrismaLens's own calls apart, and how many failed. */
function foldCounts(
	hidden: readonly number[],
	items: readonly TranscriptItem[],
	groups: ReadonlyMap<string, GroupSteps>,
): FoldCounts {
	const own: RunStep[] = [];
	const pl: string[] = [];
	const agents: string[] = [];
	const approved = new Set<string>();
	let failed = 0;
	let why: string | null = null;
	for (const i of hidden) {
		const it = items[i];
		if (it?.kind === "subagent")
			agents.push(it.agent.title === "Sub-agent" ? "" : it.agent.title);
		if (it?.kind === "gateway") pl.push(it.name);
		if (it?.kind !== "tools") continue;
		const g = groups.get(it.key);
		if (!g) failed += it.failed;
		g?.own.forEach((s, j) => {
			const ask = g.asks[j];
			if (ask?.state === "approved") approved.add(s.callId);
			// A refused call never ran: the work it was part of doesn't claim it.
			const refused = !!ask && refusedVerb(ask.state) !== null;
			if (s.pl) pl.push(s.pl.name);
			else if (!refused) own.push(s);
			if (s.ok !== false || refused) return;
			failed++;
			why = s.output ? failLine(s.output) : why;
		});
	}
	return { did: didOf(own, agents, approved), pl, failed, why };
}

function TurnToggle({
	fold,
	early,
	did,
	pl: names,
	failed,
	why,
	open,
	onToggle,
}: FoldCounts & {
	fold: TurnFold;
	/** The turn's later part is still in view: this row holds what came before it. */
	early?: boolean;
	open: boolean;
	onToggle: (key: string) => void;
}) {
	const { work, pl } = turnWords({
		seconds: fold.seconds,
		did,
		pl: names,
		earlier: early,
	});
	return (
		<li>
			<button
				type="button"
				onClick={() => onToggle(fold.key)}
				aria-expanded={open}
				className={TOOL_LINE}
				data-testid="turn-fold"
			>
				<FoldLine work={work} pl={pl} />
				{failed > 0 && <FailMark n={failed} fixed={did?.fixed} why={why} />}
				<ToolLineChevron open={open} />
			</button>
		</li>
	);
}

/**
 * A restart's one quiet line; the note PrismaLens sent the agent on Resume is work
 * (`FOLD.operator`), built only when opened (#1101 cat 12 item 6, cat 23).
 */
/** A resume message's line: PrismaLens sent it, so it never reads as the user's (#1193). */
const RESUME_WORDS: Readonly<Record<MessageCause, string>> = {
	limit: "PrismaLens resumed after limit",
	retry: "PrismaLens tried again",
	wake: "PrismaLens woke the thread",
	compact: "PrismaLens compacted and resumed",
	idle_compact: "PrismaLens resumed after idle compaction",
	rewind: "PrismaLens sent the edited message",
	skip: "PrismaLens carried on without the refused message",
	action_refused: "PrismaLens told the agent its action was refused",
	subagents_done: "PrismaLens told the agent its sub-agents finished",
};

function RestartNote({
	itemKey,
	restart,
	stopSaid,
	text,
	senders,
	session,
	inputs,
	agent,
	cause,
}: {
	itemKey: string;
	restart?: RestartVia;
	stopSaid?: boolean;
	text: string;
	/** Set when it carries an app's words again: each sender is named where its words start. */
	senders?: MessageSender[];
	session?: string;
	inputs?: TurnInputRef[];
	agent: string;
	/** A message PrismaLens wrote without a restart: its line names why. */
	cause?: MessageCause;
}) {
	const [open, toggle] = useFold(turnInputFold(itemKey), false);
	return (
		<li data-testid={restart ? "transcript-restart" : "transcript-system"}>
			<button
				type="button"
				onClick={toggle}
				aria-expanded={open}
				className={TOOL_LINE}
				title={
					restart
						? `PrismaLens${restartSent(restart, Date.now())}`
						: senders
							? "PrismaLens sent this again"
							: "PrismaLens wrote this message"
				}
				data-testid="transcript-restart-label"
			>
				<span className="truncate">
					{restart
						? restartDivider(restart, Date.now(), session, stopSaid)
						: RESUME_WORDS[cause ?? "wake"]}
				</span>
				<ToolLineChevron open={open} />
			</button>
			{open && inputs?.length ? (
				<TurnInputs inputs={inputs} agent={agent} onToggle={toggle} />
			) : open ? (
				<p className="mt-1 whitespace-pre-wrap border-border border-l-2 pl-3 text-meta text-text-2 [overflow-wrap:anywhere]">
					{senders
						? senders.map((s, i) => (
								<Fragment key={s.at}>
									<span className="block text-text-3">
										<SenderName sender={s} />
									</span>
									{text.slice(s.at, senders[i + 1]?.at)}
								</Fragment>
							))
						: text}
				</p>
			) : null}
		</li>
	);
}

/** A session boundary worth saying, and, for a new session, what it got. */
function SessionDivider({
	item,
}: {
	item: Extract<TranscriptItem, { kind: "divider" }>;
}) {
	const [open, toggle] = useFold(turnInputFold(item.input ?? ""), false);
	return (
		<li
			className={cn("flex items-center gap-3 text-meta text-text-3", ENTER)}
			data-testid="transcript-divider"
			data-session={item.session?.how}
		>
			<span aria-hidden className="h-px min-w-4 flex-1 bg-hairline" />
			<span className="min-w-0 text-center [overflow-wrap:anywhere]">
				{item.text}
			</span>
			{item.input ? (
				<button
					type="button"
					onClick={toggle}
					aria-expanded={open}
					className="shrink-0 rounded-control text-text-2 outline-none hover:text-text-1 hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
					data-testid="session-what-it-got"
				>
					What it got
				</button>
			) : null}
			<span aria-hidden className="h-px min-w-4 flex-1 bg-hairline" />
		</li>
	);
}

/** A turn no message started: one quiet line stands in for the message and holds its details. */
function MessagelessTurn({
	itemKey,
	inputs,
	agent,
}: {
	itemKey: string;
	inputs: readonly TurnInputRef[];
	agent: string;
}) {
	const [open, toggle] = useFold(turnInputFold(itemKey), false);
	return (
		<li data-testid="turn-input">
			<TurnInputs inputs={inputs} agent={agent} open={open} onToggle={toggle} />
		</li>
	);
}

/**
 * A row that started a turn without being your message (another thread's, a wake, an outcome):
 * its own row, then a button for what the agent got.
 */
function TurnInputAside({
	itemKey,
	inputs,
	agent,
	children,
}: {
	itemKey: string;
	inputs: readonly TurnInputRef[] | undefined;
	agent: string;
	children: ReactNode;
}) {
	const [open, toggle] = useFold(turnInputFold(itemKey), false);
	if (!inputs?.length) return children;
	return (
		<>
			<li className="flex min-w-0 items-start gap-1">
				<ul className="m-0 min-w-0 flex-1 list-none p-0">{children}</ul>
				<TurnInputButton open={open} onToggle={toggle} />
			</li>
			{open && <TurnInputRow inputs={inputs} agent={agent} onClose={toggle} />}
		</>
	);
}

/** A quiet time divider where a long silence or a new day starts (`TIME_BREAK_MIN`). */
function TimeBreak({ label, at }: { label: string; at: string }) {
	return (
		<li
			className="flex items-center gap-3 text-meta text-text-3"
			data-testid="transcript-time-break"
		>
			<span aria-hidden className="h-px flex-1 bg-hairline" />
			<time dateTime={at}>{label}</time>
			<span aria-hidden className="h-px flex-1 bg-hairline" />
		</li>
	);
}

/** A long run's folded middle: how many rows and steps, its ends left in view (#1101 agent.runaway). */
function RunToggle({
	fold,
	did,
	open,
	onToggle,
}: {
	fold: RunFold;
	did: TurnDid | null;
	open: boolean;
	onToggle: (key: string) => void;
}) {
	return (
		<li>
			<button
				type="button"
				onClick={() => onToggle(fold.key)}
				aria-expanded={open}
				className={cn(TOOL_LINE, "max-md:min-h-11")}
				data-testid="run-fold"
			>
				<FoldVertical
					aria-hidden
					className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
				/>
				<span className="truncate">
					{capital(sayDid(did)) || `${fold.hidden.length} rows`}
				</span>
				<ToolLineChevron open={open} />
			</button>
		</li>
	);
}

const TranscriptRow = memo(function TranscriptRow({
	item,
	cwd,
	agent,
	runName,
	briefBy,
	briefFrom,
	loginHint,
	ask,
	runId,
	chat,
	onFork,
	endStatus,
	note,
	hoverActions,
}: {
	/** A status row folded into this message's hover (`META_ROW`). */
	note?: string;
	/** An earlier response's Copy and Fork, shown on hover or focus (`META_ROW.responseActions`). */
	hoverActions?: boolean;
	/** The thread's status when this is its standing end; its word labels a failure. */
	endStatus?: StatusKind;
	item: TranscriptItem;
	cwd?: string | null;
	agent: string;
	runName?: string;
	briefBy: string;
	briefFrom?: string;
	loginHint?: string;

	ask?: AskRecord;
	runId?: string;
	chat?: boolean;
	/** Set on a response's last row, where the response row offers Fork too. */
	onFork?: (itemKey: string) => void;
}) {
	useRenderProbe("TranscriptRow", { item, ask });
	const withMenu = (text: string, row: ReactElement) => (
		<Surface
			id="message"
			ctx={messageCtx(
				text,
				onFork ? () => onFork(item.key) : undefined,
				undefined,
				messageQuote(text, itemEventKey(item.key)),
			)}
		>
			{row}
		</Surface>
	);
	switch (item.kind) {
		case "prose":
			return withMenu(
				item.text,
				<li
					className={cn(ENTER, hoverActions && "group/msg relative")}
					data-testid="transcript-agent"
				>
					{/* In its own row's top gap: a later row would paint over it below. */}
					{hoverActions && (
						<div className="absolute -top-4 right-0 z-10 rounded-control bg-canvas opacity-0 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 max-md:hidden">
							<ResponseActions
								text={item.text}
								onFork={onFork ? () => onFork(item.key) : undefined}
							/>
						</div>
					)}
					{item.text && (
						<div data-testid="transcript-prose" className="leading-[22px]">
							<ProseText id={item.key} text={item.text} />
						</div>
					)}
					<CitedIn eventKey={itemEventKey(item.key)} />
					{item.draft && (
						<details
							className={cn("text-meta text-text-3", item.text && "mt-2")}
							data-testid="transcript-report-draft"
						>
							<summary className="cursor-pointer hover:text-text-2">
								Report draft as the agent wrote it
							</summary>
							<pre className="m-0 mt-1.5 max-h-80 overflow-auto rounded-control bg-surface-1 px-3 py-2 font-mono text-mono whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">
								{item.draft}
							</pre>
						</details>
					)}
				</li>,
			);
		case "choice":
			return (
				<li
					className={cn("flex items-start gap-2 text-meta text-text-3", ENTER)}
					data-testid="transcript-choice"
				>
					<CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					<span className="[overflow-wrap:anywhere]">
						{item.own ? "You answered" : "You chose"}{" "}
						<span className="text-text-1">{item.choice}</span>
					</span>
				</li>
			);
		case "input":
			return (
				<MessagelessTurn
					itemKey={item.key}
					inputs={item.inputs}
					agent={agent}
				/>
			);
		case "divider":
			if (item.session) return <SessionDivider item={item} />;
			return (
				<li
					className={cn("text-meta text-text-3", ENTER)}
					data-testid="transcript-divider"
					role={item.separator ? "separator" : undefined}
				>
					{item.text}
				</li>
			);
		case "line":
			return (
				<li
					className={cn("text-meta text-text-3", ENTER)}
					data-testid="transcript-line"
				>
					{item.text}
				</li>
			);
		case "level":
			return (
				<li
					className={cn("text-meta text-text-3", ENTER)}
					data-testid={
						item.outcome === "mode_kept"
							? "transcript-mode-kept"
							: "transcript-unattended"
					}
				>
					{item.text}
				</li>
			);
		// Work is drawn by its segment's row (`WorkRow`).
		case "tools":
		case "gateway":
		case "thought":
		case "thinking":
			return null;
		case "ask": {
			// The dock is the one place to answer; where it was asked, a line points there (#1101 cat 8).
			if (ask?.state === "waiting" && runId) return <AskLine ask={ask} />;
			// An ask no step carries keeps its own line where it was (#820).
			if (!ask || ask.step !== undefined) return null;
			const end = askEnd(ask);
			const long = commandSummary(askTitle(ask))?.replace("Runs ", "");
			return (
				<li
					className={cn(
						"text-meta [overflow-wrap:anywhere]",
						ask.state === "waiting" ? "text-warn" : "text-text-3",
						ENTER,
					)}
					data-testid="transcript-ask"
					data-state={ask.state}
				>
					{askWho(ask, agent)} asked to run{" "}
					{long ?? shortPath(askTitle(ask), cwd)}:{" "}
					{end.charAt(0).toLowerCase() + end.slice(1)}
				</li>
			);
		}
		case "artifact":
			return <TranscriptPage artifact={item.artifact} at={item.at} />;
		case "subagent":
			return null;
		case "operator": {
			if (item.restart)
				return (
					<RestartNote
						itemKey={item.key}
						restart={item.restart}
						stopSaid={item.stopSaid}
						text={item.text}
						session={item.session}
						senders={item.senders}
						inputs={item.inputs}
						agent={agent}
					/>
				);
			if (item.system && !item.inbound)
				return (
					<RestartNote
						itemKey={item.key}
						cause={item.system}
						text={item.text}
						senders={item.senders}
						inputs={item.inputs}
						agent={agent}
					/>
				);
			if (item.inbound)
				return (
					<TurnInputAside itemKey={item.key} inputs={item.inputs} agent={agent}>
						<InboundRowView
							nowBy={item.nowBy}
							row={{
								...item.inbound,
								state: item.inbound.state === "failed" ? "failed" : "delivered",
								arrivedAt: item.at,
								text: item.text,
							}}
						/>
					</TurnInputAside>
				);
			// Only the user's own sent words can be edited (#1193): never a queued one, a starter's brief or an app's.
			const own =
				!item.senders &&
				!item.key.startsWith("queued-") &&
				(item.state !== "started" || !briefFrom);
			return (
				<EditableMessage
					itemKey={item.key}
					seq={own ? item.seq : undefined}
					text={item.text}
				>
					{(edit) => (
						<SentMessage
							item={item}
							chat={chat}
							runName={runName}
							briefBy={briefBy}
							briefFrom={briefFrom}
							note={note}
							runId={runId}
							agent={agent}
							edit={edit}
							onFork={onFork ? () => onFork(item.key) : undefined}
						/>
					)}
				</EditableMessage>
			);
		}
		case "end": {
			if (item.interrupted)
				return (
					<li
						className={cn(
							"flex flex-col gap-2 rounded-pool bg-surface-2 px-3.5 py-3",
							ENTER,
						)}
						data-testid="transcript-interrupted"
					>
						<span className="font-semibold">{item.text}</span>
						<span
							className="text-text-2 [overflow-wrap:anywhere]"
							data-testid="transcript-interrupted-reason"
						>
							{item.detail}
						</span>
					</li>
				);
			const failure =
				item.tone === "failed"
					? failureSentence(agent, item.error, loginHint)
					: null;
			return (
				<li className={cn("space-y-1", ENTER)} data-testid="transcript-end">
					<p className="flex flex-wrap items-baseline gap-x-2 text-text-2">
						{failure ? (
							<span className="[overflow-wrap:anywhere]">
								<Status
									kind={
										endStatus && STOP_KINDS.has(endStatus)
											? endStatus
											: "failed"
									}
									className="text-body"
								/>
								{item.at ? ` at ${formatClock(item.at)}` : ""}: {failure.said}
								{failure.detail && failure.next ? ` ${failure.next}` : ""}
							</span>
						) : (
							<span className="[overflow-wrap:anywhere]">
								{item.error && (
									<X
										aria-label="Failed"
										className="mr-2 inline size-3.5 align-[-2px] stroke-[2] text-danger"
									/>
								)}
								{item.stoppedBy ? (
									<>
										Stopped by <Stopper by={item.stoppedBy} />
										{item.text.slice(stoppedWords(item.stoppedBy).length)}
									</>
								) : (
									item.text
								)}
								{item.detail ? ` ${item.detail}` : ""}
								{/[.!?]$/.test(item.detail ?? item.text) ? "" : "."}
							</span>
						)}
						{item.hint && (
							<span className="text-text-2" data-testid="transcript-end-hint">
								{item.hint}
							</span>
						)}
					</p>
					{failure?.detail && (
						// The agent's raw words stay one click away, under the sentence that explains them.
						<details className="text-meta text-text-3">
							<summary className="inline-flex min-h-6 cursor-pointer items-center hover:text-text-1">
								{STOP_SOURCE_WORDS[failure.source ?? "agent"]}
							</summary>
							<Block spec={errorDetailBlock} data={{ text: failure.detail }}>
								<p
									className="pr-8 [overflow-wrap:anywhere]"
									data-testid="transcript-end-detail"
								>
									{failure.detail}
								</p>
							</Block>
						</details>
					)}
				</li>
			);
		}
		case "empty":
			return (
				<li
					className="py-6 text-center text-text-2"
					data-testid="transcript-empty"
				>
					{item.text}
				</li>
			);
		case "inbound":
			return <InboundRowView row={item.row} />;
		case "outcome":
			return (
				<TurnInputAside itemKey={item.key} inputs={item.inputs} agent={agent}>
					<OutcomeRow item={item} />
				</TurnInputAside>
			);
		case "node":
			return (
				<TurnInputAside itemKey={item.key} inputs={item.inputs} agent={agent}>
					<TranscriptNode
						event={item.event}
						runId={runId}
						nowBy={item.nowBy}
						changed={item.changed}
					/>
				</TurnInputAside>
			);
	}
});

/** PrismaLens telling the agent what you decided: a quiet marked line, never your message. */
function OutcomeRow({
	item,
}: {
	item: Extract<TranscriptItem, { kind: "outcome" }>;
}) {
	const detail = item.verdict === "approved" ? "" : plainExcerpt(item.text);
	return (
		<li
			className={cn(
				"flex min-w-0 items-center gap-1.5 text-meta text-text-3",
				ENTER,
			)}
			data-testid="transcript-outcome"
			data-verdict={item.verdict}
		>
			<Mark
				id="outcome"
				state={item.verdict}
				word={MARKS.outcome.words[item.verdict]}
				className="[&_svg]:size-3.5"
			/>
			<span className="truncate text-text-2">{item.title}</span>
			{detail && <span className="min-w-0 truncate">{detail}</span>}
			<span className="ml-auto shrink-0 tabular-nums">
				{formatClock(item.at)}
			</span>
		</li>
	);
}

/**
 * Your message, or the brief that started the run. Its sender, time and verb sit in the
 * hover beside it (`META_SENDER`, `META_STATE`); only a sender that isn't you and a verb
 * still pending or failed keep a visible line (#1101 operator review, 2026-11-15).
 */
/** Your message with its menu, and what the agent got for it while its details are open. */
function SentMessage({
	agent,
	edit,
	onFork,
	...message
}: {
	agent: string;
	edit: MessageEdit | undefined;
	onFork: (() => void) | undefined;
} & Omit<ComponentPropsWithRef<typeof OperatorMessage>, "received">) {
	const { item } = message;
	const [open, toggle] = useFold(turnInputFold(item.key), false);
	const inputs = item.inputs?.length ? item.inputs : null;
	return (
		<>
			<Surface
				id="message"
				ctx={messageCtx(
					item.text,
					onFork,
					undefined,
					messageQuote(item.text, itemEventKey(item.key)),
					edit,
					inputs ? toggle : undefined,
				)}
			>
				<OperatorMessage
					{...message}
					received={inputs ? { open, onToggle: toggle } : undefined}
				/>
			</Surface>
			{open && inputs && (
				<TurnInputRow inputs={inputs} agent={agent} onClose={toggle} />
			)}
		</>
	);
}

function OperatorMessage({
	item,
	chat,
	runName,
	briefBy,
	briefFrom,
	note,
	runId,
	received,
	...slot
}: {
	item: Extract<TranscriptItem, { kind: "operator" }>;
	chat?: boolean;
	runName?: string;
	briefBy: string;
	briefFrom?: string;
	note?: string;
	runId?: string;
	/** Set once the agent got something for it: the details' button. */
	received?: { open: boolean; onToggle: () => void };
} & ComponentPropsWithRef<"li">) {
	const meta = useMessageMeta();
	const brief = item.state === "started" && !chat;
	const from = item.senders?.[0];
	const starter = item.state === "started" && !from ? briefFrom : undefined;
	const who = from?.name ?? (item.state === "started" ? briefBy : "You");
	const word = brief
		? runName === "Ask"
			? "asked"
			: `brief for ${runName ?? "this run"}`
		: chat && item.state === "started"
			? "sent"
			: deliveryWord(item.state, item.mode, item.waitingOn);
	const steered = !brief && word === STEERED_WORD;
	const text = starter ? withoutStartedByLine(item.text) : item.text;
	const sender = META_SENDER.get(
		from ? "app" : starter ? "thread" : "you",
	).place;
	const verb = META_STATE.get(item.state);
	const lead = [sender === "hover" ? who : null, formatClock(item.at)]
		.filter(Boolean)
		.join(", ");
	return (
		<li
			className={cn(
				"group/msg relative flex max-w-(--own-w) flex-col gap-0.5 self-end rounded-pool bg-surface-3 px-3 py-2 text-read",
				ENTER,
			)}
			data-testid="transcript-operator"
			data-state={item.state}
			// The message menu's Slot hands its trigger props here; both sides read Enter and Escape.
			{...slot}
			{...meta.host}
			onKeyDown={(e) => {
				slot.onKeyDown?.(e);
				meta.host.onKeyDown(e);
			}}
		>
			<MessageMeta open={meta.open} dismissed={meta.dismissed} side="left">
				{lead}
				{verb === "hover" && !steered && (
					<>
						{", "}
						<span data-testid="transcript-delivery">{word}</span>
					</>
				)}
				{steered && (
					<Mark
						id="delivery"
						state="steered"
						word="Steered: sent now, stopping the agent's step"
						className="ml-1.5 align-[-2px]"
						testId="transcript-steered"
					/>
				)}
				{item.nowBy && `, sent now by ${item.nowBy}`}
				{note && `, ${note}`}
				{received && (
					<TurnInputButton
						{...received}
						words
						className={cn(
							"ml-1 align-middle max-md:ml-0 max-md:w-full max-md:justify-start",
							!meta.open && "max-md:hidden",
						)}
					/>
				)}
			</MessageMeta>
			{(sender === "shown" || verb === "shown") && (
				<span className="text-meta text-text-3">
					{from && <SenderName sender={from} />}
					{starter && (
						<Link
							to="/threads/$id"
							params={{ id: starter }}
							className={AUTHOR_LINK}
							data-testid="transcript-starter"
						>
							{who}
						</Link>
					)}
					{sender === "shown" && verb === "shown" && ", "}
					{verb === "shown" && (
						<span
							className={cn(item.state === "not_delivered" && "text-danger")}
							data-testid="transcript-delivery"
						>
							{word}
						</span>
					)}
				</span>
			)}
			<OwnClamp foldKey={item.key} text={text}>
				<OperatorBody
					text={text}
					files={item.attachments}
					quotes={item.quotes}
					references={item.references}
					senders={item.senders?.slice(1)}
					here={runId}
					base={runId ? `/api/threads/${runId}/attachments` : null}
				/>
			</OwnClamp>
			<CitedIn eventKey={itemEventKey(item.key)} />
		</li>
	);
}

/** Who wrote the words below it: a connected app links to its page; your own part of a batch says "You". */
function SenderName({ sender }: { sender: MessageSender }) {
	if (sender.you) return <>You</>;
	return (
		<>
			From{" "}
			{sender.app ? (
				<AppName id={sender.app} name={sender.name} />
			) : (
				sender.name
			)}
		</>
	);
}

/** Your message past about 6 lines shows them and Show more (`FOLD.operator`, #1101 cat 12). */
function OwnClamp({
	foldKey,
	text,
	children,
}: {
	foldKey: string;
	text: string;
	children: ReactNode;
}) {
	const [open, toggle] = useFold(`own:${foldKey}`);
	return (
		<Clamp
			lines={OWN_LINES}
			over={estimateLines(text, 70) > OWN_LINES}
			open={open}
			onToggle={toggle}
			testId="own-clamp"
		>
			{children}
		</Clamp>
	);
}

/** A sent message: each file and reference where its chip sat (#1101), any other below. */
function OperatorBody({
	text,
	files,
	quotes = [],
	references = [],
	senders = [],
	here,
	base,
}: {
	text: string;
	files: AttachmentView[];
	quotes?: Quote[];
	references?: ReferenceRef[];
	/** Later senders in a batch, each named where its words start. */
	senders?: MessageSender[];
	/** This transcript's thread: a quote or message from any other one links to its source (#1195). */
	here?: string;
	base: string | null;
}) {
	const page = useCitingThread();
	const at = here ?? page ?? undefined;
	const placed = files.filter((f) => f.at !== undefined && f.at <= text.length);
	const rest = files.filter((f) => !placed.includes(f));
	const named = placeReferences(text, references);
	const unnamed = references.filter((r) => !named.some((n) => n.ref === r));
	const sent = (r: ReferenceRef) => (
		<SentChip
			key={`${r.kind}:${r.id}`}
			attrs={{ chip: "ref", ref: r }}
			{...(r.kind === "message"
				? { cited: parseMessageRefId(r.id) ?? undefined }
				: {})}
			turnFromRow
		/>
	);
	const marks = [
		...senders.map((s) => ({
			at: s.at,
			end: s.at,
			node: (
				<span key={`from-${s.at}`} className="block text-meta text-text-3">
					<SenderName sender={s} />
				</span>
			),
		})),
		...placed.map((f) => ({
			at: f.at ?? 0,
			end: f.at ?? 0,
			node: <InlineFile key={f.id} file={f} base={base} />,
		})),
		...named.map((n) => ({ at: n.at, end: n.end, node: sent(n.ref) })),
	].sort((a, b) => a.at - b.at);
	const pieces: ReactNode[] = [];
	let from = 0;
	for (const m of marks) {
		if (m.at > from) pieces.push(text.slice(from, m.at));
		pieces.push(m.node);
		from = Math.max(from, m.end);
	}
	if (from < text.length) pieces.push(text.slice(from));
	return (
		<>
			{quotes.map((q) => (
				<SentChip
					key={`${q.source.threadId}:${q.source.seq ?? ""}:${q.text.slice(0, 64)}`}
					attrs={{ chip: "quote", quote: q, cut: false }}
					full={q.text}
					{...(at && q.source.threadId !== at
						? {
								cited: {
									threadId: q.source.threadId,
									key: q.source.key,
									turn: q.source.turn,
								},
							}
						: {})}
				/>
			))}
			{pieces.length > 0 && (
				<p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
					{pieces}
				</p>
			)}
			{unnamed.length > 0 && (
				<span className="flex flex-wrap gap-1">{unnamed.map(sent)}</span>
			)}
			{rest.length > 0 && base && <Attachments base={base} files={rest} />}
		</>
	);
}

/** A quote or reference the message carried, drawn as its composer chip was (chip-kinds.tsx). */
function SentChip({
	attrs,
	full,
	cited,
	turnFromRow,
}: {
	attrs: ChipAttrs;
	full?: string;
	/** Cited from another thread (#1195): the chip opens it at the message. */
	cited?: { threadId: string; key?: string; turn?: number };
	/** A `#` message carries no turn of its own: the stored citation has it. */
	turnFromRow?: boolean;
}) {
	const stored = useCitedTurn(cited?.threadId ?? "", cited?.key ?? "");
	const turn = cited?.turn ?? (turnFromRow ? stored : undefined);
	const view = chipView(attrs);
	const Icon = view.icon(attrs) ?? FileText;
	const label = (full ?? view.label(attrs)).slice(0, 300);
	const body = (
		<>
			<Icon className="size-3.5 shrink-0 text-text-3" aria-hidden />
			<span className="truncate">{view.label(attrs)}</span>
			{cited && turn && (
				<span className="shrink-0 text-text-2">turn {turn}</span>
			)}
		</>
	);
	const look =
		"mx-px inline-flex h-6 max-w-full min-w-0 items-center gap-1 self-start rounded-control bg-surface-4 px-1.5 align-middle text-meta text-text-2";
	return (
		<Hint label={cited ? `From another thread: ${label}` : label}>
			{cited ? (
				<Link
					to="/threads/$id"
					params={{ id: cited.threadId }}
					{...(cited.key ? { hash: `item-${cited.key}` } : {})}
					className={cn(look, "hover:text-text-1")}
					data-testid={`transcript-sent-${attrs.chip}`}
					{...chipData(attrs)}
					data-cited
				>
					{body}
				</Link>
			) : (
				<span
					className={look}
					data-testid={`transcript-sent-${attrs.chip}`}
					{...chipData(attrs)}
				>
					{body}
				</span>
			)}
		</Hint>
	);
}

/** A file inside a sent message's text: the composer's chip, opening the stored file. */
function InlineFile({
	file: f,
	base,
}: {
	file: AttachmentView;
	base: string | null;
}) {
	const href = base ? `${base}/${f.id}` : undefined;
	const image = f.mimeType.startsWith("image/");
	return (
		<Hint label={f.name} meta={sizeWord(f.size)}>
			<a
				href={href}
				{...(image
					? { target: "_blank", rel: "noreferrer" }
					: { download: f.name })}
				className="mx-px inline-flex h-6 max-w-64 items-center gap-1 rounded-control bg-surface-4 px-1.5 align-middle text-meta text-text-1 hover:bg-surface-3"
				data-testid="transcript-inline-file"
				{...fileChipData(f)}
			>
				{image && href ? (
					<img
						src={href}
						alt=""
						className="size-5 rounded-[4px] object-cover"
					/>
				) : (
					<FileText className="size-3.5 shrink-0 text-text-3" aria-hidden />
				)}
				<span className="truncate">{f.name}</span>
			</a>
		</Hint>
	);
}

/** Thumbnails for images, a file chip for text, each opening the stored file. */
function Attachments({
	base,
	files,
}: {
	base: string;
	files: AttachmentView[];
}) {
	return (
		<div
			className="mt-1 flex flex-wrap gap-2"
			data-testid="transcript-attachments"
		>
			{files.map((f) => {
				const href = `${base}/${f.id}`;
				return f.mimeType.startsWith("image/") ? (
					<a key={f.id} href={href} target="_blank" rel="noreferrer">
						<img
							src={href}
							alt={f.name}
							className="h-16 max-w-40 rounded-[var(--radius-control)] object-cover"
						/>
					</a>
				) : (
					<a
						key={f.id}
						href={href}
						download={f.name}
						{...fileChipData(f)}
						className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-[var(--radius-control)] bg-surface-2 px-2 text-meta text-text-1 hover:bg-surface-4"
					>
						<FileText className="size-3.5 shrink-0 text-text-3" />
						<span className="truncate">{f.name}</span>
					</a>
				);
			})}
		</div>
	);
}
