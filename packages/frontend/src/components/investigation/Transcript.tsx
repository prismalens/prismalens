// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ChipAttrs,
	compareKeys,
	isNeedsYou,
	type LinkTarget,
	parseMessageRefId,
	type Quote,
	type ReferenceRef,
	type ResumeCause,
	withoutStartedByLine,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	ArrowDown,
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
import { Clamp, estimateLines } from "@/components/kit/Clamp";
import { FoldArea } from "@/components/kit/FoldArea";
import { fact } from "@/components/kit/fact";
import { Mark } from "@/components/kit/Mark";
import { MARKS, markLook } from "@/components/kit/marks";
import { ResponseActions } from "@/components/kit/ResponseActionsPart";
import { Status, type StatusKind } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import { ArtifactCard } from "@/components/run/ArtifactCard";
import { PlMark } from "@/components/run/PlMark";
import type { RunStep } from "@/components/run/run-steps";
import { StepCard } from "@/components/run/StepCard";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import { AskAgent } from "@/components/thread/AskAgent";
import {
	CitedIn,
	useCitedTurn,
	useCitingThread,
} from "@/components/thread/composer/citations";
import { chipView } from "@/components/thread/composer/editor/chip-kinds";
import { messageQuote } from "@/components/thread/composer/quote-target";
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
import { CommandChip } from "@/components/ui/command-chip";
import { useSecondClock } from "@/hooks/use-clock";
import { useToast } from "@/hooks/use-toast";
import { useResolvedLinks } from "@/lib/api/hooks/use-thread-context-orpc";
import { useAppCommand } from "@/lib/app-commands";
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
	STALE_AFTER_S,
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
import {
	NODE_ICON,
	type RunFold,
	runFolds,
	statusWord,
	type TurnFold,
	turnFolds,
	workedLabel,
} from "@/lib/spine";
import { STOP_SOURCE_WORDS } from "@/lib/stop-causes";
import {
	nextTranscriptView,
	onTranscriptViewSwitch,
	transcriptViewLabel,
	useTranscriptView,
} from "@/lib/transcript-view";
import { type ChangedFile, reviewTurn } from "@/lib/turn-review";
import { type TurnSummary, turnSummary } from "@/lib/turn-summary";
import { cn } from "@/lib/utils";
import { stopReasons } from "@/registry/closed/stop-reason";
import { FoldLine } from "./FoldLine";
import { FoldProvider, useFold, useFoldState } from "./fold-state";
import { TurnEnd, type TurnSeq, useTurnFiles } from "./TurnEnd";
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

export { unfence } from "@/components/run/run-steps";

const ENTER =
	"motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200";

const LEVEL_TEST_ID = {
	allowed: "transcript-allowed",
	mode_kept: "transcript-mode-kept",
	unattended: "transcript-unattended",
} as const;

/** A group longer than this shows its ends and folds the middle (#811, very long step lists). */
/** The statuses a run's stop can leave a thread in that need you (the `stopReason` set). */
const STOP_KINDS: ReadonlySet<StatusKind> = new Set(
	stopReasons.members.map((r) => stopReasons.get(r).status).filter(isNeedsYou),
);

const FOLD_OVER = 8;
const FOLD_KEEP = 3;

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

/** Once a report exists, the work between the brief and the report folds behind one row. */
export interface WorkedFold {
	seconds: number;
	steps: number;
	open: boolean;
	onToggle: () => void;
}

const NONE: ReadonlySet<number> = new Set();

/** A tool group's own steps, and the ask on each; kept by identity while unchanged. */
interface GroupSteps {
	own: RunStep[];
	asks: (AskRecord | undefined)[];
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
	report,
	empty,
	worked,
	afterReport,
	lead,
	loginHint,
	limits,
	runId,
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
	incidentId?: string | null;
	/** The run's workspace, shown as `repo/` (walk f16). */
	cwd?: string | null;
	agent: string;
	steps?: TranscriptSteps;
	/** `Run 2`, in the brief's line and the report card. */
	runName?: string;
	/** Who wrote the brief: you, or PrismaLens when the alert started the run. */
	briefBy?: string;
	/** The starter thread's id: its name on the first prompt links there (#1101 cat 10.2). */
	briefFrom?: string;
	/** The report card's title and summary, when the run reported. */
	report?: {
		title: string;
		summary: string;
		/** The first way to stop the impact, with its command; null says it named none. */
		stop?: { title: string; command?: string } | null;
		/** The agent flagged text that tried to instruct it, so the stop's command asks to be read first. */
		flagged?: boolean;
		/** The report's lasting fix; null says it named none. */
		lasting?: string | null;
	} | null;
	/** What shows before anything is sent: the new conversation's box. */
	empty?: boolean;
	/** The agent's sign-in line, so a signed-out failure names its command. */
	loginHint?: string;
	/** What the run could not read, said beside its conclusion (#1020). */
	limits?: string | null;
	worked?: WorkedFold | null;
	/** Drawn right under the report card, outside the fold: the hypotheses card. */
	afterReport?: ReactNode;
	/** The first node: what started the thread, when it came from the world (#1020). */
	lead?: ReactNode;
	/** The run a waiting ask's inline card answers (#1020). */
	runId?: string;
	/** Each finished turn's work folds behind `Worked for …`; the answer stays out (#1020). */
	foldTurns?: { live: boolean };
	/** A thread that owes an answer: its first message is a message, never a brief (#1020). */
	chat?: boolean;
	/** Opens one sub-agent's read-only view (#1025). */
	onOpenSubagent?: (sessionId: string) => void;
}) {
	useRenderProbe("Transcript", { items, steps, worked, report });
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
	const brief = items.findIndex(
		(i) => i.kind === "operator" && i.state === "started",
	);
	const end = items.findIndex((i) => i.kind === "end" && i.report);
	const folds = !!worked && end > brief + 1;
	const beforeReport = useMemo(
		() =>
			new Set(
				end < 0
					? []
					: items
							.slice(0, end)
							.filter((i) => i.kind === "operator")
							.map((i) => i.key),
			),
		[items, end],
	);
	const live = foldTurns?.live;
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
		!!window,
	);
	// Alt+V has no control on screen (Settings › Appearance holds it), so a notice says where it went.
	const { toast } = useToast();
	useEffect(
		() =>
			window
				? onTranscriptViewSwitch((v) =>
						toast({
							title: `${transcriptViewLabel(v)} view`,
							description: markLook("viewLevel", v).word,
							duration: 2500,
						}),
					)
				: undefined,
		[toast, window],
	);
	useAppCommand("expandAll", () => setExpandAll((e) => !e), !!window);
	const level = expandAll ? "full" : view;
	const fold = useFoldState(level);
	const turns = useMemo(
		() => (live === undefined ? [] : turnFolds(items, live, level === "focus")),
		[items, live, level],
	);
	const ends = useMemo(
		() => turnEnds(items, groups, live ?? false),
		[items, groups, live],
	);
	const { turnAt, turnHidden, turnShut } = useMemo(() => {
		const turnAt = new Map<number, TurnFold>();
		const turnHidden = new Set<number>();
		const turnShut = new Set<number>();
		for (const t of turns) {
			turnAt.set(t.at, t);
			if (!fold.isOpen(t.key)) {
				for (const i of t.hidden) turnHidden.add(i);
				turnShut.add(t.start);
			}
		}
		return { turnAt, turnHidden, turnShut };
	}, [turns, fold]);
	const runs = useMemo(() => runFolds(items), [items]);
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
	// A turn the server sent folded opens once its steps load: one click, not two.
	const [loadedTurn, setLoadedTurn] = useState<string | null>(null);
	useEffect(() => {
		if (!loadedTurn) return;
		const t = turns.find((t) => itemEventKey(t.key.slice(5)) === loadedTurn);
		if (!t) return;
		fold.open([t.key]);
		setLoadedTurn(null);
	}, [loadedTurn, turns, fold]);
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
		if (!jumpKey) return;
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
	if (folds && worked && brief === -1)
		rows.push({
			key: "worked-top",
			at: null,
			node: <WorkedToggle worked={worked} />,
		});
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
		const group = groups.get(item.key);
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
				key: `${item.key}:turn`,
				at,
				node: (
					<TurnToggle
						fold={turn}
						summary={endOf.get(turn.key)?.full}
						runId={runId}
						seq={endOf.get(turn.key)?.seq}
						open={fold.isOpen(turn.key)}
						onToggle={toggleFold}
					/>
				),
			});
		const run = runAt.get(i);
		if (run && !turnHidden.has(i))
			push(i, {
				key: `${item.key}:run`,
				at,
				node: (
					<RunToggle
						fold={run}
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
		const shown =
			!turnHidden.has(i) &&
			!runHidden.has(i) &&
			(!folds ||
				worked?.open ||
				i <= brief ||
				i >= end ||
				item.kind === "artifact" ||
				// An incoming message's outcome is a result, never folded into the work (sheet §10).
				item.kind === "inbound");
		if (shown)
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
						reportTitle={report?.title}
						reportSummary={report?.summary}
						reportStop={report?.stop}
						reportFlagged={report?.flagged}
						reportLasting={report?.lasting}
						loginHint={loginHint}
						endStatus={i === lastEnd ? status : undefined}
						limits={limits}
						hasSteps={!!steps}
						group={group}
						open={has(steps?.open)}
						flagged={has(steps?.flagged)}
						highlight={
							lit !== null && group?.own.some((s) => s.n === lit) ? lit : null
						}
						ask={
							item.kind === "ask"
								? steps?.asks?.find((a) => a.askId === item.askId)
								: undefined
						}
						onToggle={steps?.onToggle}
						onSeeFlag={steps?.onSeeFlag}
						fileOf={steps?.fileOf}
						onOpenFile={steps?.onOpenFile}
						runId={runId}
						onOpenSubagent={onOpenSubagent}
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
				key: `${item.key}:remote-fold`,
				at,
				node: (
					<RemoteFoldToggle
						fold={remote}
						onOpen={
							window
								? (k) => window.onUnfold(k).then(() => setLoadedTurn(k))
								: undefined
						}
					/>
				),
			});
		const full = shown ? window?.fullFor?.(item) : null;
		if (full)
			push(i, {
				key: `${item.key}:full`,
				at,
				node: <ShowFull onShow={full} />,
			});
		if (folds && worked && i === brief)
			push(i, {
				key: `${item.key}:worked`,
				at,
				node: <WorkedToggle worked={worked} />,
			});
		const turnEnd = ends.get(i);
		const endTurn = turnEnd ? turnOfEnd.get(i) : undefined;
		const shut = !!endTurn && turnShut.has(endTurn.start);
		// Focus keeps a folded turn to its summary row and its answer (#1101 cat 12).
		if (turnEnd && !(shut && level === "focus"))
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
						quiet={shut}
						onOpenDiff={
							links ? () => links.open({ type: "diff", path: "" }) : undefined
						}
					/>
				),
			});
		if (i === end && report && afterReport)
			push(i, { key: `${item.key}:after`, at, node: afterReport });
	});
	// An opened turn or long run keeps your place: its rows scroll in one area (#1101 cat 12 item 6).
	if (level !== "full")
		for (const f of [...turns, ...runs]) {
			const open = "endKey" in f ? runOpen(f) : fold.isOpen(f.key);
			if (!open || areaOff.has(f.key)) continue;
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
							count={`${f.hidden.length} rows`}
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
	if (window)
		return (
			<FoldProvider value={fold}>
				<TranscriptLinksContext.Provider value={linkValue}>
					<EditProvider edit={edit} beforeReport={beforeReport}>
						<WindowedTranscript
							rows={rows}
							win={window}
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
				<EditProvider edit={edit} beforeReport={beforeReport}>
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
						<ReleaseOnUnfold
							open={!!worked?.open || turns.some((t) => fold.isOpen(t.key))}
						/>
						{/* A jump to a step unfolds its group; the growth must not pull the reader back to the bottom. */}
						<ReleaseOnUnfold open={(steps?.highlight ?? null) !== null} />
					</Conversation>
				</EditProvider>
			</TranscriptLinksContext.Provider>
		</FoldProvider>
	);
});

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
		() => ({ targets, href: links.href, open: links.open }),
		[links.href, links.open, targets],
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

/** `Worked for 4m 12s, 23 steps`: the steps-unfold row with the sidebar tree's disclosure chevron. */
function WorkedToggle({ worked }: { worked: WorkedFold }) {
	const label = workedLabel(worked.seconds, worked.steps);
	if (!label) return null;
	return (
		<li>
			<button
				type="button"
				onClick={worked.onToggle}
				aria-expanded={worked.open}
				className={TOOL_LINE}
				data-testid="worked-toggle"
			>
				<span className="truncate">{label}</span>
				<ToolLineChevron open={worked.open} />
			</button>
		</li>
	);
}

/**
 * A finished turn's steps as one line (#1101 cat 12 item 6): how long, what it ran and
 * what it edited, then PrismaLens's actions apart (#1101 cat 9.1).
 */
export function turnFoldParts(
	seconds: number | null,
	summary?: TurnSummary,
	changed: ChangedFile[] = summary?.files ?? [],
): { work: string; pl: string } {
	const parts = [workedLabel(seconds) ?? "Worked"];
	if (summary?.work) parts.push(summary.work);
	const { files, add, del } = reviewTurn(changed).reviewed;
	if (files.length) {
		const totals = files.some((f) => f.unknownLines) ? "" : ` +${add} −${del}`;
		parts.push(
			`Edited ${files.length} ${files.length === 1 ? "file" : "files"}${totals}`,
		);
	}
	return { work: parts.join(" · "), pl: summary?.pl ?? "" };
}

function TurnToggle({
	runId,
	seq,
	fold,
	summary,
	open,
	onToggle,
}: {
	runId?: string;
	seq?: TurnSeq;
	fold: TurnFold;
	summary?: TurnSummary;
	open: boolean;
	onToggle: (key: string) => void;
}) {
	const { files } = useTurnFiles(runId, seq, summary?.files ?? []);
	return (
		<li>
			<button
				type="button"
				onClick={() => onToggle(fold.key)}
				aria-expanded={open}
				className={TOOL_LINE}
				data-testid="turn-fold"
			>
				<FoldLine {...turnFoldParts(fold.seconds, summary, files)} />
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
const RESUME_WORDS: Readonly<Record<ResumeCause, string>> = {
	limit: "PrismaLens resumed after limit",
	retry: "PrismaLens tried again",
	wake: "PrismaLens woke the thread",
	compact: "PrismaLens compacted and resumed",
	idle_compact: "PrismaLens resumed after idle compaction",
	rewind: "PrismaLens sent the edited message",
	skip: "PrismaLens carried on without the refused message",
};

function RestartNote({
	itemKey,
	restart,
	text,
	session,
	inputs,
	agent,
	cause,
}: {
	itemKey: string;
	restart?: RestartVia;
	text: string;
	session?: string;
	inputs?: TurnInputRef[];
	agent: string;
	/** A resume PrismaLens wrote without a restart: its line names why. */
	cause?: ResumeCause;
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
						: "PrismaLens wrote this message"
				}
				data-testid="transcript-restart-label"
			>
				<span className="truncate">
					{restart
						? restartDivider(restart, Date.now(), session)
						: RESUME_WORDS[cause ?? "wake"]}
				</span>
				<ToolLineChevron open={open} />
			</button>
			{open && inputs?.length ? (
				<TurnInputs inputs={inputs} agent={agent} onToggle={toggle} />
			) : open ? (
				<p className="mt-1 whitespace-pre-wrap border-border border-l-2 pl-3 text-meta text-text-2">
					{text}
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
					data-hold-place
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
	open,
	onToggle,
}: {
	fold: RunFold;
	open: boolean;
	onToggle: (key: string) => void;
}) {
	const rows = fold.hidden.length;
	const steps = fold.steps
		? `, ${fold.steps} ${fold.steps === 1 ? "step" : "steps"}`
		: "";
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
					{open ? "Fold" : "Folded"} {rows} rows{steps}
				</span>
				<ToolLineChevron open={open} />
			</button>
		</li>
	);
}

/** What a tool group's row knows of the run's steps; every field is stable while its own steps are. */
interface RowSteps {
	hasSteps: boolean;
	group?: GroupSteps;
	open: ReadonlySet<number>;
	flagged: ReadonlySet<number>;
	highlight: number | null;
	onToggle?: (n: number) => void;
	onSeeFlag?: () => void;
	fileOf?: (s: RunStep) => { sha: string } | null;
	onOpenFile?: (s: RunStep) => void;
}

const TranscriptRow = memo(function TranscriptRow({
	item,
	cwd,
	agent,
	runName,
	briefBy,
	briefFrom,
	reportTitle,
	reportSummary,
	reportStop,
	reportFlagged,
	reportLasting,
	loginHint,
	limits,
	ask,
	runId,
	chat,
	onOpenSubagent,
	onFork,
	endStatus,
	note,
	hoverActions,
	...steps
}: RowSteps & {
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
	reportTitle?: string;
	reportSummary?: string;
	reportStop?: { title: string; command?: string } | null;
	reportFlagged?: boolean;
	reportLasting?: string | null;
	loginHint?: string;
	limits?: string | null;

	ask?: AskRecord;
	runId?: string;
	chat?: boolean;
	onOpenSubagent?: (sessionId: string) => void;
	/** Set on a response's last row, where the response row offers Fork too. */
	onFork?: (itemKey: string) => void;
}) {
	useRenderProbe("TranscriptRow", { item, ask, ...steps });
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
						You chose <span className="text-text-1">{item.choice}</span>
						{` · ${item.next}`}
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
					data-testid={LEVEL_TEST_ID[item.outcome]}
				>
					{item.text}
				</li>
			);
		case "tools":
			return <StepGroup item={item} steps={steps} cwd={cwd} />;
		case "ask": {
			// The dock is the one place to answer; where it was asked, a line points there (#1101 cat 8).
			if (ask?.state === "waiting" && runId)
				return (
					<li
						className={cn(
							"flex min-w-0 items-center gap-2 text-meta text-warn",
							ENTER,
						)}
						data-testid="transcript-ask-ref"
					>
						<ShieldAlert aria-hidden className="size-3.5 shrink-0" />
						<span className="min-w-0 truncate">
							{askWho(ask, agent)} asks to run {shortPath(askTitle(ask), cwd)}
						</span>
						<button
							type="button"
							onClick={() => goToAsk(ask.askId)}
							className="inline-flex shrink-0 items-center gap-1 rounded-control px-1 text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
							data-testid="transcript-ask-go"
						>
							Answer
							<ArrowDown aria-hidden className="size-3.5" />
						</button>
					</li>
				);
			// An ask no step carries keeps its own line where it was (#820).
			if (!ask || ask.step !== undefined) return null;
			const end = askEnd(ask);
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
					{askWho(ask, agent)} asked to run {shortPath(askTitle(ask), cwd)}:{" "}
					{end.charAt(0).toLowerCase() + end.slice(1)}
				</li>
			);
		}
		case "artifact":
			return <ArtifactCard artifact={item.artifact} />;
		case "finding":
			return <FindingRow finding={item.finding} />;
		case "gateway":
			return (
				<li
					className={cn(TOOL_LINE, "hover:text-text-2", ENTER)}
					data-testid="transcript-gateway"
					data-node={item.node}
				>
					<span
						className={cn(
							"flex size-3.5 shrink-0 items-center justify-center",
							item.failed ? "text-danger" : "text-text-3",
						)}
					>
						{item.failed ? (
							<X aria-label="Failed" className="size-3.5 stroke-[2]" />
						) : (
							<PlMark />
						)}
					</span>
					<span className="min-w-0 shrink-0 truncate">
						{plLabel(item.name, item.input, item.failed ? "failed" : "done")}
					</span>
					{item.outcome && (
						<span
							className={cn(
								"min-w-0 flex-1 truncate",
								item.failed ? "text-danger" : "text-text-3",
							)}
						>
							{item.outcome}
						</span>
					)}
				</li>
			);
		case "thought":
			return (
				<li
					className="flex h-7 min-w-0 items-center gap-2 text-meta text-text-3"
					data-testid="transcript-thought"
				>
					<Brain aria-hidden className="size-3.5 shrink-0 stroke-[1.75]" />
					Thought for {formatElapsed(item.seconds)}
				</li>
			);
		case "thinking":
			return <ThinkingLine since={item.since} quiet={item.quiet} />;
		case "subagent":
			return <SubagentNode agent={item.agent} onOpen={onOpenSubagent} />;
		case "operator": {
			if (item.restart)
				return (
					<RestartNote
						itemKey={item.key}
						restart={item.restart}
						text={item.text}
						session={item.session}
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
						inputs={item.inputs}
						agent={agent}
					/>
				);
			if (item.inbound)
				return (
					<TurnInputAside itemKey={item.key} inputs={item.inputs} agent={agent}>
						<InboundRowView
							row={{
								...item.inbound,
								state: item.inbound.state === "failed" ? "failed" : "delivered",
								arrivedAt: item.at,
								text: item.text,
							}}
						/>
					</TurnInputAside>
				);
			// Only the user's own sent words can be edited (#1193): never a queued one, never a starter's brief.
			const own =
				!item.key.startsWith("queued-") &&
				(item.state !== "started" || briefBy === "You");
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
			if (item.report && reportTitle !== undefined)
				return (
					<li
						className={cn(
							"flex flex-col gap-1.5 rounded-pool bg-surface-2 px-3.5 py-3 [overflow-wrap:anywhere]",
							ENTER,
						)}
						data-testid="transcript-report"
					>
						<span id="report" className="font-semibold">
							{reportTitle}
						</span>
						<span dir="auto" className="text-text-2">
							{reportSummary}
						</span>
						{limits && (
							<span className="text-meta text-warn" data-testid="report-limits">
								{limits}
							</span>
						)}
						{reportStop !== undefined && (
							<div className="flex flex-col gap-1" data-testid="report-stop">
								<span className="text-meta text-text-3">Stop the impact</span>
								{reportStop ? (
									<>
										<span dir="auto">{reportStop.title}</span>
										{reportStop.command && (
											<CommandChip command={reportStop.command} />
										)}
										{reportStop.command && reportFlagged && (
											<span
												className="text-meta text-warn"
												data-testid="report-flagged"
											>
												The agent flagged text that tried to instruct it while
												it worked. Read this command before you run it.
											</span>
										)}
									</>
								) : (
									<span className="text-text-2">None suggested.</span>
								)}
							</div>
						)}
						{reportLasting !== undefined && (
							<div className="flex flex-col gap-1" data-testid="report-lasting">
								<span className="text-meta text-text-3">Lasting fix</span>
								{reportLasting ? (
									<span dir="auto">{reportLasting}</span>
								) : (
									<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
										<span className="text-text-2">None named yet.</span>
										<AskAgent
											text={
												"What lasting fix would stop this from happening again?"
											}
											label="Ask the agent for a lasting fix"
											testId="report-ask-lasting"
										/>
									</span>
								)}
							</div>
						)}
						{item.hint && (
							<span
								className="text-meta text-text-3"
								data-testid="transcript-end-hint"
							>
								{item.hint}
							</span>
						)}
					</li>
				);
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
								{item.text}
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
					<TranscriptNode event={item.event} runId={runId} incidentId={null} />
				</TurnInputAside>
			);
	}
});

/**
 * A run of tool calls, one card per step. Past {@link FOLD_OVER} the middle
 * folds behind one control; a step opened or highlighted there unfolds it.
 */
/** A group's mark: the ring while one of its calls runs, the tool icon after. */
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

function GroupIcon({ live }: { live: boolean }) {
	return (
		<span className="flex size-3.5 shrink-0 items-center justify-center text-text-3">
			{live ? (
				<Ring className="size-3.5" />
			) : (
				<Wrench aria-hidden className="size-3.5 stroke-[1.75]" />
			)}
		</span>
	);
}

/** A group's failures as a mark: a cross and a count, the words in the hint. */
function FailMark({ n }: { n: number }) {
	const label = `${n} failed`;
	return (
		<Hint label={label}>
			<span
				role="img"
				aria-label={label}
				className="flex shrink-0 items-center gap-0.5 text-meta text-danger tabular-nums"
				data-testid="tools-failed"
			>
				<X aria-hidden className="size-3 stroke-[2]" />
				{n}
			</span>
		</Hint>
	);
}

function StepGroup({
	item,
	steps,
	cwd,
}: {
	item: Extract<TranscriptItem, { kind: "tools" }>;
	steps: RowSteps;
	cwd?: string | null;
}) {
	useRenderProbe("StepGroup", { item, group: steps.group });
	const [unfolded, setUnfolded] = useState(false);
	// Full opens every group; a hand choice holds until you leave the thread (#1101 cat 12).
	const [expanded, , setExpanded] = useFold(`group:${item.key}`);
	const own = steps.group?.own ?? [];
	const words = item.summary || `ran ${item.count} tools`;
	const summary = words.charAt(0).toUpperCase() + words.slice(1);
	// The agent's words lead; its steps fold to one line unless one needs you or was linked to.
	const needs =
		own.some((s) => steps.open.has(s.n) || steps.highlight === s.n) ||
		(steps.group?.asks ?? []).some((a) => a?.state === "waiting");
	// Once an ask or a link opened the group, it stays open: answering must not fold it away under the click.
	const held = useRef(false);
	if (needs) held.current = true;
	const open = expanded || held.current;
	if (!steps.hasSteps || own.length === 0)
		return (
			<li
				className="flex min-h-7 items-center gap-2 text-body text-text-2"
				data-testid="transcript-tools"
			>
				<Wrench
					aria-hidden
					className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
				/>
				<span className="truncate">{summary}</span>
			</li>
		);
	const live = own.findLast((s) => s.ok === null && !s.unfinished);
	const denied = (steps.group?.asks ?? []).filter(
		(a) => a?.state === "denied",
	).length;
	const failed = Math.max(0, item.failed - denied);
	const card = (s: RunStep) => (
		<StepCard
			key={s.callId}
			nested
			step={{ ...s, command: shortPath(s.command, cwd) }}
			open={steps.open.has(s.n)}
			onToggle={() => steps.onToggle?.(s.n)}
			highlight={steps.highlight === s.n}
			flagged={steps.flagged.has(s.n)}
			onSeeFlag={steps.onSeeFlag}
			ask={steps.group?.asks[own.indexOf(s)]}
			fileSha={steps.fileOf?.(s)?.sha}
			onOpenFile={steps.onOpenFile ? () => steps.onOpenFile?.(s) : undefined}
		/>
	);
	const groupCtx = (isOpen: boolean) => ({
		commands: own.map((s) => shortPath(s.command, cwd)).join("\n"),
		onToggle: () => {
			held.current = false;
			setExpanded(!isOpen);
		},
		facts: { is: { open: isOpen } },
	});
	if (!open && !needs) {
		// A failure never hides in a fold: it keeps its own line under the header.
		const broken = own.filter(
			(s, i) => s.ok === false && !steps.group?.asks[i],
		);
		return (
			<>
				<Surface id="tool.group" ctx={groupCtx(false)}>
					<li data-testid="transcript-tools" data-folded="">
						<button
							type="button"
							onClick={() => setExpanded(true)}
							className={cn(TOOL_LINE, "max-md:min-h-11")}
							aria-expanded={false}
							data-testid="tools-expand"
						>
							<GroupIcon live={!!live} />
							<span className="truncate">{summary}</span>
							{failed > 0 && <FailMark n={failed} />}
							{denied > 0 && (
								<span className="shrink-0 text-text-3">
									{denied} denied by you
								</span>
							)}
							<span className="flex-1" />
							<ToolLineChevron open={false} />
						</button>
						{live && (
							<p className="truncate pl-[22px] font-mono text-meta text-text-3">
								{shortPath(live.command, cwd)}
							</p>
						)}
					</li>
				</Surface>
				{broken.map(card)}
			</>
		);
	}
	// The middle folds, but a flagged or asked step stays in view (#1101 cat 9).
	const middle = own.length > FOLD_OVER ? own.slice(FOLD_KEEP, -FOLD_KEEP) : [];
	const pinned = (s: RunStep) =>
		steps.flagged.has(s.n) || !!steps.group?.asks[own.indexOf(s)];
	const hidden = new Set(middle.filter((s) => !pinned(s)));
	// Opening or linking a folded step unfolds the whole group, as a jump always did.
	const fold =
		!unfolded &&
		hidden.size > 0 &&
		!middle.some((s) => steps.open.has(s.n) || steps.highlight === s.n);
	const shown = fold ? own.filter((s) => !hidden.has(s)) : own;
	/** The folded run just before a shown step, if any. */
	const runBefore = (s: RunStep): RunStep[] => {
		const run: RunStep[] = [];
		for (
			let i = own.indexOf(s) - 1;
			i >= 0 && hidden.has(own[i] as RunStep);
			i--
		)
			run.unshift(own[i] as RunStep);
		return run;
	};
	return (
		<>
			{/* The header stays while steps show, so opening one never moves the page. */}
			<Surface id="tool.group" ctx={groupCtx(true)}>
				<li>
					<button
						type="button"
						onClick={() => {
							held.current = false;
							setExpanded(false);
						}}
						className={TOOL_LINE}
						aria-expanded
						data-testid="tools-collapse"
					>
						<GroupIcon live={!!live} />
						<span className="truncate">{summary}</span>
						{failed > 0 && <FailMark n={failed} />}
						<span className="flex-1" />
						<ToolLineChevron open />
					</button>
				</li>
			</Surface>
			{shown.map((s) => {
				const run = fold ? runBefore(s) : [];
				return (
					<Fragment key={s.callId}>
						{run.length > 0 && (
							<li>
								<button
									type="button"
									onClick={() => setUnfolded(true)}
									className={cn(TOOL_LINE, "pl-[22px] text-text-3")}
									data-testid="steps-unfold"
								>
									{run.length} more
								</button>
							</li>
						)}
						{card(s)}
					</Fragment>
				);
			})}
		</>
	);
}

/**
 * Evidence or a suspect the agent recorded (#1020): its own words as plain text. Evidence
 * whose quote was not found is marked unverified; a suspect keeps the agent's status word.
 */
function FindingRow({
	finding,
}: {
	finding: Extract<TranscriptItem, { kind: "finding" }>["finding"];
}) {
	const evidence = finding.type === "evidence";
	const Icon = NODE_ICON[evidence ? "evidence" : "suspect"];
	return (
		<li
			className={cn(
				"flex min-w-0 gap-2.5 rounded-surface bg-surface-1 px-3 py-2",
				ENTER,
			)}
			data-testid="transcript-finding"
			data-type={finding.type}
		>
			<Icon className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<p className="flex min-w-0 items-baseline gap-2 text-meta">
					<span className="text-accent">
						{evidence ? "Evidence" : "Suspect"}
					</span>
					{evidence && !finding.anchor && (
						<span className="text-warn" data-testid="finding-unverified">
							Unverified
						</span>
					)}
					<span className="ml-auto min-w-0 truncate text-text-3">
						{evidence ? (
							<span className="font-mono text-mono">
								{finding.path ?? finding.source}
							</span>
						) : (
							<span data-testid="finding-status" {...fact("cause")}>
								{statusWord(finding.status)}
							</span>
						)}
					</span>
				</p>
				<p dir="auto" className="[overflow-wrap:anywhere] text-text-1">
					{evidence ? finding.observation : finding.statement}
				</p>
			</div>
		</li>
	);
}

/** The dock card answering this ask: into view, focus on its first button. */
function goToAsk(askId: string) {
	const card = document.querySelector<HTMLElement>(
		`[data-ask-id="${CSS.escape(askId)}"]`,
	);
	card?.scrollIntoView({ block: "nearest" });
	(
		card?.querySelector<HTMLElement>(
			"button[aria-keyshortcuts]:not(:disabled)",
		) ?? card?.querySelector<HTMLElement>("button:not(:disabled)")
	)?.focus();
}

/** The live `Thinking for Ns` line: the one part of the transcript that reads the clock (#874). */
function ThinkingLine({
	since,
	quiet,
}: {
	since: string;
	quiet?: string | null;
}) {
	useRenderProbe("ThinkingLine");
	const now = useSecondClock();
	// With the thread's status known, Quiet and its time are the header's; without it, the record's.
	const s = now === null ? 0 : seconds(since, now);
	const stale = quiet === undefined ? s > STALE_AFTER_S : quiet !== null;
	return (
		<li
			className={cn(
				"flex items-center gap-2 tabular-nums",
				stale ? "text-warn" : "text-text-2",
			)}
			data-testid="transcript-thinking"
		>
			<span
				aria-hidden
				className={cn(
					"size-[7px] rounded-full",
					stale ? "bg-warn" : "breathe bg-live",
				)}
				data-testid="transcript-thinking-bar"
			/>
			{stale ? "Quiet" : "Thinking"}
			<span className="text-meta text-text-3">for {formatElapsed(s)}</span>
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
	const who = item.state === "started" ? briefBy : "You";
	const word = brief
		? runName === "Ask"
			? "asked"
			: `brief for ${runName ?? "this run"}`
		: chat && item.state === "started"
			? "sent"
			: deliveryWord(item.state, item.mode, item.waitingOn);
	const steered = !brief && word === STEERED_WORD;
	const text =
		item.state === "started" && briefFrom
			? withoutStartedByLine(item.text)
			: item.text;
	const sender = META_SENDER.get(
		item.state === "started" && briefFrom ? "thread" : "you",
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
					{sender === "shown" && briefFrom && (
						<Link
							to="/threads/$id"
							params={{ id: briefFrom }}
							className="text-text-2 underline decoration-hairline underline-offset-[3px] hover:text-text-1 hover:decoration-current focus-visible:outline-1 focus-visible:outline-accent"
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
					here={runId}
					base={runId ? `/api/threads/${runId}/attachments` : null}
				/>
			</OwnClamp>
			<CitedIn eventKey={itemEventKey(item.key)} />
		</li>
	);
}

/** A sent message: each placed file inline where its chip sat (#1101), the rest below it. */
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

function OperatorBody({
	text,
	files,
	quotes = [],
	references = [],
	here,
	base,
}: {
	text: string;
	files: AttachmentView[];
	quotes?: Quote[];
	references?: ReferenceRef[];
	/** This transcript's thread: a quote or message from any other one links to its source (#1195). */
	here?: string;
	base: string | null;
}) {
	const page = useCitingThread();
	const at = here ?? page ?? undefined;
	const placed = files
		.filter((f) => f.at !== undefined && f.at <= text.length)
		.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
	const rest = files.filter((f) => !placed.includes(f));
	const pieces: ReactNode[] = [];
	let from = 0;
	for (const f of placed) {
		const at = f.at ?? 0;
		if (at > from) pieces.push(text.slice(from, at));
		pieces.push(<InlineFile key={f.id} file={f} base={base} />);
		from = at;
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
			{references.length > 0 && (
				<span className="flex flex-wrap gap-1">
					{references.map((r) => (
						<SentChip
							key={`${r.kind}:${r.id}`}
							attrs={{ chip: "ref", ref: r }}
							{...(r.kind === "message"
								? { cited: parseMessageRefId(r.id) ?? undefined }
								: {})}
							turnFromRow
						/>
					))}
				</span>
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
		"inline-flex h-6 max-w-full min-w-0 items-center gap-1 self-start rounded-control bg-surface-4 px-1.5 text-meta text-text-2";
	return (
		<Hint label={cited ? `From another thread: ${label}` : label}>
			{cited ? (
				<Link
					to="/threads/$id"
					params={{ id: cited.threadId }}
					{...(cited.key ? { hash: `item-${cited.key}` } : {})}
					className={cn(look, "hover:text-text-1")}
					data-testid={`transcript-sent-${attrs.chip}`}
					data-cited
				>
					{body}
				</Link>
			) : (
				<span className={look} data-testid={`transcript-sent-${attrs.chip}`}>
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
