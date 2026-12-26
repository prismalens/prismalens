// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AccessLevel,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/config/harness";
import type { GitCommand, GitResult } from "@prismalens/contracts";
import {
	compareKeys,
	FIRST_MESSAGE_LOST,
	HOST_STOPS,
	retryAttachments,
	undeliveredFirstMessage,
} from "@prismalens/contracts";
import { QueryClientContext } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useNavigate,
	useSearch,
} from "@tanstack/react-router";
import { ChevronLeft, Plus, TriangleAlert } from "lucide-react";
import {
	type ReactNode,
	startTransition,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	defaultAccessOf,
	forLogin,
	modelName,
	useAgentChoice,
} from "@/components/agent/agent-choice";
import { sentChoices } from "@/components/agent/run-choices";
import { useThreadFollow } from "@/components/attention/thread-follow";
import { runFollowUpLevel } from "@/components/investigation/follow-up-level";
import { Transcript } from "@/components/investigation/Transcript";
import {
	RewindRowsProvider,
	rewindRowsOf,
} from "@/components/investigation/transcript/nodes.rewind";
import { hasTranscriptNode } from "@/components/investigation/transcript/registry";
import { unseenLabel } from "@/components/investigation/unseen.surface";
import {
	isConflict,
	useInvestigationRun,
} from "@/components/investigation/useInvestigationRun";
import {
	type HeldLine,
	WaitingList,
} from "@/components/investigation/WaitingList";
import {
	itemEventKey,
	type TranscriptWindow,
} from "@/components/investigation/WindowedTranscript";
import { BlockThread } from "@/components/kit/blocks";
import { DetailsDock } from "@/components/kit/DetailsDock";
import { dockFor } from "@/components/kit/details";
import { fact } from "@/components/kit/fact";
import {
	Status,
	type StatusKind,
	statusShort,
	statusWord,
} from "@/components/kit/Status";
import { toolsWord } from "@/components/run/RunTools";
import type { RunStep } from "@/components/run/run-steps";
import { Hint } from "@/components/shared/Hint";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { FaultBoundary } from "@/components/shell/Fault";
import {
	LayoutToggles,
	useRightPanelControl,
} from "@/components/shell/LayoutToggles";
import { RightPanel, useRightPanelWidth } from "@/components/shell/PanelShell";
import { StatusLabel } from "@/components/shell/ThreadStatus";
import type {
	PageState,
	ThreadPageControls,
} from "@/components/shell/thread.actions";
import { docksHere } from "@/components/thread/composer/decided";
import type { EvidenceFiles } from "@/components/thread/panel/FilesPane";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { toast } from "@/hooks/use-toast";
import { knownAccessLevel } from "@/lib/access-levels";
import { useAllowances } from "@/lib/api/hooks/use-allowances-orpc";
import { browserLinks } from "@/lib/api/hooks/use-browser-orpc";
import {
	useAnswerAsk,
	useAnsweredHere,
	useHandoffPreview,
	useResumeInvestigation,
	useSendMessageAgain,
	useSendQueuedNow,
} from "@/lib/api/hooks/use-investigations-orpc";
import { useOpenThreadAsks } from "@/lib/api/hooks/use-open-thread-asks";
import { usePreview } from "@/lib/api/hooks/use-previews-orpc";
import { useRepository } from "@/lib/api/hooks/use-repositories-orpc";
import { useScheduledItems } from "@/lib/api/hooks/use-scheduled-orpc";
import { useThreadContext } from "@/lib/api/hooks/use-thread-context-orpc";
import { usePanelPullRequests } from "@/lib/api/hooks/use-thread-pull-requests";
import {
	useLinksFollowSubagents,
	useThreadLinks,
} from "@/lib/api/hooks/use-thread-tree-orpc";
import {
	useFeedRow,
	useForkThread,
	useThreadRoots,
	useThreadStatuses,
	useVisitThread,
} from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { useAppCommand } from "@/lib/app-commands";
import { DECLINE_HINT } from "@/lib/ask-lines";
import { askRefusal, startedByPrismaLens } from "@/lib/ask-refusal";
import { uploadThreadAttachment } from "@/lib/attachments";
import { useOpeningRead, useReadAdvance } from "@/lib/attention/use-attention";
import { onCompose } from "@/lib/compose";
import {
	envelopeOf,
	interceptSend,
	messageFields,
	type SendEnvelope,
	uploadEach,
} from "@/lib/composer-send";
import { desktopBridge } from "@/lib/desktop";
import { type FileAt, stepFile } from "@/lib/evidence-files";
import { confirmed, failed } from "@/lib/feedback";
import {
	firstContentOf,
	later,
	markFirstContent,
	onFirstContent,
} from "@/lib/first-paint";
import { formatClock, formatDayClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { temporaryTabs } from "@/lib/glances";
import { deriveTranscript, firstToGo } from "@/lib/investigation-events";
import { lazyPart, useAfterFirstContent, useAfterFirstPaint } from "@/lib/lazy";
import { type LineMoment, sendWords, waitsWords } from "@/lib/line-words";
import {
	keepThreadView,
	type ReadingPlace,
	threadView,
} from "@/lib/reading-place";
import { RETRY_WORDS } from "@/lib/retry-words";
import { openAsksOf, withAlways, withAnswers } from "@/lib/run-asks";
import { fileFromParam, fileParam, touchedFiles } from "@/lib/run-panel";
import { settledWhy } from "@/lib/settled-words";
import { deriveSubagents } from "@/lib/subagents";
import { terminalStore } from "@/lib/terminal/store";
import { useThreadTerminalPlace } from "@/lib/terminal/thread-place";
import { threadLogin } from "@/lib/thread-login";
import { onPullThread } from "@/lib/thread-pull";
import {
	runStatusInfo,
	shownStatus,
	statusOf,
	statusWithAsks,
} from "@/lib/thread-status";
import { ThreadWindowEvents } from "@/lib/thread-window/window-events-context";
import { cn } from "@/lib/utils";
import { askAside, btwQuestion, onPrimeAside } from "./aside-bus";
import { BrowserMark } from "./BrowserMark";
import { BoxStandIn } from "./box/BoxStandIn";
import { useBoxPrefs } from "./box/box-prefs";
import { awaitsContext } from "./box/box-readings";
import type { DetailsBoxProps } from "./box/DetailsBox";
import { DetailsButton } from "./box/DetailsButton";
import type { ComposerLine, ComposerState } from "./Composer";
import { ComposerStandIn } from "./ComposerStandIn";
import { decidedForYou } from "./composer/decided";
import type { OutsideAdd, OutsideItem } from "./composer/outside";
import { openNewThread, quoteOf, setItemJumper } from "./composer/quote";
import type { SendFace } from "./composer/send-face";
import { scopedChangesOptions } from "./diff/use-scoped-changes";
import type { FindView } from "./find/find-highlight";
import { GitStateChip, GitStateStrip } from "./git/GitStateChip";
import type { GitStateCtx } from "./git/git-state.actions";
import { useGitAction } from "./git/use-git-action";
import { useOpenBox } from "./open-box";
import { notOpenedLine, openingLine } from "./opening";
import { OVER_ROOM, OverLine } from "./over/OverLine";
import { ParentLink } from "./ParentLink";
import { CommandPane } from "./panel/CommandPane";
import { type TabRef, useTabHost } from "./panel/open-tab";
import { PagePane, pageAt } from "./panel/PagePane";
import { PanelStack } from "./panel/PanelStack";
import type { PullRequestView } from "./panel/PullRequests";
import type { DockTab } from "./panel/panel-layout";
import { hasDesktopBrowser, hrefOf, placeOf } from "./panel/panel-links";
import { KIND_TAB, type PanelSearch } from "./panel/panel-model";
import { panelTabOf } from "./panel/panel-tabs";
import { openBeside } from "./panel/thread-browser";
import { useDetailsCard } from "./panel/use-details-card";
import { usePanel } from "./panel/use-panel";
import { useThreadPanes } from "./panel/use-thread-panes";
import { SettledLine } from "./SettledLine";
import { SendTurn } from "./send-turn";
import {
	FailedDock,
	failedCause,
	ScheduledFailedDock,
	signInOf,
} from "./session/StopDocks";
import { usePageSlots } from "./slots";
import { headerPr, ThreadPrChip } from "./ThreadPrChip";
import {
	itemFromHash,
	threadLanding,
	useKeptPlace,
	wasOpenedBySend,
} from "./thread-landing";
import { useLineCrossing } from "./use-line-crossing";
import { useMessageEdit } from "./use-message-edit";
import { useRewind } from "./use-rewind";
import { useSentSwitch } from "./use-sent-switch";
import { useSettled } from "./use-settled";
import { useTranscriptJumps } from "./use-transcript-jumps";

const GitOutcome = lazyPart(
	() => import("./git/GitOutcome").then((m) => m.GitOutcome),
	<Loading rows={1} />,
	{
		now: true,
		failed: (retry, props) => (
			<Problem
				text="Could not load the Git result."
				onRetry={retry}
				back={
					<Button variant="text" size="sm" onClick={props.close}>
						Close
					</Button>
				}
			/>
		),
	},
);

/** The confirm loads when an edit, undo or restore opens it, not with the thread's first paint. */
const RewindDialog = lazyPart(
	() => import("./RewindDialog").then((m) => m.RewindDialog),
	null,
	{ now: true },
);

// The thread's first frame is its header, the folded transcript and a stand-in box; the
// composer, docks, rail and menus load after it (#1101 category 12).
const Composer = lazyPart(
	() => import("./Composer").then((m) => m.Composer),
	(p) => (
		<ComposerStandIn
			placeholder={p.placeholder}
			chipRow={!!(p.top || p.branch)}
		/>
	),
);
const DetailsBox = lazyPart(
	() => import("./box/DetailsBox").then((m) => m.DetailsBox),
	(p) => <BoxStandIn className={p.className} />,
);
const FollowButton = lazyPart(
	() =>
		import("@/components/attention/FollowButton").then((m) => m.FollowButton),
	<span className="size-7 shrink-0" aria-hidden />,
	// A header control on screen: the soon lane, not behind every later part on a slow link (#1101 bar 4.7).
);
const RunDock = lazyPart(() =>
	import("@/components/investigation/RunDock").then((m) => m.RunDock),
);
const AsideHost = lazyPart(() => import("./aside").then((m) => m.AsideHost));
/** How long the header waits for the list's status before it shows the run's own. */
const STATUS_WAIT_MS = 1500;
// A pane's own body draws only once the pane opens (#1130).
const PaneUnavailable = lazyPart(
	() => import("./panel/PaneBodies").then((m) => m.PaneUnavailable),
	null,
	{ now: true },
);
// Find's search loads with its bar, on first use; the page holds only whether it is open (#1130).
const FindHost = lazyPart(
	() => import("./find/FindBar").then((m) => m.FindHost),
	null,
	{ now: true },
);
const SettleDialog = lazyPart(() =>
	import("@/components/shell/SettleDialog").then((m) => m.SettleDialog),
);
const TranscriptRail = lazyPart(() =>
	import("./rail/TranscriptRail").then((m) => m.TranscriptRail),
);
const ThreadMenu = lazyPart(
	() => import("@/components/shell/ThreadMenu").then((m) => m.ThreadMenu),
	(p) => <span className={p.triggerClassName} aria-hidden />,
);

// Panes that bring a diff, highlighting or a browser load when opened (#1101 category 12).
// The panel's frame loads when the panel opens; the docked box is the first paint (#1176).
const ThreadPanel = lazyPart(
	() => import("./panel/ThreadPanel").then((m) => m.ThreadPanel),
	<Loading rows={3} />,
	{ now: true },
);
const KindTab = lazyPart(
	() => import("./panel/KindTab").then((m) => m.KindTab),
	<Loading />,
	{ now: true },
);
const FilesPane = lazyPart(
	() => import("@/components/thread/panel/FilesPane").then((m) => m.FilesPane),
	<Loading />,
	{ now: true },
);
const PullRequestsTab = lazyPart(
	() => import("./panel/ListTabs").then((m) => m.PullRequestsTab),
	<Loading />,
	{ now: true },
);
const SubagentsTab = lazyPart(
	() => import("./panel/ListTabs").then((m) => m.SubagentsTab),
	<Loading />,
	{ now: true },
);
const SubagentPane = lazyPart(
	() => import("./SubagentPane").then((m) => m.SubagentPane),
	<Loading />,
	{ now: true },
);
const DiffSurface = lazyPart(
	() => import("./diff/DiffSurface").then((m) => m.DiffSurface),
	<Loading />,
	{ now: true },
);
// On a diff landing the surface imports while this page evaluates, so the first render has it.
if (firstContentOf() === "diff") DiffSurface.preload(true).catch(() => {});
// The diff surface's own late parts (the tree), fetched before the pane opens.
const DiffParts = lazyPart(() =>
	import("./diff/DiffSurface").then(async (m) => {
		await m.preloadDiffParts();
		return () => null;
	}),
);
const FileView = lazyPart(
	() => import("./diff/FileView").then((m) => m.FileView),
	<Loading />,
	{ now: true },
);
const PrView = lazyPart(
	() => import("./panel/PrView").then((m) => m.PrView),
	<Loading />,
	{ now: true },
);
const ThreadBrowser = lazyPart(
	() => import("./panel/HostBrowserPane").then((m) => m.HostBrowserPane),
	<Loading />,
	{ now: true },
);

/** A session that received the prompt can pick up where it stopped. */
const RETRY_NOTE = "Try that again.";

/** Where Back goes: New thread, on the thread's project when it has one. */
function backOf(inv: { repositoryId?: string | null }) {
	if (inv.repositoryId)
		return {
			to: "/new" as const,
			search: { project: inv.repositoryId },
			label: "Back to New thread in this project",
		};
	return { to: "/" as const, search: {}, label: "Back home" };
}

/**
 * A project or no-subject thread's own page (#1020): the transcript spine,
 * the status box and the right panel, both closed until you open them, and the
 * shared composer. Its title is the user's first line, shown as plain text.
 */
/** `#item-<seq>` or `#item-<branch>:<seq>`: the item a link opens the thread at (#1101 cat 12). */
/** A link that opens this thread at one tab: it names the thing, not the view. */
function tabLink(tab: TabRef): string {
	const url = new URL(window.location.pathname, window.location.origin);
	url.searchParams.set("panel", tab.type);
	if (tab.key) url.searchParams.set("key", tab.key);
	return url.toString();
}

/** Index entries before the loaded window: the phone's "N earlier" (#1101 category 5). */
function earlierCount(
	entries: readonly (readonly [string, ...unknown[]])[] | undefined,
	lo: string | null,
): number {
	if (!entries || !lo) return 0;
	return entries.filter((e) => compareKeys(e[0], lo) < 0).length;
}

const NO_FIND: FindView = {
	open: false,
	query: "",
	caseSensitive: false,
	hits: [],
	current: null,
};

export function ThreadPage({ id }: { id: string }) {
	// A diff landing draws its tree first; the transcript column keeps its loading rows until
	// then (#1101 category 12).
	const afterFirst = useAfterFirstContent();
	const transcriptWaits = !afterFirst && firstContentOf() === "diff";
	const [landing] = useState(() => threadLanding(id));
	// A link goes to its item; without one, a thread left mid-way reopens at that place.
	const [linked] = useState(itemFromHash);
	const [saved] = useState(() => (linked ? null : threadView(id).place));
	// With no link, the thread opens at its first unseen event (#1101 category 3).
	const run = useInvestigationRun(id, {
		windowed: landing,
	});
	const openingRead = useOpeningRead(id);
	const rewind = useRewind();
	const rewindRows = useMemo(() => rewindRowsOf(run.events), [run.events]);
	const win = run.window;
	const leftAt = useKeptPlace(saved, win);
	const { harnesses, instances, effective, axes } = useAgentChoice();
	const resume = useResumeInvestigation("inline");
	const [resumeError, setResumeError] = useState<string | null>(null);
	const [settling, setSettling] = useState(false);
	// A phone's header keeps the title and folds its controls into ⋯ (#1101 category 5).
	const phone = useMediaQuery(PHONE);
	const search = useSearch({ from: "/_authenticated/threads/$id" });
	const navigate = useNavigate();
	const panel = usePanel({ threadId: id, search, glances: temporaryTabs });
	const panelOpen = panel.open;
	const openPanel = panel.show;
	const closePanel = panel.close;
	const [openSteps, setOpenSteps] = useState(() => threadView(id).steps);
	useEffect(() => keepThreadView(id, { steps: openSteps }), [id, openSteps]);
	const keepPlace = useCallback(
		(place: ReadingPlace | null) => keepThreadView(id, { place }),
		[id],
	);
	const [draft, setDraft] = useState("");
	// Why a rewind kept its edited text in the box unsent; it goes when the box empties.
	const [keptWhy, setKeptWhy] = useState<string | null>(null);
	// What the page adds to the box, held until the box has taken it.
	const [outside, setOutside] = useState<OutsideItem[]>([]);
	const outsideId = useRef(0);
	const addToBox = useCallback((add: OutsideAdd) => {
		const id = ++outsideId.current;
		setOutside((all) => [...all, { ...add, id }]);
	}, []);
	const onOutside = useCallback(
		(last: number) => setOutside((all) => all.filter((x) => x.id > last)),
		[],
	);
	const onDraft = useCallback((t: string) => {
		setDraft(t);
		if (!t.trim()) setKeptWhy(null);
	}, []);
	const [focusSignal, setFocusSignal] = useState(0);
	const [fromSend] = useState(() => wasOpenedBySend(id));
	// A write from the panel (a review reply) lands while no run streams: read it once.
	const pullWindow = win?.pull;
	useEffect(
		() => onPullThread((tid) => tid === id && pullWindow?.()),
		[id, pullWindow],
	);
	useEffect(
		() =>
			onPrimeAside(id, (quote) => {
				addToBox({ kind: "aside", quote });
				setFocusSignal((n) => n + 1);
			}),
		[id, addToBox],
	);
	const inv = run.investigation;
	// The rail and the panel's contents render after the transcript paints, in slices (#1101 category 12).
	const settled = useAfterFirstPaint(!run.isLoading && !!inv);
	// Settle's dialog part loads before it is asked for: a slow link adds a round trip.
	useEffect(() => {
		if (settled) void SettleDialog.preload();
	}, [settled]);
	// A diff landing's panel is its first content, so it renders in the first pass.
	const [diffLanding] = useState(() => firstContentOf() === "diff");
	const panelReady = settled || (diffLanding && !run.isLoading && !!inv);
	const title = inv?.title ?? "Thread";
	usePageTitle(title);
	const harness = harnesses.find((h) => h.id === inv?.harness);
	// A thread whose agent never started recorded none: its next send runs the default (#1101 6).
	const [sentSwitch, setSentSwitch] = useSentSwitch({
		harness: inv?.harness,
		active: run.isActive,
		refresh: run.refetch,
	});
	const boxHarness = sentSwitch
		? harnesses.find((h) => h.id === sentSwitch.harness)
		: inv?.harness
			? forLogin(harness, instances, inv.agentInstance)
			: effective;
	const repo = useRepository(inv?.repositoryId ?? "");
	const workspace = inv?.workspace;
	useThreadTerminalPlace(id, inv, {
		loading: run.isLoading,
		live: run.isActive,
	});
	const context = useThreadContext(inv?.id ?? null, run.isActive);
	const pulls = usePanelPullRequests(
		inv?.id ?? "",
		(context.data?.pullRequests.length ?? 0) > 0 ||
			!!context.data?.workspace?.repos.some((r) => r.branch),
	);
	const prLinks = pulls.prLinks;
	const statuses = useThreadStatuses([id]);
	const stoppedBy = statuses.data?.statuses[id]?.stoppedBy;
	const items = useMemo(
		() =>
			deriveTranscript(run.events, {
				pending: run.pending,
				...(win
					? {
							prior: {
								agent: win.context.agentBefore,
								ended: win.context.endsBefore > 0,
								operators: win.context.operatorsBefore,
							},
							atTail: !win.hasAfter,
						}
					: {}),
				nodes: hasTranscriptNode,
				modelName: (m) => modelName(harness, m) ?? m,
				agentName: (h) => harnesses.find((x) => x.id === h)?.label ?? h,
				run: inv
					? {
							id: inv.id,
							status: inv.status,
							live: run.isActive,
							stopRequested: run.stopRequested,
							error: inv.error,
							startedAt: inv.startedAt,
							completedAt: inv.completedAt,
							kind: inv.kind,
							continuable: false,
							lastTurnOutcome: inv.lastTurnOutcome,
							stoppedBy,
							accessLevel: inv.accessLevel,
							endReason: inv.endReason,
							cut: inv.cut ?? null,
							resetsAt: inv.session?.limit?.resetsAt ?? null,
						}
					: undefined,
			}),
		[
			run.events,
			run.pending,
			run.isActive,
			run.stopRequested,
			stoppedBy,
			win?.context,
			win?.hasAfter,
			inv,
			harness,
			harnesses,
		],
	);
	// Up in an empty box recalls the thread's own messages too, on a restored thread (#1101 row 13).
	const recallable = useMemo(
		() =>
			items
				.flatMap((i) => (i.kind === "operator" && !i.senders ? [i.text] : []))
				.reverse(),
		[items],
	);
	const lastMessageAt =
		items
			.flatMap((i) =>
				i.kind === "operator" && !i.senders && !i.restart ? [i.at] : [],
			)
			.at(-1) ?? null;
	const subagents = useMemo(
		() => deriveSubagents(run.events, { ended: !run.isActive }),
		[run.events, run.isActive],
	);

	const focusAfterPanel = useRef(false);
	useEffect(() => {
		if (!panelOpen && focusAfterPanel.current) {
			focusAfterPanel.current = false;
			setFocusSignal((n) => n + 1);
		}
		return onCompose((text) => {
			if (text) addToBox({ kind: "text", text });
			if (phone && panelOpen) {
				focusAfterPanel.current = true;
				closePanel();
			} else setFocusSignal((n) => n + 1);
		});
	}, [phone, panelOpen, closePanel, addToBox]);
	const [fileBack, setFileBack] = useState<FileAt | null>(null);
	const openFile = useCallback(
		(f: FileAt) => {
			const path = fileParam({ ...f, line: null, end: null });
			openPanel(
				{ panel: "files", path, ...(f.line ? { line: f.line } : {}) },
				{ from: "list" },
			);
		},
		[openPanel],
	);
	const openSubagent = useCallback(
		(sessionId: string) =>
			openPanel({ panel: "thread", section: `sub-agent:${sessionId}` }),
		[openPanel],
	);
	const toggleStep = useCallback(
		(n: number) =>
			setOpenSteps((o) => {
				const next = new Set(o);
				if (!next.delete(n)) next.add(n);
				return next;
			}),
		[],
	);
	const fileOfStep = useCallback(
		(s: RunStep) => stepFile(s, workspace),
		[workspace],
	);
	const jumps = useTranscriptJumps(
		win,
		run.steps,
		leftAt ? undefined : (linked ?? win?.landing ?? undefined),
		setOpenSteps,
		!!linked,
	);
	const sentAnswers = useAnsweredHere();
	const { data: allowed } = useAllowances();
	const answeredAsks = useMemo(
		() => withAlways(withAnswers(run.asks, sentAnswers), allowed),
		[run.asks, sentAnswers, allowed],
	);
	const steps = useMemo(
		() => ({
			all: run.steps,
			open: openSteps,
			onToggle: toggleStep,
			highlight: jumps.highlight,
			flagged: new Set<number>(),
			asks: answeredAsks,
			fileOf: fileOfStep,
			onOpenFile: (s: RunStep) => {
				const f = fileOfStep(s);
				if (f) openFile(f);
			},
		}),
		[
			run.steps,
			answeredAsks,
			jumps.highlight,
			openSteps,
			toggleStep,
			fileOfStep,
			openFile,
		],
	);
	const files: EvidenceFiles = useMemo(
		() => ({
			runId: id,
			workspace,
			touched: touchedFiles(run.steps, workspace, []),
			onOpen: openFile,
			stepFile: fileOfStep,
		}),
		[id, workspace, run.steps, fileOfStep, openFile],
	);

	const { sendMessage } = run;
	const sendWith = useCallback(
		async (text: string, fields: { model?: string; harness?: HarnessId }) => {
			const taken = await sendMessage(text, "queue", {
				kind: "chat",
				to: fields,
			});
			if (taken && fields.harness)
				setSentSwitch({ harness: fields.harness, model: fields.model });
		},
		[sendMessage, setSentSwitch],
	);
	/** Asks the API said wait no longer (409): neither their card nor the message box offers them again. */
	const [settledAsks, setSettledAsks] = useState<ReadonlySet<string>>(
		new Set(),
	);
	const { openAsks: listedAsks, answeredHere } = useOpenThreadAsks(
		id,
		run.events,
		run.openAsks,
		run.window?.delta,
	);
	const openAsks = useMemo(
		() => listedAsks.filter((a) => !settledAsks.has(a.askId)),
		[listedAsks, settledAsks],
	);
	const feedRow = useFeedRow(id);
	// Opening the thread marks it seen, and again when its run ends (#1101 cat 2.2, 22.2).
	// By the route's id: on a slow link the run may load after the person has left.
	useVisitThread(id, !run.isActive);
	// Read, not required: a page rendered without a provider still draws (tests, previews).
	const queryClient = useContext(QueryClientContext);
	// Settle's preview is read before Settle is picked, so Settle acts on the click (#1101 cat 20).
	const idle = settled && !run.isActive;
	useEffect(() => {
		if (idle)
			void queryClient?.prefetchQuery(
				orpc.threads.settlePreview.queryOptions({ input: { id } }),
			);
	}, [idle, queryClient, id]);
	const settle = useSettled(
		id,
		{
			info: statuses.data?.statuses[id],
			readAt: statuses.dataUpdatedAt,
		},
		feedRow,
		run.isActive || openAsks.length > 0,
	);
	const settledAt = settle.settled?.at ?? null;
	const heading = useRef<HTMLHeadingElement>(null);
	// The Settled line went with focus in it: the box takes it, or the title when the box is off.
	const focusAfterSettled = () => {
		setFocusSignal((n) => n + 1);
		requestAnimationFrame(() => {
			if (!document.activeElement || document.activeElement === document.body)
				heading.current?.focus();
		});
	};
	const declineAsk = useAnswerAsk();
	const { managesPairing: onHost, operates } = useOperator();
	const queueOn = usePreview("message-queue");
	const saveEdit = useRef<(() => Promise<void>) | null>(null);
	const editing = useMessageEdit(
		id,
		useCallback(
			(text: string, why: string) => {
				if (!text.trim()) return;
				addToBox({ kind: "text", text });
				setKeptWhy(why);
			},
			[addToBox],
		),
		useCallback(() => setFocusSignal((n) => n + 1), []),
	);
	const sendWaiting = useSendQueuedNow();
	const sendAgain = useSendMessageAgain();
	const resendMessage = (messageId: string) =>
		sendAgain.mutate(
			{ id, messageId },
			{
				onError: (e: unknown) =>
					toast({
						title: "Not sent again",
						description: getErrorMessage(e),
						variant: "destructive",
					}),
			},
		);
	const { goTo } = jumps;
	const wasSheet = useRef(false);
	useEffect(() => {
		const closed = wasSheet.current && !panelOpen;
		wasSheet.current = phone && panelOpen;
		if (!closed) return;
		const frame = requestAnimationFrame(() => {
			if (document.activeElement === document.body)
				document
					.querySelector<HTMLElement>(
						'[data-testid="thread-page"] header [data-testid="thread-menu"]',
					)
					?.focus();
		});
		return () => cancelAnimationFrame(frame);
	}, [panelOpen, phone]);
	const starting = items.some((i) => i.kind === "line" && i.key === "starting");
	const roots = useThreadRoots(id, !!inv?.repositoryId, starting);
	const openingNow = starting ? openingLine(roots.data?.roots ?? []) : null;
	const itemsRef = useRef(items);
	itemsRef.current = items;
	useEffect(() => {
		setItemJumper(goTo, (line) => {
			const hit = itemsRef.current.find(
				(i) =>
					"text" in i && typeof i.text === "string" && i.text.includes(line),
			);
			return hit ? itemEventKey(hit.key) : null;
		});
		return () => setItemJumper(null);
	}, [goTo]);
	useReadAdvance(
		id,
		jumps.range.last,
		openingRead.isFetched && win?.source === "server",
	);
	const unseen = openingRead.data;
	const divider = useMemo(
		() =>
			unseen?.firstUnseen && unseen.newCount > 0 && unseen.readAt
				? {
						key: unseen.firstUnseen,
						label: unseenLabel(
							unseen.newCount,
							formatDayClock(unseen.readAt, Date.now()),
						),
					}
				: undefined,
		[unseen],
	);
	const transcriptBox = useRef<HTMLDivElement>(null);
	// Slots on this page read the window, never the whole record (#1101 cat 12).
	const windowEvents = useMemo(
		() => (win ? { threadId: id, events: run.events } : null),
		[win, id, run.events],
	);
	const [findOpen, setFindOpen] = useState(false);
	const [findFocus, setFindFocus] = useState(0);
	const [find, setFind] = useState<FindView>(NO_FIND);
	const findNav = useRef<{ next: () => void; prev: () => void } | null>(null);
	const openFind = useCallback(() => {
		setFindOpen(true);
		setFindFocus((n) => n + 1);
	}, []);
	const closeFind = useCallback(() => {
		setFindOpen(false);
		setFind(NO_FIND);
	}, []);
	// A palette hit opens the thread with find at it (`?find=…#item-…`).
	const findParam = search.find;
	useEffect(() => {
		if (findParam) openFind();
	}, [findParam, openFind]);
	useAppCommand("find", openFind);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "F3" && findOpen) {
				e.preventDefault();
				if (e.shiftKey) findNav.current?.prev();
				else findNav.current?.next();
			}
		};
		return listenKeys(onKey);
	}, [findOpen]);
	// The painter loads the first time find opens, off the first paint; it then also clears
	// the hits when find closes (#1130).
	const findPainted = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: repaint when rows on screen or the window change.
	useEffect(() => {
		if (!find.open && !findPainted.current) return;
		findPainted.current = true;
		const root = transcriptBox.current;
		void import("./find/find-highlight").then((m) =>
			m.paintHighlights(root, find),
		);
	}, [
		find.open,
		find.query,
		find.caseSensitive,
		find.hits,
		find.current,
		jumps.range,
		win?.version,
		openSteps,
	]);
	const transcriptWindow: TranscriptWindow | undefined = useMemo(
		() =>
			win
				? {
						hasBefore: win.hasBefore,
						trimmed: win.trimmed,
						hasAfter: win.hasAfter,
						edges: win.edges,
						onBefore: () => void win.loadBefore(),
						onAfter: () => void win.loadAfter(),
						folded: win.folded,
						onUnfold: win.unfold,
						target: jumps.target,
						onRange: jumps.setRange,
						messages: win.index?.entries.length ?? 0,
						earlier: earlierCount(win.index?.entries, win.store.lo),
						onToTail: () => void win.toTail(),
						onFollow: win.follow,
						connection: win.connection,
						unsaved: win.unsaved,
						lost: win.lost,
						fullFor: jumps.fullFor,
						divider,
						left: leftAt,
						onPlace: keepPlace,
					}
				: undefined,
		[
			win,
			jumps.target,
			jumps.setRange,
			jumps.fullFor,
			divider,
			leftAt,
			keepPlace,
		],
	);
	const decided = useMemo(() => decidedForYou(run.events), [run.events]);
	const handed = useMemo(
		() =>
			new Set(
				run.events.flatMap((e) =>
					e.kind === "operator_message" && e.messageId ? [e.messageId] : [],
				),
			),
		[run.events],
	);
	const given = useMemo(
		() => [
			// An older read of the line can still list one the conversation has.
			...run.handed.filter((m) => !handed.has(m.messageId)),
			// What Send now put in the running turn, until the server lists it.
			...run.pending
				.filter(
					(p) =>
						p.mode === "now" &&
						!p.startsTurn &&
						!p.undelivered &&
						!handed.has(p.messageId ?? "") &&
						!run.handed.some((m) => m.messageId === p.messageId) &&
						!run.queued.some((m) => m.messageId === p.messageId),
				)
				.map((p) => ({
					messageId: p.messageId ?? p.id,
					text: p.text,
					attachments: p.attachments ?? [],
					quotes: p.quotes,
					references: p.references,
					kind: "person" as const,
					why: "Not with the agent yet",
					sending: true as const,
					handedAt: p.at,
				})),
		],
		[run.handed, run.pending, run.queued, handed],
	);
	const [removedHere, setRemovedHere] = useState<readonly string[]>([]);
	const settledIds = useMemo(
		() =>
			new Set([
				...handed,
				...removedHere,
				...run.events.flatMap((e) =>
					e.kind === "message_withdrawn" && e.messageId ? [e.messageId] : [],
				),
			]),
		[handed, removedHere, run.events],
	);
	const line = useLineCrossing({
		queued: run.queued,
		lineAt: run.lineAt,
		done: settledIds,
		given: useMemo(
			() => new Set([...given, ...run.unsure].map((m) => m.messageId)),
			[given, run.unsure],
		),
	});
	const waited = useRef(new Set<string>()).current;
	for (const m of [...line.rows, ...given])
		if (m.messageId) waited.add(m.messageId);
	const lineHeld = !!run.linePaused && run.queued.some((m) => !m.passesHold);
	const scheduled = useScheduledItems(id);
	// Too narrow to dock the box beside the transcript: the header's button opens it instead.
	const [areaW, setAreaW] = useState(0);
	const areaRef = useCallback((el: HTMLDivElement | null) => {
		if (!el || typeof ResizeObserver === "undefined") return;
		new ResizeObserver(([e]) => setAreaW(e.contentRect.width)).observe(el);
	}, []);
	const wide = areaW === 0 || dockFor(areaW) === "docked";
	const boxShown = !phone && wide;
	const oneMessage = recallable.length <= 1 && !win?.hasBefore;
	const firstTurn = oneMessage && (run.isActive || !inv?.startedAt);
	const { shows: boxShows } = useBoxPrefs();
	const agent = inv?.harness ?? context.data?.agent.harness ?? null;
	const slots = usePageSlots({
		contextInBox:
			boxShown &&
			boxShows("context") &&
			(!!inv?.usage?.size || awaitsContext(agent, firstTurn)),
		lineHeld,
		linePaused: run.linePaused,
		page: "thread",
		threadId: inv?.id ?? null,
		live: run.isActive,
		asks: openAsks,
		decided,
		draft,
		send: sendWith,
	});
	// A finished run's next message may take another model or effort; the run's own until picked (#1024).
	const [nextChoice, setNextChoice] = useState<{
		/** Another agent: the send hands the thread off to it in a new session (#1166). */
		harness?: HarnessId;
		model?: string;
		effort?: string | null;
		fast?: boolean;
		/** The next turn's permission; it stays the thread's after the send. */
		accessLevel?: AccessLevel;
	}>({});
	// An accepted follow-up pick is persisted on the thread, so its model is the thread's own (#1166).
	const lastModel = sentSwitch
		? (sentSwitch.model ?? null)
		: (inv?.model ?? null);
	// A thread that kept no workspace can't take a follow-up: a send forks it into a fresh one.
	const fork = useForkThread();
	const startsFresh =
		!!inv && run.ended && !run.resumable && inv.endReason !== "interrupted";
	// Another agent picked: the preview says what its new session gets, or why it can't (#1166).
	const switchTo = harnesses.find((h) => h.id === nextChoice.harness);
	// Another agent starts at its own effort and speed, not at the last one's.
	const standing = nextChoice.harness ? null : (sentSwitch ?? inv);
	const standingEffort = standing?.effort ?? null;
	const nextSend = useMemo(
		() => ({
			...nextChoice,
			...sentChoices(
				switchTo ?? boxHarness,
				nextChoice.model ?? lastModel,
				nextChoice,
				standingEffort,
			),
		}),
		[nextChoice, switchTo, boxHarness, lastModel, standingEffort],
	);
	const previewing = !!switchTo && !run.isActive && !startsFresh;
	const preview = useHandoffPreview(
		inv?.id ?? "",
		nextChoice.harness,
		previewing,
		nextChoice.effort,
	);
	const from = harness?.label ?? inv?.harness ?? "the agent";
	// A status line of five words or fewer; its hover carries the long account.
	const switchLine: { line: string; detail?: string } | null = !switchTo
		? null
		: startsFresh
			? {
					line: `New thread on ${switchTo.label}`,
					detail: `Next send starts a new thread on ${switchTo.label}.`,
				}
			: preview.isError
				? { line: "Couldn't preview the handoff" }
				: preview.data?.route === "return"
					? {
							line: `Back to ${switchTo.label}`,
							detail: `Next send returns to ${switchTo.label}'s own session; it gets only what it missed (${preview.data.carried}).`,
						}
					: preview.data
						? {
								line: `Switches to ${switchTo.label}`,
								detail: `Next send hands off from ${from} to ${switchTo.label} in a new session${
									preview.data.noReturn === "autonomous"
										? ` (${switchTo.label} can start work on its own when its session reopens)`
										: preview.data.noReturn === "default"
											? ", on its default, which its own session can't take"
											: ""
								}. It gets ${preview.data.carried}.`,
							}
						: { line: "Checking the handoff" };
	const modelLine =
		!nextChoice.harness &&
		!startsFresh &&
		nextChoice.model &&
		nextChoice.model !== lastModel
			? {
					line: `Next: ${modelName(harness, nextChoice.model) ?? nextChoice.model}`,
					detail: `Next send switches ${lastModel ? (modelName(harness, lastModel) ?? lastModel) : "its default model"} to ${modelName(harness, nextChoice.model) ?? nextChoice.model}. A new model may not reuse the cached context.`,
				}
			: null;
	const nextLine = run.isActive ? null : (switchLine ?? modelLine);
	// The server refuses a preflight problem too; a failed preview leaves the send to it.
	const switchBlocked = !previewing
		? null
		: preview.data?.preflight
			? `${preview.data.preflight.problem} ${preview.data.preflight.fix}`
			: preview.isPending
				? "Checking the handoff"
				: null;
	const forward = useCallback(
		async (
			env: SendEnvelope,
			now: boolean,
			retryFirst = false,
			retry = false,
		) => {
			if (startsFresh) {
				if (env.attachments.length && !retryFirst)
					throw new Error("Files can't start a new thread from here yet.");
				const forked = await fork.mutateAsync({
					id,
					mode: retryFirst ? "retry" : "fork",
					text: env.text,
					...(env.acceptRating ? { acceptRating: true } : {}),
					...(env.quotes.length ? { quotes: env.quotes } : {}),
					...nextSend,
				});
				await navigate({
					to: "/threads/$id",
					params: { id: forked.investigationId },
				});
				return;
			}
			const said = faceNow.current;
			const attachments = await uploadEach(env.attachments, (f) =>
				uploadThreadAttachment({ runId: id }, f),
			);
			const taken = await sendMessage(env.text, now ? "now" : "queue", {
				attachments,
				kind: "chat",
				...(retry ? { retry } : {}),
				fields: {
					...messageFields(env),
					...(retryFirst && env.attachmentsAt?.length
						? { attachmentsAt: env.attachmentsAt }
						: {}),
					...nextSend,
					...(now && keepsWork.current && !env.attachments.length
						? { keepWork: true }
						: {}),
				},
			});
			// Refused: the pick stays, since the thread is still on its own agent.
			if (!taken) return;
			// The thread moved on between the button and the press: say what became of it.
			if (!now && !retry && (taken === "queued") !== (said === "queue"))
				confirmed({
					key: `sent:${id}`,
					what: taken === "queued" ? "Added to queue" : "Sent",
				});
			// The chip's turn and the source's "Cited in" come from the rows this send kept (#1195).
			if (env.quotes.length || env.references.length)
				void queryClient?.invalidateQueries({
					queryKey: orpc.references.citations.key(),
				});
			if (nextChoice.harness)
				setSentSwitch({
					harness: nextChoice.harness,
					model: nextChoice.model,
					effort: nextSend.effort,
					fast: nextSend.fast,
				});
			setNextChoice({});
		},
		[
			id,
			sendMessage,
			nextChoice,
			nextSend,
			startsFresh,
			fork,
			navigate,
			queryClient,
			setSentSwitch,
		],
	);
	const faceNow = useRef<SendFace>("send");
	/** The box said the work goes on when a message is sent now. */
	const keepsWork = useRef(false);
	const { interceptors } = slots;
	const onSend = useCallback(
		(env: SendEnvelope, now: boolean) =>
			interceptSend(env, now, interceptors, forward),
		[interceptors, forward],
	);
	const [retrying, setRetrying] = useState(false);
	const retry = useCallback(() => {
		setRetrying(true);
		setResumeError(null);
		const unsent =
			inv?.kind === "chat" ? undeliveredFirstMessage(run.events) : undefined;
		const env: SendEnvelope = {
			text: unsent?.text ?? RETRY_NOTE,
			...retryAttachments(unsent?.attachments),
			quotes: unsent?.quotes ?? [],
			references: unsent?.references ?? [],
		};
		void interceptSend(env, false, interceptors, (message, now) =>
			forward(message, now, !!unsent, true),
		)
			.catch((error) => setResumeError(getErrorMessage(error)))
			.finally(() => setRetrying(false));
	}, [forward, interceptors, inv?.kind, run.events]);
	const threadPath = `/threads/${id}`;
	const showBrowser = useCallback(() => {
		openPanel({ panel: "browser" }, { from: "link" });
	}, [openPanel]);
	const links = useMemo(
		() => ({
			threadId: id,
			href: (t: Parameters<typeof hrefOf>[0]) => hrefOf(t, threadPath, prLinks),
			open: (t: Parameters<typeof hrefOf>[0]) => {
				const place = placeOf(
					t,
					hasDesktopBrowser() && browserLinks(queryClient),
					prLinks,
				);
				switch (place.to) {
					case "panel":
						return openPanel(place.search, { from: "link" });
					case "thread":
						return void navigate({
							to: "/threads/$id",
							params: { id: place.id },
						});
					case "subagent":
						return openSubagent(place.sessionId);
					case "artifact":
						return document
							.querySelector(`[data-artifact-id="${CSS.escape(place.id)}"]`)
							?.scrollIntoView({ block: "center" });
					case "browser":
						void openBeside(id, place.href);
						return showBrowser();
					case "tab":
						window.open(place.href, "_blank", "noreferrer");
				}
			},
		}),
		[
			id,
			threadPath,
			openPanel,
			prLinks,
			navigate,
			openSubagent,
			queryClient,
			showBrowser,
		],
	);
	const projectCode =
		!!workspace &&
		workspace.layout !== "folder" &&
		workspace.layout !== "unmapped";
	const subject = context.data ? KIND_TAB[context.data.kind] : null;
	const panes = useThreadPanes({
		subject,
		workspace: projectCode,
		folder: !!workspace,
		show: openPanel,
	});
	const shownTabs: TabRef[] = panelOpen
		? panel.view.shown.flatMap((tabId) => {
				const t = panel.view.tabs.find((x) => x.id === tabId);
				return t ? { type: t.type, ...(t.key ? { key: t.key } : {}) } : [];
			})
		: [];
	useTabHost({
		threadId: id,
		shown: shownTabs,
		tools: subject ? [...panes.tools, { id: "kind" }] : panes.tools,
		show: openPanel,
		openPane: panes.open,
	});
	const panelWidth = useRightPanelWidth();
	useAppCommand(
		"panelExpand",
		() => panelWidth.setFull(!panelWidth.full),
		panelOpen && panelWidth.can,
	);
	useAppCommand(
		"reopenTab",
		() => {
			panel.dock.undo();
			if (!panelOpen) panel.toggle();
		},
		panel.view.closes.length > 0,
	);
	// `+` lives in the panel: asked for while it is closed, its empty page or its tabs open.
	useAppCommand("paneAll", panel.toggle, !panelOpen);
	// A diff landing on a thread with no diff to draw (no worktree, a plain folder) has the
	// transcript as its first content; else the page waits out the hold (#1101 huge.binary).
	const drawsDiff =
		search.panel === "changes" && !!workspace && workspace.layout !== "folder";
	useEffect(() => {
		if (diffLanding && inv && !drawsDiff) markFirstContent();
	}, [diffLanding, inv, drawsDiff]);
	const startLinks = useThreadLinks(id, run.isActive);
	useLinksFollowSubagents(
		id,
		run.isActive
			? subagents.map((s) => `${s.sessionId}:${s.state}`).join(",")
			: "",
	);
	// After a rewrite every cached read of this thread is stale: diff, PR, checks, context.
	const rereadGit = () => {
		void queryClient?.invalidateQueries({
			predicate: (q) => JSON.stringify(q.queryKey).includes(id),
		});
		openPanel({ panel: "changes" });
	};
	const sendTurn = useCallback(
		(text: string) => forward(envelopeOf(text), false),
		[forward],
	);
	const [operation, setOperation] = useState<{
		id: string;
		repository?: string;
		command: GitCommand;
		result?: GitResult;
	}>();
	const runGitAction = useGitAction();
	const execute = async (command: GitCommand, repository?: string) => {
		const request = { command, repository, id };
		setOperation(request);
		const result = await runGitAction(request);
		if (result.error || result.comparison || result.conflicts)
			setOperation((current) =>
				current === request ? { ...request, result } : current,
			);
		else {
			setOperation((current) => (current === request ? undefined : current));
			toast({ title: result.message });
		}
	};
	const card = useDetailsCard({
		sendTurn,
		execute,
		running: run.isActive,
		reread: rereadGit,
		threadId: id,
		context: context.data,
		workspace,
		pulls: pulls.data,
		terminal: panes.tools.some((t) => t.id === "terminal" && !t.unavailable),
		openPr: (pr) =>
			openPanel({
				panel: "thread",
				section: pr ? `pull-requests:${pr.id}` : "pull-requests",
			}),
		openTerminal: () => panes.open("terminal"),
	});
	// The box holds the PR on wide screens; the header carries it when the box gives way.
	const box = useOpenBox({
		asked: search.box,
		docked: boxShown,
		onLanded: () =>
			void navigate({
				to: ".",
				search: (s: Record<string, unknown>) => ({ ...s, box: undefined }),
				replace: true,
			}),
	});
	// A schedule once had a panel tab, `panel=kind`; the box's row holds it.
	const oldRuns = search.panel === "kind" && context.data?.kind === "schedule";
	useEffect(() => {
		if (!oldRuns) return;
		void navigate({
			to: ".",
			search: (s: Record<string, unknown>) => ({
				...s,
				panel: undefined,
				box: "scheduled" as const,
			}),
			replace: true,
		});
	}, [oldRuns, navigate]);
	const autoAt = inv?.harness
		? HARNESS_REGISTRY[inv.harness as HarnessId]?.autoCompactPercent
		: null;
	// One short exchange has nothing to summarize; the meter waits for a second message.
	// A long first turn near the window counts too: the next send may need room.
	const meterShown =
		!!inv?.usage &&
		(!oneMessage || (!!inv.usage.size && inv.usage.used * 2 >= inv.usage.size));
	const counted = (context.data?.workspace?.repos ?? []).filter(
		(r) => r.additions !== null && r.deletions !== null,
	);
	const totals = counted.length
		? {
				added: counted.reduce((n, r) => n + (r.additions ?? 0), 0),
				removed: counted.reduce((n, r) => n + (r.deletions ?? 0), 0),
			}
		: null;
	const boxProps: DetailsBoxProps = {
		threadId: id,
		live: run.isActive,
		context: context.data,
		failed: context.isError,
		onRetry: () => void context.refetch(),
		card,
		project: repo.data
			? {
					id: repo.data.id,
					name: repo.data.fullName,
					iconUrl: repo.data.iconUrl ?? null,
					plain: repo.data.plain,
				}
			: context.data?.kind === "project"
				? context.data.project
				: null,
		lastMessageAt,
		agent,
		usage: inv?.usage,
		autoAt,
		first: firstTurn,
		terminal: panes.canTerminal ? terminalStore : null,
		...(workspace ? { onOpenDiff: () => openPanel({ panel: "changes" }) } : {}),
		onOpenPr: (prId) =>
			openPanel({ panel: "thread", section: `pull-requests:${prId}` }),
		onOpenSubagent: openSubagent,
		onOpenSubagents: () =>
			openPanel({ panel: "thread", section: "sub-agents" }),
		subagentsListed:
			panelOpen &&
			panel.view.tabs.some(
				(t) => t.type === "sub-agents" && panel.view.shown.includes(t.id),
			),
		onDrawn: box.onDrawn,
	};
	const backToBox = () => setFocusSignal((n) => n + 1);
	/** One tab's body: the thing itself, wherever its tab sits. */
	const bodyOf = (tab: DockTab): ReactNode => {
		if (!panelReady || !inv) return <Loading />;
		const { search: at } = panel.placeOf(tab);
		if (tab.type === "file") {
			const file = tab.key ? fileFromParam(tab.key, workspace) : null;
			if (!file || !workspace)
				return (
					<PaneUnavailable
						title="This file can't be opened here"
						why="The thread's folder doesn't hold its repository."
						testId="file-gone"
					/>
				);
			return (
				<FileView
					runId={id}
					threadId={id}
					workspace={workspace}
					repo={file.repo}
					path={file.path}
					line={at.line ?? file.line}
					live={run.isActive}
					onBack={() => {
						setFileBack({ ...file });
						openPanel({ panel: "files" });
					}}
					backLabel="Files"
					onShowChanges={() =>
						openPanel(
							{
								panel: "changes",
								path: `${file.repo}:${file.path}`,
								...(at.line ? { line: at.line } : {}),
							},
							{ from: "link" },
						)
					}
				/>
			);
		}
		switch (tab.type) {
			case "kind":
				if (!context.data) return <Loading />;
				return context.data.kind === "project" ? (
					<PanelStack>
						<KindTab context={context.data} />
					</PanelStack>
				) : (
					<PaneUnavailable
						title="No project here"
						why="This thread was not started from a project."
						testId="kind-none-here"
					/>
				);
			case "changes":
				return !workspace || workspace.layout === "folder" ? (
					<PaneUnavailable
						title="No diff for a folder"
						why="A plain folder has no git history to compare. Files shows what it touched."
						testId="changes-folder"
					/>
				) : (
					<DiffSurface
						runId={id}
						threadId={id}
						live={run.isActive}
						workspace={workspace}
						search={at}
						onSearch={(next) => panel.moveTo(tab.id, next)}
					/>
				);
			case "files":
				return workspace ? (
					<FilesPane files={files} back={fileBack} />
				) : (
					<PaneUnavailable
						title="No files here"
						why="This thread has no code worktree. Start a thread from a project to get one."
						testId="files-none-here"
					/>
				);
			case "browser":
				return <ThreadBrowser threadId={id} />;
			case "page":
				return tab.key ? (
					<PagePane
						key={tab.key}
						threadId={id}
						pageKey={tab.key}
						events={run.events}
						gen={win && win.store.gen >= 0 ? win.store.gen : undefined}
						onClose={() => panel.dock.close([tab.id])}
					/>
				) : null;
			case "command":
				return tab.key ? (
					<CommandPane
						key={tab.key}
						threadId={id}
						askId={tab.key}
						asks={openAsks}
						events={run.events}
						inProject={!!inv.repositoryId}
						onClose={closePanel}
					/>
				) : null;
			case "pull-requests":
				return (
					<PullRequestsTab
						prs={context.data ? threadPrs : undefined}
						failed={context.isError}
						onRetry={() => void context.refetch()}
						onOpen={openPrPanel}
					/>
				);
			case "pull-request": {
				const pr = threadPrs.find((p) => p.id === tab.key);
				if (!pr)
					return context.data ? (
						<PaneUnavailable
							title="This pull request isn't on the thread any more"
							why="It was unlinked. Close the tab, or open it on its host."
							testId="pr-gone"
						/>
					) : (
						<Loading />
					);
				return (
					<PrView
						key={pr.id}
						pr={pr}
						initialTab="checks"
						onAppend={(text) => {
							addToBox({ kind: "text", text });
							if (phone) {
								focusAfterPanel.current = true;
								closePanel();
							} else backToBox();
						}}
						threadId={inv.id}
						// Only a kept workspace has the diff a line opens in.
						onOpenFile={workspace?.repos?.length ? openPrFile : undefined}
						own={context.data?.ownPrIds?.includes(pr.id)}
					/>
				);
			}
			case "sub-agents":
				return (
					<SubagentsTab
						agents={startLinks.data ? threadSubagents : undefined}
						harness={context.data?.agent.harness ?? null}
						failed={startLinks.isError}
						onRetry={() => void startLinks.refetch()}
						onOpen={openSubagent}
					/>
				);
			case "sub-agent": {
				const agent =
					subagents.find((s) => s.sessionId === tab.key) ??
					startLinks.data?.subagents?.find((s) => s.sessionId === tab.key);
				if (!agent)
					return startLinks.data && !run.isLoading ? (
						<PaneUnavailable
							title="This sub-agent isn't on the thread"
							why="The thread keeps no record of it. Close the tab."
							testId="subagent-gone"
						/>
					) : (
						<Loading />
					);
				return (
					<SubagentPane
						key={agent.sessionId}
						runId={inv.id}
						agent={agent}
						events={run.events}
						live={run.isActive}
						cwd={workspace?.cwd}
						links={links}
						onOpenSubagent={openSubagent}
						fullFor={jumps.fullFor}
					/>
				);
			}
			default:
				return null;
		}
	};

	const answered = (run.error as { status?: number } | null)?.status;
	const gone = answered === 404;
	// A device the server turned away keeps nothing it read before.
	const shut = gone || answered === 401 || answered === 403;
	const ready = !run.isLoading && !shut && !!inv;
	useRightPanelControl({
		open: panelOpen,
		toggle: panel.toggle,
		disabled: !ready,
		controls: "thread-panel",
	});
	const back = inv ? backOf(inv) : backOf({});
	const prs = context.data?.pullRequests ?? [];
	const threadPrs = (pulls.data?.pullRequests ?? prs) as PullRequestView[];
	// The window's own view is the live one; the stored list has those it never reached.
	const threadSubagents = (startLinks.data?.subagents ?? []).map((s) => {
		const live = subagents.find((v) => v.sessionId === s.sessionId);
		return live ? { ...s, state: live.state } : s;
	});
	const knownSubagents = [
		...threadSubagents,
		...subagents.filter(
			(v) => !threadSubagents.some((s) => s.sessionId === v.sessionId),
		),
	];
	const chipPr = headerPr(prs);
	// A thread with a PR fetches its view's code before the click (#1101 category 15 item 1).
	useEffect(() => {
		if (chipPr) onFirstContent(() => void PrView.preload().catch(() => {}));
	}, [chipPr]);
	// A thread with a worktree fetches its Changes pane's file list and code in the later lane,
	// so the pane opens from the cache: on the slow link a 1,000-file list is a second (#1130).
	const gitWorkspace = !!workspace && workspace.layout !== "folder";
	useEffect(() => {
		if (!gitWorkspace || !queryClient) return;
		onFirstContent(() => {
			later(() =>
				queryClient.prefetchQuery(scopedChangesOptions(id, "all", undefined)),
			).done.catch(() => {});
			void DiffParts.preload().catch(() => {});
		});
	}, [gitWorkspace, queryClient, id]);
	const openPrPanel = (prId: string) =>
		openPanel({ panel: "thread", section: `pull-requests:${prId}` });
	// A review thread's path:line lands on that file and line in the diff (cp1 L6a item 1).
	const openPrFile = (
		pr: PullRequestView,
		path: string,
		line: number | null,
	) => {
		const repos = workspace?.repos ?? [];
		const repo =
			repos.find((r) => r.name === pr.repo.split("/").pop()) ??
			(repos.length === 1 ? repos[0] : undefined);
		// The review's line in the diff: the Changes pane opens the whole file when the diff lacks it.
		openPanel(
			{
				panel: "changes",
				...(repo ? { path: `${repo.name}:${path}` } : {}),
				...(repo && line ? { line } : {}),
			},
			{ from: "link" },
		);
	};
	const serverInfo = inv
		? (statuses.data?.statuses[inv.id] ?? (feedRow ? statusOf(feedRow) : null))
		: null;
	// The run's own status stands in once a short wait is up: on a slow link the list's
	// statuses can queue behind a big thread's loads for many seconds (#1101 cat 2).
	const [statusWaitOver, setStatusWaitOver] = useState(false);
	useEffect(() => {
		if (!inv?.id) return;
		const t = setTimeout(() => setStatusWaitOver(true), STATUS_WAIT_MS);
		return () => clearTimeout(t);
	}, [inv?.id]);
	const statusUnknown =
		!!inv &&
		!serverInfo &&
		!openAsks.length &&
		!statusWaitOver &&
		(statuses.isPending || statuses.isPlaceholderData);
	const statusInfo =
		inv && !statusUnknown
			? statusWithAsks(
					inv.id,
					serverInfo ?? runStatusInfo(inv.status, inv.endReason),
					answeredHere,
					openAsks,
				)
			: null;
	const lineState = { waiting: run.queued.length, paused: !!run.linePaused };
	// Settled is the list's section, never the server's status: a settled thread at rest reads Settled.
	const statusKind: StatusKind | null = statusInfo
		? shownStatus({ settledAt, line: lineState }, statusInfo.status)
		: null;
	const hasPane = (id: string) => panes.tools.some((t) => t.id === id);
	const phoneControls = {
		prLabel: chipPr ? `PR #${chipPr.number}` : "Pull request",
		openPr: () =>
			chipPr &&
			openPanel({ panel: "thread", section: `pull-requests:${chipPr.id}` }),
		openPane: (t: "changes" | "files" | "browser" | "kind") => panes.open(t),
		kindLabel: subject ?? "Subject",
		kindIcon: panelTabOf("kind").icon,
		find: openFind,
	};
	const phoneFacts: PageFacts = {
		ready,
		hasPr: !!chipPr,
		paneChanges: hasPane("changes"),
		paneFiles: hasPane("files"),
		paneBrowser: hasPane("browser"),
		paneKind: !!subject,
	};
	// The feed answers long before the context on a slow link; its row carries the same state.
	const git = (context.data ? context.data.git : feedRow?.git) ?? null;
	const gitCtx: GitStateCtx | null =
		git && inv
			? {
					git,
					perform: async (action) => {
						const current = context.isSuccess
							? context
							: await context.refetch({ cancelRefetch: false });
						if (current.isError) {
							toast({
								title: "Could not read the branch",
								description: getErrorMessage(current.error),
							});
							return;
						}
						const repos = current.data?.workspace?.repos ?? [];
						const repo = git.repository
							? repos.find((r) => r.name === git.repository)
							: git.state === "conflict"
								? repos[0]
								: repos.find((r) => r.branch === git.branch);
						if (repo && action === "conflicts") {
							void execute(
								{
									action,
									expectedHead: repo.tip,
									...(repo.branch ? { head: repo.branch } : {}),
								},
								repo.name,
							);
							return;
						}
						if (
							!repo?.branch ||
							git.state === "conflict" ||
							repo.branch !== git.branch
						) {
							toast({ title: "Refresh the branch first." });
							return;
						}
						void execute(
							{
								action,
								head: repo.branch,
								expectedHead: repo.tip,
								...(action === "restore" && git.state === "gone"
									? { upstream: git.upstream }
									: {}),
							},
							repo.name,
						);
					},
					openFiles: () => openPanel({ panel: "changes" }),
					reread: rereadGit,
					settle: () => setSettling(true),
					facts: {
						is: {
							[git.state]: true,
							settleable: !settledAt,
						},
					},
				}
			: null;
	const header = (
		<header
			data-title-row
			className="flex min-h-(--header-h) shrink-0 items-center gap-2 bg-surface-1 py-1.5 pr-3 pl-2 max-sm:gap-1 max-sm:pr-1 max-sm:pl-1 short:py-0"
		>
			<Button variant="ghost" size="icon-lg" aria-label={back.label} asChild>
				<Link to={back.to} search={back.search}>
					<ChevronLeft />
				</Link>
			</Button>
			{inv && <ParentLink threadId={inv.id} />}
			{/* One line beside a wide panel, the whole title in its tooltip (#1101 category 16). */}
			<h1
				ref={heading}
				tabIndex={-1}
				className="min-w-0 flex-1 truncate text-title"
				title={title}
				data-testid="thread-title"
				{...fact("title")}
			>
				{title}
			</h1>
			{workspace?.layout === "folder" && (
				// A plain folder's thread works in the folder itself (#1020).
				<Hint label="No undo" when={phone}>
					<span
						className="inline-flex shrink-0 items-center gap-1 text-meta text-warn"
						data-testid="thread-no-undo"
					>
						<TriangleAlert className="size-3.5" aria-hidden />
						{phone ? <span className="sr-only">No undo</span> : "No undo"}
					</span>
				</Hint>
			)}
			{phone && statusKind && (
				// The phone keeps the kit's short word beside the icon; colour never stands alone. At 200% zoom
				// the title takes its room: the thread below shows the same state.
				<span
					className="flex min-h-11 shrink-0 items-center px-1 text-meta max-[280px]:sr-only"
					data-testid="thread-state"
				>
					<Status
						kind={statusKind}
						word={statusShort(statusKind) ?? statusWord(statusKind)}
					/>
				</span>
			)}
			{gitCtx && <GitStateChip ctx={gitCtx} phone={phone} />}
			{/* The PR rides the phone header too: its icon and number, the checks in its panel (#1101). */}
			{boxShown ? null : chipPr ? (
				<ThreadPrChip
					pr={chipPr}
					more={prs.length - 1}
					onOpen={(prId) =>
						openPanel({ panel: "thread", section: `pull-requests:${prId}` })
					}
					onRefresh={() => void context.refetch()}
					own={context.data?.ownPrIds?.includes(chipPr.id)}
				/>
			) : (
				// Until the context loads, the feed row's PR stands in; it opens the PR list (#1101 bar 15.7).
				!context.data &&
				feedRow?.pr?.checks && (
					<ThreadPrChip
						pr={{
							id: "",
							number: feedRow.pr.number,
							tone: feedRow.pr.tone,
							checks: feedRow.pr.checks,
						}}
						more={(feedRow.pr.count ?? 1) - 1}
						onOpen={() =>
							openPanel({ panel: "thread", section: "pull-requests" })
						}
					/>
				)
			)}
			{statusUnknown && (
				<span
					role="status"
					aria-label="Reading status"
					className="flex h-5 w-16 shrink-0 items-center max-sm:w-8"
					data-testid="thread-state"
					data-state="loading"
				>
					<Skeleton className="h-3 w-full" />
				</span>
			)}
			{!phone && statusInfo && (
				// The same closed-set status the list shows (#1101 category 2), the run's own until it loads.
				<span
					className="inline-flex items-center gap-2 text-body text-text-2"
					data-testid="thread-state"
					{...fact("status")}
				>
					<StatusLabel
						info={statusInfo}
						kind={statusKind ?? statusInfo.status}
						now={Date.now()}
					/>
					{run.stopRequested && (
						<span className="text-meta text-text-3">Stopping</span>
					)}
				</span>
			)}
			{inv && (
				<BrowserMark
					threadId={inv.id}
					shown={shownTabs.some((t) => t.type === "browser")}
					phone={phone}
					onShow={showBrowser}
				/>
			)}
			{!phone && inv && (
				<FollowButton threadId={inv.id} running={run.isActive} />
			)}
			{!boxShown && inv && (
				<DetailsButton
					box={boxProps}
					phone={phone}
					open={box.open}
					onOpenChange={box.setOpen}
				>
					<DetailsBox {...boxProps} />
				</DetailsButton>
			)}
			{/* One ⋯ at every width; a phone also folds the header's own controls into it. */}
			{inv && (
				<HeaderMenu
					phone={phone}
					threadId={inv.id}
					running={run.isActive}
					controls={phoneControls}
					is={phoneFacts}
					menu={(page) => (
						<ThreadMenu
							scheduleFrom={{
								subject: inv.repositoryId
									? { kind: "project", repositoryId: inv.repositoryId }
									: { kind: "none" },
								...(chipPr?.url ? { prUrl: chipPr.url } : {}),
							}}
							thread={{
								...inv,
								line: lineState,
								settledAt,
								pinnedAt: feedRow?.pinnedAt ?? null,
								archivedAt: feedRow?.archivedAt ?? null,
							}}
							page={page}
							triggerClassName="flex size-8 shrink-0 items-center justify-center rounded-control text-text-2 hover:bg-surface-3 hover:text-text-1 max-sm:size-11"
							{...(!settledAt ? { onSettle: () => setSettling(true) } : {})}
							onUnsettled={settle.onUnsettled}
						/>
					)}
				/>
			)}
			{settling && inv && (
				<SettleDialog
					thread={{ id: inv.id, title: inv.title ?? null }}
					onClose={() => setSettling(false)}
					onSettled={settle.onSettled}
				/>
			)}
			<LayoutToggles />
		</header>
	);

	if (run.isLoading)
		return (
			<div className="flex h-full min-h-0 flex-col" data-testid="thread-page">
				{header}
				<div className="mx-auto w-full max-w-(--lane-w) px-4 pt-5">
					<Loading rows={5} />
				</div>
			</div>
		);
	// A re-read that can't reach the server leaves the conversation as it was; the connection line says why.
	if (shut || !inv) {
		const home = (
			<Button variant="text" size="sm" asChild>
				<Link to="/">Back home</Link>
			</Button>
		);
		return gone || !run.error ? (
			<NotFound text="No thread here." back={home} />
		) : (
			<Problem
				text={getErrorMessage(run.error)}
				onRetry={() => void run.refetch()}
				back={home}
			/>
		);
	}

	const state: ComposerState = run.isActive
		? "live"
		: inv.cut
			? "interrupted"
			: "ready";
	// Open asks come from the ask record: one outlives the run that opened it (#1024).
	const asks = openAsksOf(run.asks, openAsks);
	// Typed words decline an ask only while this device can answer it; otherwise they are a message.
	// From the open asks, not the window's records, which stop where a scrolled-up reader left them.
	// With the queue on they are a message: the ask's own buttons answer it.
	const declinable = openAsks.find(
		(a) =>
			!queueOn &&
			a.kind === "permission" &&
			(run.isActive || a.source.kind === "tool") &&
			!askRefusal(a, onHost, startedByPrismaLens(inv)),
	);
	const declineWith = (askId: string, env: SendEnvelope, now = false) =>
		declineAsk
			.mutateAsync({
				id: inv.id,
				askId,
				answer: {
					kind: "permission",
					decision: "deny",
					reason: env.text.trim(),
				},
			})
			.then(
				() => "sent" as const,
				(e) => {
					if (!isConflict(e)) throw e;
					setSettledAsks((s) => new Set(s).add(askId));
					return onSend(env, now);
				},
			);
	// Fork from a response: New thread opens with that response quoted, sent as a child (sheet §2).
	const forkable = !inv.scheduleId;
	const forkFrom = (key: string) => {
		const item = items.find((i) => i.key === key);
		if (item?.kind !== "prose") return;
		const chip = quoteOf(item.text, { threadId: inv.id, kind: "transcript" });
		openNewThread({
			quotes: chip ? [chip] : [],
			references: [],
			forkOf: { id: inv.id },
		});
	};
	const agentLabel = harness?.label ?? "The agent";
	// The composer's ask dock answers the asks that carry the agent's options; this one the rest.
	const inComposer = new Set(openAsks.filter(docksHere).map((a) => a.askId));
	const runAsks = asks.filter((a) => !inComposer.has(a.askId));
	// A failed turn says so once, in its dock: the transcript drops its own end line.
	// A cut turn has the interrupted dock and Resume instead (#1334 L3).
	const failedTurn =
		!run.isActive &&
		inv.status === "failed" &&
		!!inv.error &&
		!inv.endReason &&
		!inv.cut;
	const blocked =
		!startsFresh && run.ended && !run.resumable && state !== "interrupted"
			? (run.resumeBlockedReason ?? "Can't continue")
			: null;
	const unsent =
		inv.kind === "chat" ? undeliveredFirstMessage(run.events) : undefined;
	const retrySends = unsent ? "unread" : (run.retrySends ?? "again");
	const canRetry =
		failedTurn && !blocked && !inv.error?.startsWith(FIRST_MESSAGE_LOST);
	// One next step on a failure: its own button lets the messages it held go on too. A Stop's hold keeps Continue.
	const retryGoesOn =
		canRetry && run.linePaused?.cause === "failed_run" && !scheduled.stopped;
	const resends =
		canRetry && retrySends === "unread"
			? unsent
				? {
						messageId: "first",
						text: unsent.text,
						attachments: unsent.attachments ?? [],
						why: "The agent never got this",
						handedAt: unsent.ts,
					}
				: run.resends
			: undefined;
	const held: HeldLine | null =
		lineHeld && run.linePaused && !retryGoesOn
			? {
					paused: run.linePaused,
					jobs: scheduled.stopped,
					pending: scheduled.resume.isPending,
					error: scheduled.resume.error
						? getErrorMessage(scheduled.resume.error)
						: null,
					onFocusLost: () => setFocusSignal((n) => n + 1),
					...(operates
						? {
								onContinue: () =>
									run.linePaused &&
									scheduled.resume.mutate({ since: run.linePaused.since }),
							}
						: {}),
				}
			: null;
	const atLimit = queueOn && !run.isActive && !!inv.session?.limit;
	// Enter adds wherever something runs, waits or holds; the server has the last word.
	const moment: LineMoment | null = run.isActive
		? queueOn && (run.awaiting || openAsks.length > 0)
			? "asking"
			: "working"
		: lineHeld
			? "held"
			: atLimit
				? "limit"
				: run.queued.length
					? "free"
					: null;
	// A turn that takes messages goes on: what the box holds decides, and the line's rows say it for themselves.
	const joins = moment === "working" && queueOn && run.takesNow;
	const effects = joins
		? {
				joins: sendWords("working", agentLabel, "joins"),
				waits: sendWords("working", agentLabel, "waits"),
				stops: sendWords("working", agentLabel, "stops"),
			}
		: null;
	keepsWork.current = joins;
	const words =
		declinable || slots.typing
			? null
			: moment && (effects?.joins ?? sendWords(moment, agentLabel));
	const nextUp = operates ? firstToGo(run.queued) : undefined;
	faceNow.current = words ? "queue" : "send";
	const boxLine: ComposerLine = {
		face: faceNow.current,
		...words,
		...(words && effects
			? {
					...(run.takesPictures ? {} : { withPictures: effects.stops }),
					asCommand: effects.waits,
				}
			: {}),
		...(nextUp?.messageId
			? {
					onEmptyNow: () => {
						if (sendWaiting.isPending || !nextUp.messageId) return;
						sendWaiting.mutate(
							{
								id: inv.id,
								messageId: nextUp.messageId,
								...(nextUp.now && nextUp.now !== "stops"
									? { keepWork: true }
									: {}),
							},
							{
								onError: (e) =>
									failed({
										key: `sendNow:${nextUp.messageId}`,
										what: "Not sent",
										why: getErrorMessage(e),
									}),
							},
						);
					},
				}
			: {}),
	};
	const askDock = (
		<RunDock
			asks={runAsks}
			runId={inv.id}
			agent={agentLabel}
			cwd={workspace?.cwd}
			accessLevel={knownAccessLevel(inv.accessLevel)}
		/>
	);
	const edit = editing.open && (
		<Composer
			key={editing.open.messageId}
			state="ready"
			// The words go to the waiting message, whatever the thread is doing.
			line={{ face: "save", nowLabel: "Save and send now" }}
			editing={{
				doc: editing.open.doc,
				uploads: editing.open.uploads,
				onChange: editing.changed,
				onCancel: () => editing.cancel(),
			}}
			onSend={(env, now) =>
				editing.save(env, now).then(() => "cancelled" as const)
			}
			sendRef={saveEdit}
			placeholder="Edit the waiting message"
			choice={{
				harness: boxHarness,
				model: "",
				effort: null,
				accessLevel: "supervised",
			}}
			onChoice={() => {}}
			agentless
			noFiles={!editing.open.editId}
			autoFocus
		/>
	);
	const tail =
		line.rows.length || given.length || run.unsure.length || resends ? (
			<WaitingList
				queued={line.rows}
				crossing={line.crossing}
				given={given}
				unsure={run.unsure}
				resends={resends}
				held={held}
				viewOnly={!operates}
				runId={inv.id}
				editing={editing}
				editor={edit}
				onRemoved={(id) => setRemovedHere((r) => [...r, id])}
				onSave={() => void saveEdit.current?.()}
				nowLabel={words?.nowLabel}
				{...(effects
					? {
							nowLabels: {
								joins: effects.joins.nowLabel,
								waits: effects.waits.nowLabel,
								stops: effects.stops.nowLabel,
							},
						}
					: {})}
			/>
		) : null;
	// What the tail shows, the conversation above it doesn't.
	const crossed = new Set(
		[...line.rows.map((m) => m.key), ...given.map((m) => m.messageId)].flatMap(
			(k) => [`queued-${k}`, `pending-${k}`],
		),
	);
	for (const p of run.pending)
		if (p.messageId && crossed.has(`queued-${p.messageId}`))
			crossed.add(`pending-${p.id}`);
	const above = items.filter((it) => !crossed.has(it.key));
	// The turn's failed end line, even with events (a PR's status) after it; a chat's
	// error end reads "stale", as a message's own end does (investigation-events).
	// The disk dock names its cause, so the transcript keeps only when it stopped (#1101 cat 23).
	const diskEnd =
		!run.isActive &&
		(HOST_STOPS as readonly string[]).includes(inv.endReason ?? "");
	const failedEndAt =
		failedTurn || diskEnd
			? above.findLastIndex(
					(i) =>
						i.kind === "end" && (i.tone === "failed" || i.tone === "stale"),
				)
			: -1;
	const endItem = failedEndAt >= 0 ? above[failedEndAt] : undefined;
	const stoppedAt = (endItem?.kind === "end" && endItem.at) || inv.completedAt;
	// While the limit dock shows, it says the stop; the transcript's same line waits until it goes.
	const limitDocked = !run.isActive && !!inv?.session?.limit;
	const base: typeof items =
		failedEndAt < 0
			? above.filter((i) => !(limitDocked && i.key === "provider-stop"))
			: diskEnd && endItem?.kind === "end"
				? above.map((it, i) =>
						i === failedEndAt
							? {
									kind: "divider",
									key: "disk-stop",
									text: stoppedAt
										? `Stopped at ${formatClock(stoppedAt)}, before the agent started`
										: "Stopped before the agent started",
								}
							: it,
					)
				: above.filter((_, i) => i !== failedEndAt);
	// The live line is always last; only it takes the status's quiet time.
	const quiet = statuses.data?.statuses[inv.id];
	const lastItem = base.at(-1);
	// A start the status already calls quiet reads Quiet, as the header does.
	const quietStart =
		lastItem?.kind === "line" &&
		lastItem.key === "starting" &&
		!openingNow &&
		quiet?.status === "working" &&
		quiet.quietSince
			? quiet.quietSince
			: null;
	const kept: typeof items = quietStart
		? [
				...base.slice(0, -1),
				{
					kind: "thinking",
					key: "thinking",
					since: quietStart,
					quiet: quietStart,
				},
			]
		: lastItem?.kind === "thinking" && quiet
			? [
					...base.slice(0, -1),
					{
						...lastItem,
						quiet:
							quiet.status === "working" ? (quiet.quietSince ?? null) : null,
					},
				]
			: base;
	const left = notOpenedLine(roots.data?.roots ?? []);
	const first = kept.findIndex((i) => i.kind === "operator");
	const named: typeof items = [
		...kept.slice(0, first + 1),
		...(left
			? [{ kind: "divider" as const, key: "not-opened", text: left }]
			: []),
		...kept
			.slice(first + 1)
			.map((i) =>
				openingNow && i.kind === "line" && i.key === "starting"
					? { ...i, text: openingNow }
					: i,
			),
	];
	// Another thread's words open one an agent started or one holding copied work: never "You" (#1101 cat 10).
	const starter = startLinks.data?.startedBy;
	const openedOn = run.events.find((e) => e.kind === "operator_message");
	const source =
		openedOn?.kind === "operator_message" && openedOn.origin?.kind === "thread"
			? openedOn.origin
			: undefined;
	const [briefBy, briefFrom] =
		starter?.via === "agent"
			? [starter.title ?? "Its starter", starter.id]
			: source
				? [source.name ?? "Its source thread", source.id]
				: [];
	// Once this settle ended something, the line on the box says so; the transcript keeps the earlier ones.
	const lastEnded = named.at(-1);
	const endedAt = run.events.findLast((e) => e.kind === "jobs_ended")?.ts;
	const shownItems: typeof items =
		settle.settled?.ends?.doneAt &&
		endedAt &&
		Date.parse(endedAt) >= Date.parse(settle.settled.at) &&
		lastEnded?.key.startsWith("jobs-ended-")
			? named.slice(0, -1)
			: named;
	// The strip keeps the status and Retry; a cause the agent's last words already say stays in the transcript (#1101 one fact, one place).
	const fullCause = failedCause(agentLabel, inv.error, harness?.loginHint);
	const lastSaid = base.findLast(
		(i) => i.kind === "prose" || i.kind === "line",
	);
	const plain = (t: string) =>
		t
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, " ")
			.trim();
	const cause =
		fullCause &&
		lastSaid &&
		(lastSaid.kind === "prose" || lastSaid.kind === "line") &&
		plain(lastSaid.text).includes(plain(fullCause))
			? null
			: fullCause;
	const lastError = failedTurn
		? run.events.findLast((event) => event.kind === "error")
		: undefined;
	const refusal =
		lastError?.kind === "error" && lastError.message === inv.error
			? lastError.acpRefusal
			: undefined;
	const failure = {
		agent:
			harness && inv.agentInstance
				? {
						...harness,
						checked:
							instances.find((instance) => instance.id === inv.agentInstance)
								?.checked ?? null,
					}
				: harness,
		error: inv.error,
		failedAt: inv.completedAt,
		adapterPath: refusal?.adapterPath,
		runVersion: refusal?.version,
		cause,
	};
	const retryWords = RETRY_WORDS[retrySends];
	const goesOn =
		lineHeld && !retryGoesOn ? 0 : run.queued.filter((m) => !m.editId).length;
	// A scheduled run with no workspace to go back to runs its schedule again.
	const failedDock =
		failedTurn &&
		(blocked && inv.scheduleId ? (
			<ScheduledFailedDock {...failure} scheduleId={inv.scheduleId} />
		) : (
			<FailedDock
				{...failure}
				onRetry={
					// Held by a Stop, Continue sends what waits; a second button would do the same.
					canRetry && !(held && retrySends === "waiting") ? retry : undefined
				}
				retryLabel={retryWords.label(goesOn)}
				retryHint={retryWords.hint(goesOn)}
				pending={retrying}
				signIn={signInOf(
					inv.error,
					threadLogin(harness, instances, inv.agentInstance),
				)}
			/>
		));
	// The git state's own strip; a run stop or an ask outranks it on the composer's edge (#1101 bar 15).
	const gitDock =
		gitCtx && !runAsks.length && !slots.dock && !failedDock ? (
			<GitStateStrip ctx={gitCtx} />
		) : null;
	const dock = (
		<>
			{slots.dock}
			{failedDock}
			{gitDock}
			{askDock}
		</>
	);
	const main = (
		<>
			{slots.banner}
			{findOpen && (
				<FindHost
					threadId={id}
					focus={findFocus}
					seed={findParam ?? null}
					viewportStart={() => jumps.range.first}
					onGo={jumps.goTo}
					onView={setFind}
					nav={findNav}
					onClose={() => {
						closeFind();
						setFocusSignal((n) => n + 1);
						// A disabled composer cannot take focus: fall back to the transcript.
						requestAnimationFrame(() => {
							if (
								document.activeElement &&
								document.activeElement !== document.body
							)
								return;
							transcriptBox.current
								?.querySelector<HTMLElement>(
									'[data-testid="transcript-scroller"]',
								)
								?.focus();
						});
					}}
				/>
			)}
			<div
				className={cn("@container relative min-h-0 flex-1", OVER_ROOM)}
				ref={transcriptBox}
			>
				<FaultBoundary place="transcript">
					{win?.index && settled && (
						<TranscriptRail
							entries={win.index.entries}
							range={jumps.range}
							hits={find.open ? find.hits.map((h) => h[0]) : []}
							activeHit={find.open ? (find.current?.key ?? null) : null}
							onJump={(key) => void jumps.goTo(key)}
							working={run.isActive}
						/>
					)}
					{run.eventsLoading || transcriptWaits ? (
						<div className="mx-auto w-full max-w-(--lane-w) pt-5 pr-4 pl-(--lane-pl)">
							<Loading rows={5} />
						</div>
					) : win && run.eventsError ? (
						// The open itself failed: say so with Retry, never an empty "Nothing yet".
						<Problem
							text="Couldn't open this thread"
							onRetry={() => void win.reopen()}
						/>
					) : shownItems.length || tail ? (
						<RewindRowsProvider
							value={{ threadId: inv.id, ...rewindRows, open: rewind.open }}
						>
							<Transcript
								items={shownItems}
								cwd={workspace?.cwd}
								agent={agentLabel}
								runName={title}
								chat={inv.kind === "chat"}
								briefBy={briefBy}
								briefFrom={briefFrom}
								steps={steps}
								runId={inv.id}
								foldTurns={{ live: run.isActive }}
								onOpenSubagent={openSubagent}
								links={links}
								window={transcriptWindow}
								tail={tail}
								waited={waited}
								{...(line.rows.length
									? { waits: waitsWords(line.rows.length, !!held) }
									: {})}
								onFork={forkable ? forkFrom : undefined}
								status={statusInfo?.status}
								edit={{
									block: run.isActive
										? "running"
										: run.queued.length
											? "queued"
											: null,
									send: (seq, text) => rewind.open({ mode: "edit", seq, text }),
									sentAgain: run.sentAgain,
									...(operates ? { again: resendMessage } : {}),
								}}
							/>
						</RewindRowsProvider>
					) : failedTurn ? null : (
						<p className="px-5 pt-6 text-body text-text-3">
							{run.isActive ? "Starting the agent" : "Nothing yet"}
						</p>
					)}
				</FaultBoundary>
				<FaultBoundary place="panel">
					<OverLine
						threadId={id}
						live={run.isActive}
						agent={inv?.harness}
						plan={context.data?.plan}
						pulls={card.pulls}
						toolConnections={win?.state?.toolConnections}
						onOpenPr={boxProps.onOpenPr}
					/>
				</FaultBoundary>
			</div>
			<div className="shrink-0 pt-2 pr-4 pb-3 pl-(--lane-pl) max-md:pb-[calc(0.75rem+var(--kb-inset,0px))]">
				<div className="relative mx-auto w-full max-w-(--lane-w)">
					<AsideHost threadId={inv.id} />
					{/* Always here, so a screen reader hears the change, once. */}
					<p className="sr-only" aria-live="polite">
						{settle.settled &&
							`Settled ${settledWhy(settle.settled, Date.now())}`}
					</p>
					{rewind.target && (
						<RewindDialog
							threadId={inv.id}
							target={rewind.target}
							onClose={rewind.close}
							onKept={(kept) => {
								addToBox({ kind: "text", text: kept.text });
								setKeptWhy(kept.why);
								setFocusSignal((n) => n + 1);
							}}
						/>
					)}
					<Composer
						state={state}
						line={boxLine}
						onSend={(env, now) => {
							// `/btw` asks aside: never into this transcript or its agent's context (sheet §2).
							const btw = btwQuestion(env.text);
							if (btw === "")
								return Promise.reject(
									new Error("Type your question after /btw."),
								);
							if (btw) {
								if (!askAside(inv.id, btw, env.quotes))
									return Promise.reject(
										new Error("Side questions aren't ready yet. Try again."),
									);
								return Promise.resolve({
									result: "sent" as const,
									keepsFiles: true,
								});
							}
							// Typing while an ask waits declines it with your words as the reason (#1101 cat 8 item 4).
							if (
								declinable &&
								env.text.trim() &&
								!env.attachments.length &&
								!env.quotes.length
							)
								return declineWith(declinable.askId, env, now);
							return onSend(env, now);
						}}
						onDeclineAsk={declineWith}
						scope={`thread:${inv.id}`}
						recallable={recallable}
						onStop={() => run.stop()}
						stopping={run.stopRequested}
						onResume={() => {
							setResumeError(null);
							if (!inv.cut) return;
							resume.mutate(
								{ id: inv.id, turnId: inv.cut.turnId },
								{ onError: (e) => setResumeError(getErrorMessage(e)) },
							);
						}}
						resuming={resume.isPending}
						placeholder={
							declinable
								? DECLINE_HINT
								: (slots.typing?.hint ??
									(run.isActive
										? "Message the agent"
										: // A send that forks says so on its button; the box always reads Reply.
											"Reply"))
						}
						sendLabel={startsFresh ? "Send to a new thread" : undefined}
						choice={{
							harness:
								harnesses.find((h) => h.id === nextChoice.harness) ??
								boxHarness,
							...(inv.harness && !sentSwitch
								? { recorded: { agent: inv.harness, model: inv.model } }
								: {}),
							model: nextChoice.model ?? lastModel ?? "",
							effort:
								nextChoice.effort !== undefined
									? nextChoice.effort
									: standingEffort,
							fast: nextChoice.fast ?? standing?.fast ?? null,
							// What the next send runs at: on an alert's thread, the person's own level (#818).
							accessLevel:
								nextChoice.accessLevel ??
								runFollowUpLevel(
									inv,
									defaultAccessOf(boxHarness, axes).level.level,
									run.isActive,
								),
						}}
						onChoice={(next) => {
							// Another agent takes the thread over at the next send; its own model, its own effort.
							// Effort resets only when the agent does; a pick on the same agent keeps it.
							if (
								next.harnessId &&
								next.harnessId !== (nextChoice.harness ?? boxHarness?.id)
							) {
								const other = next.harnessId !== boxHarness?.id;
								setNextChoice((c) => ({
									...(other ? { harness: next.harnessId } : {}),
									...(next.model !== undefined ? { model: next.model } : {}),
									...(c.accessLevel ? { accessLevel: c.accessLevel } : {}),
								}));
								return;
							}
							setNextChoice((c) => ({
								...c,
								...(next.model !== undefined ? { model: next.model } : {}),
								...(next.effort !== undefined ? { effort: next.effort } : {}),
								...(typeof next.fast === "boolean" ? { fast: next.fast } : {}),
								...(next.accessLevel ? { accessLevel: next.accessLevel } : {}),
							}));
						}}
						locked={run.isActive}
						nextSession={nextLine?.line ?? null}
						nextSessionDetail={nextLine?.detail ?? null}
						sharedEvents={run.events}
						dock={dock}
						strip={
							settle.settled ? (
								<>
									<SettledLine
										threadId={inv.id}
										settled={settle.settled}
										undo={settle.undo}
										onReopened={settle.onReopened}
										onFocusLost={focusAfterSettled}
									/>
									{slots.strip}
								</>
							) : (
								slots.strip
							)
						}
						blockedReason={blocked ?? switchBlocked}
						// A handoff that can't go is undone by picking another agent.
						blockedByAgent={!blocked}
						blockedQuiet={!!failedDock}
						onText={onDraft}
						outside={outside}
						onOutside={onOutside}
						notice={keptWhy ?? undefined}
						// A thread that has not started waits for its first message; one a send just opened, for the next.
						autoFocus={
							run.resumable && (fromSend || (!inv.startedAt && !inv.workspace))
						}
						focusSignal={focusSignal}
						footer={slots.composerFooter}
						usageRing
						context={
							meterShown && inv.usage
								? {
										used: inv.usage.used,
										size: inv.usage.size,
										autoAt,
										canCompact: !!inv.session?.compactCommand,
										canFresh: !run.isActive,
									}
								: null
						}
					/>
					{resumeError && (
						<p className="px-3 pt-1 text-meta text-danger" role="alert">
							{resumeError}
						</p>
					)}
				</div>
			</div>
		</>
	);

	return (
		<ThreadWindowEvents.Provider value={windowEvents}>
			<SendTurn.Provider value={sendTurn}>
				{card.gitForm}
				{operation?.id === id && (
					<GitOutcome
						result={operation.result}
						close={() =>
							setOperation((current) =>
								current === operation ? undefined : current,
							)
						}
						retry={() => void execute(operation.command, operation.repository)}
						abort={
							"head" in operation.command && operation.command.head
								? {
										id,
										repository: operation.repository,
										head: operation.command.head,
										expectedHead: operation.command.expectedHead,
									}
								: undefined
						}
					/>
				)}
				<BlockThread.Provider value={id}>
					<div
						className="flex h-full min-h-0 flex-col"
						data-testid="thread-page"
					>
						{header}
						<div ref={areaRef} className="flex min-h-0 flex-1 flex-col">
							{/* Always the dock, so opening a pane never remounts the transcript and composer (#1130). */}
							<DetailsDock
								docked={boxShown}
								card={
									<DetailsBox
										{...boxProps}
										className="outlined max-h-full rounded-dialog"
									/>
								}
								className="pr-3"
							>
								{/* Under 54rem the centred lane leaves the turn marks no room, so it keeps them a gutter. */}
								<div className="@container/pane h-full min-h-0">
									<div className="flex h-full min-h-0 flex-col sm:@min-[30rem]/pane:@max-[54rem]/pane:[--lane-pl:2.5rem]">
										{main}
									</div>
								</div>
							</DetailsDock>
						</div>
						<RightPanel
							open={
								panelOpen && !(phone && (card.gitForm || operation?.id === id))
							}
							label="Thread panel"
							onClose={closePanel}
						>
							<FaultBoundary place="panel">
								<ThreadPanel
									panel={panel}
									facts={{
										prs: threadPrs,
										subagents: knownSubagents,
										subject,
										pageTitle: (key) => pageAt(run.events, key)?.title,
									}}
									tools={panes.tools}
									totals={totals}
									onOpenTool={panes.open}
									body={bodyOf}
									phone={phone}
									linkOf={tabLink}
									onLeave={backToBox}
								/>
							</FaultBoundary>
						</RightPanel>
					</div>
				</BlockThread.Provider>
			</SendTurn.Provider>
		</ThreadWindowEvents.Provider>
	);
}

type PageFacts = { readonly [S in PageState]?: boolean };

/** A phone header's ⋯: the page's own controls and follow, then the thread's entries. */
function HeaderMenu({
	phone,
	threadId,
	running,
	controls,
	is,
	menu,
}: {
	phone: boolean;
	threadId: string;
	running: boolean;
	controls: Omit<ThreadPageControls, "notify" | "mute">;
	is: PageFacts;
	menu: (page: { controls: ThreadPageControls; is: PageFacts }) => ReactNode;
}) {
	const follow = useThreadFollow(threadId);
	return (
		<>
			{menu({
				controls: {
					...controls,
					notify: () => follow.choose("watch"),
					mute: () => follow.choose("mute"),
				},
				is: {
					...is,
					phone,
					running,
					watching: follow.follow === "watch",
					muted: follow.follow === "mute",
				},
			})}
		</>
	);
}
