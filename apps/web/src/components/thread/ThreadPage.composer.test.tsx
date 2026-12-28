// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	GitState,
	PendingAsk,
	ThreadAsks,
	ThreadStatusInfo,
} from "@prismalens/wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { runAppCommand } from "@/lib/app-commands";
import { compose } from "@/lib/compose";
import type { SendInterceptor } from "@/lib/composer-send";
import { formatClock } from "@/lib/format-time";
import { setTranscriptView } from "@/lib/transcript-view";
import { feedbackScreen } from "@/test/feedback-screen";
import { waitForUi } from "@/test/wait-for-ui";
import { primeAside } from "./aside-bus";
import { AskDock } from "./composer/AskDock";
import { loadEditorKit } from "./composer/editor/load-kit";
import {
	getEditor,
	settleEditor,
	typeIn,
} from "./composer/editor/test-helpers";
import {
	type QuoteChip,
	quoteOf,
	sendQuote,
	sendReference,
} from "./composer/quote";
import type { ThreadPanelProps } from "./panel/ThreadPanel";
import { useDetailsCard } from "./panel/use-details-card";
import { ThreadPage } from "./ThreadPage";

vi.mock("./panel/use-details-card", { spy: true });

/** The page's transcript edit and its rewind dialog's handback, as the page wired them. */
import type { MessageEditing } from "./use-message-edit";

const rewindState = vi.hoisted(() => ({
	edit: null as null | { send: (seq: number, text: string) => void },
	onKept: null as null | ((kept: { text: string; why: string }) => void),
}));

/** The real composer runs; only what asks the API is stubbed. */
const h = vi.hoisted(() => ({
	editQueued: vi.fn(),
	waits: undefined as string | undefined,
	previewOn: false,
	editing: null as MessageEditing | null,
	realTranscript: false,
	git: null as GitState | null,
	branch: null as string | null,
	runGit: vi.fn(),
	loadResult: vi.fn(),
	importResult: vi.fn(),
	toast: vi.fn(),
	accessLevels: {} as Record<string, string>,
	/** More agents than the thread's own and Codex. */
	agents: [] as object[],
	asks: new Map<string, ThreadAsks["asks"]>(),
	status: undefined as ThreadStatusInfo | undefined,
	openSubagent: null as null | ((sessionId: string) => void),
	/** Draws the real side question panel; off, no panel is listening. */
	asidePanel: false,
	/** The side question's request. */
	sideFork: vi.fn(),
	/** The draft's save, held open while a test needs one on its way. */
	saveDraft: vi.fn(async () => ({ rev: 1, generation: 0 })),
	answer: vi.fn(),
	onHost: true,
	operates: true,
	again: vi.fn(),
}));

// The real control over a list of one: the agent and model the composer runs next, and Codex.
vi.mock("@/components/agent/model-rail", () => ({
	useModelRail: ({
		harness,
		model,
		onPick,
	}: Parameters<
		typeof import("@/components/agent/model-rail").useModelRail
	>[0]) => ({
		name: `${harness?.label} ${model}`,
		value: "",
		options: [{ id: "codex", name: "Codex", testId: "model-option" }],
		pick: () =>
			onPick({ id: "codex" } as Parameters<typeof onPick>[0], "gpt-x"),
		reset: () => undefined,
		emptyText: "",
		isLoading: false,
	}),
}));
vi.mock("@/components/agent/use-model-facts", () => ({
	useModelFacts: () => undefined,
}));
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/hooks/use-toast", () => ({
	toast: h.toast,
	useToast: () => ({ toast: h.toast }),
}));
vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-references-orpc")
	>()),
	useReferenceSearch: () => ({
		data: undefined,
		isFetching: false,
		error: null,
	}),
	useReferenceUse: () => ({ mutate: vi.fn() }),
	useResolveLinks: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({ mutateAsync: h.saveDraft }),
}));
// The person's settings are saved to the API; here they stay in the browser's cache.
vi.mock("@/lib/person-settings", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/person-settings")>()),
	writePersonSetting: (key: string, value: string) =>
		localStorage.setItem(key, value),
}));
vi.mock("@/components/thread/Transcript", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/components/thread/Transcript")>();
	return {
		...actual,
		Transcript: (props: Parameters<typeof actual.Transcript>[0]) => {
			h.openSubagent = props.onOpenSubagent ?? null;
			h.waits = props.waits;
			return h.realTranscript ? (
				<actual.Transcript {...props} />
			) : (
				<div data-testid="transcript">{props.tail}</div>
			);
		},
	};
});

const slotState = vi.hoisted(() => ({
	slots: {
		dock: null as ReactNode,
		composerFooter: null as ReactNode,
		banner: null as ReactNode,
		interceptors: [] as SendInterceptor[],
	},
}));

// The header's parent crumb reads the thread tree, outside what these tests cover.
// The box reads the thread's own routes; DetailsBox.test.tsx covers it.
vi.mock("./box/DetailsBox", () => ({ DetailsBox: () => null }));
vi.mock("./box/DetailsButton", () => ({ DetailsButton: () => null }));
vi.mock("./ParentLink", () => ({ ParentLink: () => null }));
vi.mock("./use-shared-set-line", () => ({ useSharedSetLine: () => null }));

vi.mock("./slots", () => ({
	usePageSlots: () => slotState.slots,
}));

const sendMessage = vi.fn().mockResolvedValue(true);
const forkThread = vi.hoisted(() =>
	vi.fn().mockResolvedValue({ threadId: "inv-fork" }),
);
const navigate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
/** The URL's search, and what the page handed its parts. */
const panelState = vi.hoisted(() => ({
	search: {} as Record<string, unknown>,
	/** What the page handed the browser mark, and the sub-agents the thread stored. */
	showBrowser: null as null | (() => void),
	subagents: undefined as undefined | Array<Record<string, unknown>>,
	startedBy: undefined as Record<string, unknown> | undefined,
}));
const invState = vi.hoisted(() => ({
	thread: {
		id: "inv-1",
		title: "Checkout thread",
		status: "running" as const,
		harness: "claude-code",
		model: "base-model",
		effort: null,
		accessLevel: "auto-edits",
		startedAt: "2026-10-11T16:00:00.000Z",
		completedAt: null,
		error: null,
		stopRequested: false,
		lastTurnOutcome: null,
		endReason: null,
		workspace: { layout: "single" as const, cwd: "/app", repos: [] },
	},
	isLoading: false,
	error: null,
	refetch: vi.fn(),
	isActive: true,
	stopRequested: false,
	events: [] as CanonicalEvent[],
	pending: [],
	queued: [],
	lineAt: 0,
	unsure: [],
	handed: [],
	takesNow: false,
	sentAgain: undefined as string[] | undefined,
	steps: [],
	asks: [],
	ended: false,
	resumable: false,
	resumeBlockedReason: null as string | null,
	stop: vi.fn(),
}));

vi.mock("@/components/thread/useThreadRun", async (original) => ({
	...(await original<typeof import("@/components/thread/useThreadRun")>()),
	useThreadRun: () => ({
		...invState,
		sendMessage,
	}),
}));

// ThreadPage reads the agent choice from its light module (#1101 category 12).
vi.mock("@/components/agent/agent-choice", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({
		harnesses: [
			{
				id: "claude-code",
				label: "Agent",
				installed: true,
				models: { source: "harness", asOf: "", entries: [] },
				checked: { outcome: "answers-acp" },
			},
			{
				id: "codex",
				label: "Codex",
				installed: true,
				models: { source: "harness", asOf: "", entries: [] },
				checked: { outcome: "answers-acp" },
			},
			...h.agents,
		],
		effective: undefined,
		model: "base-model",
		models: {},
		efforts: {},
		axes: { accessLevels: h.accessLevels },
		isLoading: false,
	}),
	modelName: (_h: unknown, m: string) => m,
}));

// 3d891b694: the header reads who answered from the answer calls.
vi.mock("@/lib/api/hooks/use-allowances-orpc", () => ({
	useAllowances: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-previews-orpc", () => ({
	usePreview: () => h.previewOn,
}));

vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useAnsweredHere: () => [],
	useAnswerAsk: () => ({
		mutate: (sent: unknown) => {
			h.answer(sent).catch(() => {});
		},
		mutateAsync: h.answer,
		isPending: false,
	}),
	useAnswerSecret: () => ({ mutate: vi.fn(), isPending: false }),
	useCompactThread: () => ({ mutate: vi.fn(), isPending: false }),
	useDismissMessage: () => ({ mutate: vi.fn(), isPending: false }),
	useResumeThread: () => ({
		mutate: vi.fn(),
		isPending: false,
	}),
	useHandoffPreview: (_id: string, harness: string | undefined) => ({
		data: harness
			? { route: "handoff", carried: "2 messages", preflight: null }
			: undefined,
	}),
	useEditQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: h.editQueued,
		isPending: false,
	}),
	useOpenMessageEdit: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useKeepMessageEdit: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useCancelMessageEdit: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useWithdrawQueuedMessage: () => ({
		// The server takes it back at once.
		mutate: (_input: unknown, on?: { onSuccess?: () => void }) =>
			on?.onSuccess?.(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useRestoreQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useSendMessageAgain: () => ({ mutate: h.again, isPending: false }),
	useSendQueuedNow: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
}));

vi.mock("@/hooks/use-operator", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/use-operator")>()),
	useOperator: () => ({ managesPairing: h.onHost, operates: h.operates }),
}));

vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useRepository: () => ({ data: null }),
}));

vi.mock("@/components/shell/ThreadMenu", () => ({ ThreadMenu: () => null }));

// The attention lane's hooks and bell call the API; this file tests sending only.
vi.mock("@/lib/attention/use-attention", () => ({
	useOpeningRead: () => ({ data: undefined, isFetched: false }),
	useReadAdvance: vi.fn(),
	useTabVisible: () => true,
}));
// 2e87e72c3: the header ⋯ reads the follow state at every width.
vi.mock("./BrowserMark", () => ({
	BrowserMark: (props: { onShow: () => void }) => {
		panelState.showBrowser = props.onShow;
		return null;
	},
}));
// Loads after the first content and reads the host itself; its own tests cover it.
vi.mock("./box/DetailsBox", () => ({ DetailsBox: () => null }));
vi.mock("./box/DetailsButton", () => ({ DetailsButton: () => null }));
vi.mock("./over/OverLine", () => ({ OverLine: () => null }));
vi.mock("@/components/attention/FollowButton", () => ({
	FollowButton: () => null,
}));
// The follow hook lives apart from its button, which loads after the first content.
vi.mock("@/components/attention/thread-follow", () => ({
	useThreadFollow: () => ({ follow: null, choose: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-scheduled-orpc", () => ({
	useScheduledItems: () => ({
		items: [],
		stopped: 0,
		resume: { mutate: vi.fn(), isPending: false, error: null },
	}),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: { canEdit: false } }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useVisitThread: vi.fn(),
	useFeedRow: () => (h.git ? { git: h.git } : undefined),
	useThreadAskState: () => ({ asks: h.asks }),
	useThreadStatuses: () => ({
		data: h.status ? { statuses: { "inv-1": h.status } } : undefined,
	}),
	useSettleThread: () => ({ mutate: vi.fn() }),
	useForkThread: () => ({ mutate: h.sideFork, mutateAsync: forkThread }),
	useKeepAside: () => ({ mutate: vi.fn() }),
	useThreadRoots: () => ({ data: undefined, error: null, isFetching: false }),
	useThreadRootActions: () => ({}),
}));
// A file added to the box is uploaded at once; no API answers here.
vi.mock("@/lib/attachments", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/attachments")>()),
	uploadThreadAttachment: vi.fn(async () => ({
		id: "00000000-0000-4000-8000-0000000000f1",
	})),
}));
const asideQueries = new QueryClient();
vi.mock("./aside", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./aside")>();
	return {
		...actual,
		AsideHost: (props: Parameters<typeof actual.AsideHost>[0]) =>
			h.asidePanel ? (
				<QueryClientProvider client={asideQueries}>
					<actual.AsideHost {...props} />
				</QueryClientProvider>
			) : null,
	};
});
vi.mock("./CarryLine", () => ({ CarryLine: () => null }));

vi.mock("@/lib/api/hooks/use-thread-tree-orpc", () => ({
	useThreadLinks: () => ({
		data:
			panelState.subagents || panelState.startedBy
				? {
						subagents: panelState.subagents,
						startedBy: panelState.startedBy,
					}
				: undefined,
	}),
	useLinksFollowSubagents: () => undefined,
}));
vi.mock("@/lib/api/hooks/use-thread-context-orpc", () => ({
	useThreadContext: () => ({
		data: null,
		isLoading: false,
		refetch: async () => ({
			data: {
				workspace: { repos: [{ name: "api", branch: h.branch, tip: "abc" }] },
			},
		}),
	}),
}));
vi.mock("./git/use-git-action", () => ({ useGitAction: () => h.runGit }));
vi.mock("./git/GitOutcome", async (importOriginal) => {
	await h.importResult();
	const actual = await importOriginal<typeof import("./git/GitOutcome")>();
	return {
		get GitOutcome() {
			h.loadResult();
			return actual.GitOutcome;
		},
	};
});

vi.mock("@/lib/api/hooks/use-thread-pull-requests", () => ({
	usePanelPullRequests: () => ({ data: undefined, watch: () => undefined }),
	useWatchPullRequest: () => ({ set: vi.fn(), wants: () => undefined }),
}));

vi.mock("@/hooks/use-page-title", () => ({
	usePageTitle: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	// Only the opening message's starter link is drawn as an anchor, so its target can be read.
	Link: (props: {
		children: ReactNode;
		to?: string;
		params?: { id?: string };
		"data-testid"?: string;
	}) =>
		props["data-testid"] === "transcript-starter" ||
		props["data-testid"] === "stopped-by-thread" ? (
			<a
				data-testid={props["data-testid"]}
				href={props.to?.replace("$id", props.params?.id ?? "")}
			>
				{props.children}
			</a>
		) : (
			props.children
		),
	useSearch: () => panelState.search,
	useLocation: () => null,
	useNavigate: () => navigate,
}));

vi.mock("./RewindDialog", () => ({
	RewindDialog: (props: {
		onKept: (kept: { text: string; why: string }) => void;
	}) => {
		rewindState.onKept = props.onKept;
		return null;
	},
}));

// The parent line reads the thread tree; it sits outside the transcript since #1101.
vi.mock("@/components/thread/transcript/ChildCards", () => ({
	ParentBar: () => null,
}));

vi.mock("@/components/thread/RunDock", () => ({
	RunDock: (props: { asks: unknown[] }) =>
		props.asks.length ? <div data-testid="run-dock" /> : null,
}));

// The real list, with its edit handle kept for the cases that open an edit.
vi.mock("@/components/thread/WaitingList", async (original) => {
	const actual =
		await original<typeof import("@/components/thread/WaitingList")>();
	return {
		...actual,
		WaitingList: (props: Parameters<typeof actual.WaitingList>[0]) => {
			h.editing = props.editing ?? null;
			return <actual.WaitingList {...props} />;
		},
	};
});

// The real hint; what Send says about Enter is also kept where a case can read it.
vi.mock("@/components/shared/Hint", async (original) => {
	const actual = await original<typeof import("@/components/shared/Hint")>();
	return {
		...actual,
		Hint: (props: Parameters<typeof actual.Hint>[0]) => (
			<>
				<actual.Hint {...props} />
				{props.meta?.startsWith("Enter") && (
					<i hidden data-testid="send-hint">
						{props.meta}
					</i>
				)}
			</>
		),
	};
});

vi.mock("@/components/shell/PanelShell", () => ({
	RightPanel: ({ children, open }: { children: ReactNode; open: boolean }) => (
		<div data-testid="panel-shell" data-open={open}>
			{children}
		</div>
	),
	// The page reads the panel's Widen state since the diff-and-panes climb fix.
	useRightPanelWidth: () => ({ can: false, wide: false, setWide: () => {} }),
}));

vi.mock("./panel/ThreadPanel", () => ({
	ThreadPanel: ({ panel, body }: ThreadPanelProps) => {
		const tab = panel.view.tabs.find((t) => t.id === panel.view.active);
		return (
			<div data-testid="thread-panel" data-tab={tab?.type}>
				{tab && body(tab)}
			</div>
		);
	},
}));

vi.mock("./panel/use-thread-panes", () => ({
	useThreadPanes: () => ({ tools: [], open: () => {} }),
}));

vi.mock("./panel/KindTab", () => ({
	KindTab: () => null,
}));

vi.mock("./panel/HostBrowserPane", () => ({
	HostBrowserPane: () => <div data-testid="browser-pane" />,
}));

vi.mock("./panel/ListTabs", () => ({
	PullRequestsTab: () => null,
	SubagentsTab: () => null,
}));
vi.mock("@/components/schedules/schedule-templates", () => ({
	AddScheduleFromThread: () => null,
}));

vi.mock("./diff/DiffSurface", () => ({
	DiffSurface: () => null,
	preloadDiffParts: async () => {},
}));
vi.mock("@/components/shared/use-folder-opener", () => ({
	useFolderOpener: () => undefined,
}));
vi.mock("./SubagentPane", () => ({
	SubagentPane: () => <div data-testid="subagent-pane" />,
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

/** A server window with nothing loaded before or after unless a test says so. */
const windowOf = (over: { hasBefore?: boolean } = {}) => ({
	source: "server",
	landing: null,
	context: { agentBefore: false, endsBefore: 0, operatorsBefore: 0 },
	hasBefore: false,
	hasAfter: false,
	trimmed: false,
	edges: { before: "idle", after: "idle" },
	change: "replace",
	loadBefore: vi.fn(),
	loadAfter: vi.fn(),
	folded: new Map(),
	unfold: vi.fn(),
	follow: vi.fn(),
	connection: "live",
	unsaved: 0,
	lost: 0,
	index: undefined,
	store: { lo: null },
	items: [],
	version: 1,
	pull: vi.fn(),
	jumpTo: vi.fn(),
	full: vi.fn(),
	reopen: vi.fn(),
	toTail: vi.fn(),
	...over,
});

const said = (seq: number, text: string) =>
	({
		kind: "operator_message",
		runId: "inv-1",
		branchId: "run",
		path: [],
		seq,
		ts: "2026-11-26T05:00:00.000Z",
		text,
		mode: "queue",
		delivered: true,
	}) as CanonicalEvent;

const base = { ...invState.thread };

beforeAll(async () => {
	await import("./Composer");
	await loadEditorKit();
});

beforeEach(() => {
	localStorage.clear();
	h.previewOn = false;
	h.editing = null;
	h.realTranscript = false;
	h.toast.mockClear();
	h.accessLevels = {};
	h.asks = new Map();
	h.status = undefined;
	h.asidePanel = false;
	h.sideFork.mockClear();
	h.answer.mockReset().mockResolvedValue({});
	h.onHost = true;
	h.operates = true;
	h.again.mockReset();
	invState.asks = [];
	delete (invState as { openAsks?: unknown }).openAsks;
	panelState.subagents = undefined;
	panelState.startedBy = undefined;
	sendMessage.mockClear();
	invState.events = [];
	invState.isActive = true;
	invState.takesNow = false;
	invState.thread = { ...base };
	delete (invState as { window?: unknown }).window;
	delete (invState as { retrySends?: unknown }).retrySends;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render() {
	await act(async () => root.render(<ThreadPage id="inv-1" />));
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	await settleEditor();
}

function finished(over: Record<string, unknown> = {}) {
	invState.isActive = false;
	invState.thread = {
		...base,
		status: "completed",
		completedAt: "2026-10-11T16:10:00.000Z",
		...over,
	} as unknown as typeof base;
}

it("shows a listed permission before its transcript event and drops it on a transcript close", async () => {
	h.status = { status: "working" };
	await render();
	const status = () =>
		q("thread-state")
			?.querySelector("[data-status]")
			?.getAttribute("data-status");
	expect(status()).toBe("working");

	const ask = {
		askId: "00000000-0000-4000-8000-000000000001",
		threadId: "inv-1",
		kind: "permission",
		title: "Run the migration",
		openedAt: "2026-10-11T16:01:00.000Z",
		requiresHost: false,
		source: { kind: "agent" },
	} as const;
	h.asks = new Map([["inv-1", [{ ask, ended: false, accessLevel: null }]]]);
	await render();
	expect(status()).toBe("approval");

	invState.events = [
		{
			kind: "ask_closed",
			askId: ask.askId,
			outcome: "answered",
			runId: "inv-1",
			branchId: "run",
			path: [],
			seq: 1,
			ts: "2026-10-11T16:02:00.000Z",
		},
	];
	await render();
	expect(status()).toBe("working");
});

it("names what you approved, and no model, in the line an answered ask leaves", async () => {
	const askId = "00000000-0000-4000-8000-0000000000c1";
	finished();
	h.realTranscript = true;
	Object.assign(invState, {
		asks: [
			{
				askId,
				title: "git log",
				detail: "git log",
				input: null,
				server: null,
				at: "2026-10-11T16:01:00.000Z",
				clamped: false,
				state: "approved",
			},
		],
	});
	invState.events = [
		{
			kind: "permission_ask",
			askId,
			title: "git log",
			toolKind: "execute",
			options: [],
			runId: "inv-1",
			branchId: "run",
			path: [],
			seq: 1,
			ts: "2026-10-11T16:01:00.000Z",
		} as unknown as CanonicalEvent,
	];
	await render();
	expect(q("transcript-ask")?.textContent).toBe("You approved git log");
});

describe("typing while an ask is on the page", () => {
	const ASK = "00000000-0000-4000-8000-0000000000b1";
	const waits = (
		over: {
			requiresHost?: boolean;
			kind?: "question";
			source?: { kind: "tool"; tool: string; requestId: string };
		} = {},
	) => {
		Object.assign(invState, {
			asks: [
				{
					askId: ASK,
					title: "npm test",
					detail: "npm test",
					input: null,
					server: null,
					at: "2026-10-11T16:01:00.000Z",
					clamped: false,
					state: "waiting",
				},
			],
			openAsks: [
				{
					askId: ASK,
					threadId: "inv-1",
					kind: "permission",
					title: "npm test",
					openedAt: "2026-10-11T16:01:00.000Z",
					requiresHost: false,
					source: { kind: "agent" },
					...over,
				},
			],
		});
	};
	const type = async (text: string) => {
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, text);
		await act(async () => q("composer-send")?.click());
	};
	const box = () => q("composer-input")?.textContent;

	const waiting = {
		key: "m1",
		messageId: "m1",
		text: "the waiting words",
		attachments: [],
	};
	const field = () => q("edit-input")?.textContent ?? null;
	/** A draft in the box, and the edit of a waiting message opened beside it. */
	const editBesideADraft = async () => {
		invState.queued = [waiting] as never;
		await render();
		const draft = q("composer-input");
		if (!draft) throw new Error("no composer input");
		await typeIn(draft, "half a thought");
		await act(async () => {
			h.editing?.start(waiting as Parameters<MessageEditing["start"]>[0]);
			await vi.dynamicImportSettled();
		});
		await settleEditor();
	};

	it("opens an edit in the message's own place and leaves the draft, also after Cancel", async () => {
		try {
			await editBesideADraft();
			expect([field(), box()]).toEqual(["the waiting words", "half a thought"]);

			await act(async () => q("edit-cancel")?.click());
			expect([field(), box()]).toEqual([null, "half a thought"]);
		} finally {
			invState.queued = [];
		}
	});

	const editorOf = () => getEditor(q("edit-input") as HTMLElement);
	const retype = (text: string) =>
		act(async () => {
			editorOf().commands.clearContent(true);
			editorOf().commands.insertContent(text);
		});
	const key = (init: KeyboardEventInit) =>
		act(async () => {
			q("edit-input")?.dispatchEvent(
				new KeyboardEvent("keydown", {
					bubbles: true,
					cancelable: true,
					...init,
				}),
			);
			await vi.dynamicImportSettled();
		});

	it.each<[string, () => Promise<unknown>, object]>([
		["Save", () => act(async () => q("edit-save")?.click()), {}],
		["Enter", () => key({ key: "Enter" }), {}],
		// This one only the run holds, so it can't jump the line.
		["Ctrl+Enter", () => key({ key: "Enter", ctrlKey: true }), {}],
	])(
		"saves the new words on %s and keeps the draft",
		async (_how, press, more) => {
			h.editQueued.mockReset();
			try {
				await editBesideADraft();
				await retype("better words");
				await press();

				expect(h.editQueued.mock.calls.map((c) => c[0])).toEqual([
					{ id: "inv-1", messageId: "m1", text: "better words", ...more },
				]);
				expect(sendMessage).not.toHaveBeenCalled();
				expect([field(), box()]).toEqual([null, "half a thought"]);
			} finally {
				invState.queued = [];
			}
		},
	);

	it("leaves the message as it was on Esc, and keeps the draft", async () => {
		h.editQueued.mockReset();
		try {
			await editBesideADraft();
			await retype("better words");
			await key({ key: "Escape" });

			expect(h.editQueued).not.toHaveBeenCalled();
			expect([field(), box()]).toEqual([null, "half a thought"]);
		} finally {
			invState.queued = [];
		}
	});

	it("keeps the field and says why when a save is refused", async () => {
		h.editQueued.mockReset();
		h.editQueued.mockRejectedValue(new Error("The line is full"));
		try {
			await editBesideADraft();
			await retype("better words");
			await act(async () => q("edit-save")?.click());

			expect(q("edit-refusal")?.textContent).toBe("The line is full");
			expect([field(), box()]).toEqual(["better words", "half a thought"]);
		} finally {
			invState.queued = [];
		}
	});

	it("declines a waiting ask with the words, and sends no message", async () => {
		waits();
		await render();
		await type("use pnpm");

		expect(h.answer.mock.calls).toEqual([
			[
				{
					id: "inv-1",
					askId: ASK,
					answer: { kind: "permission", decision: "deny", reason: "use pnpm" },
				},
			],
		]);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("declines an ask that arrived past the window while the reader is scrolled up", async () => {
		waits();
		// The window's rows, and so its ask records, stop above the ask.
		Object.assign(invState, { asks: [] });
		await render();
		await type("use pnpm");

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			{
				id: "inv-1",
				askId: ASK,
				answer: { kind: "permission", decision: "deny", reason: "use pnpm" },
			},
		]);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("with the queue's preview on, typed words are a message and leave the ask open", async () => {
		h.previewOn = true;
		waits();
		await render();
		await type("use pnpm");

		expect(h.answer).not.toHaveBeenCalled();
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["use pnpm"]);
	});

	it("sends a message while a question waits, which takes no decline", async () => {
		waits({ kind: "question" });
		await render();
		await type("carry on");

		expect(h.answer).not.toHaveBeenCalled();
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["carry on"]);
	});

	it("sends a message when the ask's run has ended", async () => {
		finished();
		waits();
		await render();
		await type("carry on");

		expect(h.answer).not.toHaveBeenCalled();
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["carry on"]);
		expect(box()).toBe("");
	});

	it("declines a PrismaLens action with the words after its run has ended", async () => {
		finished();
		waits({
			source: { kind: "tool", tool: "pl_pr_finish", requestId: "merge-1" },
		});
		await render();
		await type("wait for the review");

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			{
				id: "inv-1",
				askId: ASK,
				answer: {
					kind: "permission",
					decision: "deny",
					reason: "wait for the review",
				},
			},
		]);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("sends a message when only the host may answer the ask", async () => {
		h.onHost = false;
		waits({ requiresHost: true });
		await render();
		await type("carry on");

		expect(h.answer).not.toHaveBeenCalled();
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["carry on"]);
	});

	it("sends the words as a message when the ask was already settled, takes its card away, and never asks it again", async () => {
		h.answer.mockRejectedValue({ code: "CONFLICT" });
		waits();
		await render();
		expect(q("run-dock")).not.toBeNull();
		await type("use pnpm");

		expect(h.answer).toHaveBeenCalledTimes(1);
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["use pnpm"]);
		expect(box()).toBe("");
		expect(q("run-dock")).toBeNull();

		await type("and lint");
		expect(h.answer).toHaveBeenCalledTimes(1);
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual([
			"use pnpm",
			"and lint",
		]);
	});

	/** The card itself above the box, over the ask the page holds. */
	const docked = () => {
		const { openAsks } = invState as unknown as { openAsks: PendingAsk[] };
		slotState.slots.dock = (
			<AskDock asks={openAsks} threadId="inv-1" agent="Agent" onHost />
		);
		onTestFinished(() => {
			slotState.slots.dock = null;
		});
	};
	const write = async (text: string) => {
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, text);
	};
	const declined = (reason?: string) => ({
		id: "inv-1",
		askId: ASK,
		answer: { kind: "permission", decision: "deny", reason },
	});

	it("the card's Decline takes the words in the box with it, and empties the box", async () => {
		waits();
		docked();
		await render();
		expect(q("ask-dock-deny")?.textContent).toBe("Decline");
		await write("use pnpm");
		expect(q("ask-dock-deny")?.textContent).toBe("Decline with reason");
		await act(async () => q("ask-dock-deny")?.click());

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			declined("use pnpm"),
		]);
		expect(sendMessage).not.toHaveBeenCalled();
		expect(box()).toBe("");
	});

	it("Alt+N takes the words with it too, and a PrismaLens tool hears them as the reason", async () => {
		waits({
			source: { kind: "tool", tool: "pl_pr_finish", requestId: "merge-1" },
		});
		docked();
		await render();
		await write("wait for the review");
		expect(q("ask-dock-deny")?.textContent).toBe("Decline with reason");
		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					code: "KeyN",
					altKey: true,
					bubbles: true,
				}),
			);
		});

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			declined("wait for the review"),
		]);
		expect(box()).toBe("");
	});

	it("keeps the words when the card's Decline does not go through", async () => {
		h.answer.mockRejectedValue(new Error("offline"));
		waits();
		docked();
		await render();
		await write("use pnpm");
		await act(async () => q("ask-dock-deny")?.click());

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			declined("use pnpm"),
		]);
		expect(box()).toBe("use pnpm");
	});

	it("words with a quote go as a message, so the quote is not lost", async () => {
		waits();
		await render();
		const chip = quoteOf("a line of the answer", {
			threadId: "00000000-0000-4000-8000-000000000001",
			kind: "transcript",
		});
		if (!chip) throw new Error("no quote");
		await act(async () => {
			expect(sendQuote("inv-1", chip)).toBe(true);
		});
		await act(async () => {
			getEditor(q("composer-input") as HTMLElement).commands.focus("end");
			getEditor(q("composer-input") as HTMLElement).commands.insertContent(
				"why this?",
			);
		});
		await act(async () => q("composer-send")?.click());

		expect(h.answer).not.toHaveBeenCalled();
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["why this?"]);
		expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({
			fields: { quotes: [chip.quote] },
		});
	});

	it.each([
		[
			"a reference",
			() =>
				sendReference("inv-1", {
					kind: "pull_request",
					id: "128",
					label: "#128",
				}),
		],
		[
			"a file still loading",
			() =>
				getEditor(q("composer-input") as HTMLElement).commands.insertContent({
					type: "chip",
					attrs: {
						chip: "file",
						key: "f1",
						name: "trace.log",
						type: "text/plain",
						size: 12,
					},
				}),
		],
	])(
		"words beside %s are no reason: Decline goes alone and the draft stays",
		async (_what, add) => {
			waits();
			docked();
			await render();
			await write("use pnpm");
			await act(async () => {
				expect(add()).toBe(true);
			});
			const draft = () =>
				getEditor(q("composer-input") as HTMLElement).getJSON();
			const before = draft();
			expect(JSON.stringify(before)).toContain('"type":"chip"');
			expect(q("ask-dock-words")).toBeNull();
			await act(async () => q("ask-dock-deny")?.click());

			expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
				{
					id: "inv-1",
					askId: ASK,
					answer: { kind: "permission", decision: "deny" },
				},
			]);
			expect(draft()).toEqual(before);
		},
	);

	it("a command in the box is no reason: Decline goes alone and the command stays", async () => {
		waits();
		docked();
		await render();
		await write("/btw what is left");
		expect(q("ask-dock-words")).toBeNull();
		await act(async () => q("ask-dock-deny")?.click());

		expect(h.answer.mock.calls.map(([sent]) => sent)).toEqual([
			{
				id: "inv-1",
				askId: ASK,
				answer: { kind: "permission", decision: "deny" },
			},
		]);
		expect(box()).toBe("/btw what is left");
	});

	it.each([
		["an agent's ask", undefined, "Type to decline and send a message"],
		[
			"a PrismaLens tool's ask",
			{ kind: "tool", tool: "pl_pr_finish", requestId: "merge-1" } as const,
			"Type to decline with a reason",
		],
	])(
		"the empty box says what typing does to %s",
		async (_name, source, hint) => {
			waits(source ? { source } : {});
			await render();
			expect(
				q("composer-input")
					?.querySelector("[data-placeholder]")
					?.getAttribute("data-placeholder"),
			).toBe(hint);
		},
	);

	it("keeps the words in the box when the decline failed for another reason", async () => {
		h.answer.mockRejectedValue(new Error("offline"));
		waits();
		await render();
		await type("use pnpm");

		expect(sendMessage).not.toHaveBeenCalled();
		expect(box()).toBe("use pnpm");
	});
});

describe("a draft the server refuses", () => {
	it("says why under the box, once, and keeps the words", async () => {
		const why = "This device can view and answer, not change this.";
		h.saveDraft.mockRejectedValueOnce(
			Object.assign(new Error(why), { code: "FORBIDDEN", status: 403 }),
		);
		await render();
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		expect(q("composer-draft-refused")).toBe(null);
		await typeIn(field, "carry on");
		await waitForUi(() =>
			expect(q("composer-draft-refused")?.textContent).toBe(why),
		);

		expect(container.textContent?.split(why)).toHaveLength(2);
		expect(q("composer-input")?.textContent).toBe("carry on");
	});
});

describe("the thread page's permission chip on a follow-up (COMP1)", () => {
	it("on a finished thread is unlocked, and a Full access pick goes with the next send as accessLevel full-access", async () => {
		finished();
		await render();
		const chip = q("access-chip");
		if (!chip) throw new Error("no access chip");
		expect(chip.getAttribute("data-locked")).toBeNull();
		await act(async () => chip.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const row = q("access-level-full-access");
		if (!row) throw new Error("the access chip did not open");
		await act(async () => row.click());
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "fix it");
		await act(async () => q("composer-send")?.click());

		expect(sendMessage).toHaveBeenCalledTimes(1);
		const [text, , options] = sendMessage.mock.calls[0] as [
			string,
			string,
			{ to?: object; fields?: object },
		];
		expect(text).toBe("fix it");
		// useThreadRun spreads `to` and `fields` into the message body.
		const { draftScope: _scope, ...sent } = {
			...options.to,
			...options.fields,
		} as Record<string, unknown>;
		expect(sent).toEqual({ accessLevel: "full-access" });
	});

	it.each(
		(
			[
				["antigravity", ["default", "accept-edits", "auto", "plan"]],
				["opencode", ["build", "plan"]],
			] as const
		).flatMap(([agent, modes]) =>
			(
				[
					["supervised", "Ask always"],
					["auto-edits", "Auto-accept edits"],
					["auto", "Auto"],
					["full-access", "Full access"],
				] as const
			).map(([level, name]) => [agent, level, name, modes] as const),
		),
	)(
		"on a finished %s thread sends a pick of %s and reads %s",
		async (agent, level, name, modes) => {
			const own = invState.thread;
			h.agents = [
				{
					id: agent,
					label: "Its agent",
					installed: true,
					models: { source: "harness", asOf: "", entries: [] },
					checked: {
						outcome: "answers-acp",
						modes: modes.map((id) => ({ id, name: id })),
					},
				},
			];
			try {
				finished();
				invState.thread = {
					...invState.thread,
					harness: agent,
					accessLevel: level === "auto-edits" ? "supervised" : "auto-edits",
				};
				await render();
				await act(async () => q("access-chip")?.click());
				await act(async () => {
					await vi.dynamicImportSettled();
				});
				await act(async () => q(`access-level-${level}`)?.click());
				expect(q("access-chip")?.getAttribute("aria-label")).toBe(
					`Permission: ${name}`,
				);
				const field = q("composer-input");
				if (!field) throw new Error("no composer input");
				await typeIn(field, "go on");
				await act(async () => q("composer-send")?.click());
				expect(sendMessage).toHaveBeenCalledTimes(1);
				const options = sendMessage.mock.calls[0]?.[2] as {
					fields?: { accessLevel?: string };
					to?: { accessLevel?: string };
				};
				expect({ ...options.to, ...options.fields }.accessLevel).toBe(level);
			} finally {
				h.agents = [];
				invState.thread = own;
			}
		},
	);

	it("on a finished thread sends a Fast pick as fast true", async () => {
		finished();
		await render();
		await act(async () => q("agent-picker")?.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const fast = q("speed-fast");
		if (!fast) throw new Error("the panel did not open");
		await act(async () => fast.click());
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "fix it");
		await act(async () => q("composer-send")?.click());

		expect(sendMessage).toHaveBeenCalledTimes(1);
		const options = sendMessage.mock.calls[0]?.[2] as {
			to?: object;
			fields?: object;
		};
		const { draftScope: _scope, ...sent } = {
			...options.to,
			...options.fields,
		} as Record<string, unknown>;
		expect(sent).toEqual({ fast: true });
	});

	it('while the run is active is locked and says "The agent is working. Change it when the turn ends."', async () => {
		await render();
		const chip = q("access-chip");
		if (!chip) throw new Error("no access chip");
		expect(chip.getAttribute("data-locked")).toBe("");
		await act(async () => chip.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(q("hint")?.textContent).toBe(
			"The agent is working. Change it when the turn ends.",
		);
	});

	it("on a finished thread a schedule started, shows the thread's own Auto level, as on a person's", async () => {
		h.accessLevels = { "claude-code": "auto-edits" };
		finished({ triggerType: "scheduled", accessLevel: "auto" });
		await render();
		expect(q("access-chip")?.getAttribute("aria-label")).toBe(
			"Permission: Auto",
		);
	});
});

describe("a finished thread sent to another agent", () => {
	const agent = () => q("agent-picker")?.getAttribute("aria-label");
	const sendToCodex = async () => {
		await act(async () => q("agent-picker")?.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const codex = q("model-option");
		if (!codex) throw new Error("the list did not open");
		await act(async () => codex.click());
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "carry on");
		await act(async () => q("composer-send")?.click());
	};

	it("shows the new agent before the thread's row names it, and the thread's own again when that run ends without switching", async () => {
		finished();
		await render();
		expect(agent()).toBe("Model: Agent base-model");
		await sendToCodex();
		expect(sendMessage.mock.calls[0]?.[2].fields.harness).toBe("codex");
		expect(agent()).toBe("Model: Codex gpt-x");
		invState.isActive = true;
		await render();
		expect(agent()).toBe("Model: Codex gpt-x");
		finished();
		await render();
		expect(agent()).toBe("Model: Agent base-model");
	});

	it("keeps showing the new agent's picked Fast until the thread's row names that agent", async () => {
		finished();
		await render();
		await act(async () => q("agent-picker")?.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		await act(async () => q("model-option")?.click());
		await act(async () => q("speed-fast")?.click());
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "carry on");
		await act(async () => q("composer-send")?.click());
		expect(sendMessage.mock.calls[0]?.[2].fields).toMatchObject({
			harness: "codex",
			fast: true,
		});
		expect(agent()).toBe("Model: Codex gpt-x");
		expect(q("speed-chip")?.getAttribute("aria-label")).toBe("Speed: Fast");
	});

	it("keeps the pick unsent when the API refuses the message, so the next send asks for that agent again", async () => {
		sendMessage.mockResolvedValueOnce(false);
		finished();
		await render();
		await sendToCodex();
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "again");
		await act(async () => q("composer-send")?.click());
		expect(sendMessage.mock.calls.map(([, , o]) => o.fields.harness)).toEqual([
			"codex",
			"codex",
		]);
	});
});

describe("the thread page's Summarize / Compact / Keep control (COMP1)", () => {
	const usage = { used: 261_000, size: 1_000_000 };

	it("is absent on a thread with one operator message and reported usage", async () => {
		finished({ usage });
		invState.events = [said(1, "first")];
		await render();
		expect(q("composer-input")).not.toBeNull();
		expect(q("context-control")).toBeNull();
	});

	it("is shown on a thread with one operator message at 120000/200000 usage and absent at 20000/200000", async () => {
		finished({ usage: { used: 120_000, size: 200_000 } });
		invState.events = [said(1, "first")];
		await render();
		expect(q("context-control")?.textContent).toContain("Keep");

		finished({ usage: { used: 20_000, size: 200_000 } });
		invState.events = [said(1, "first")];
		await render();
		expect(q("context-control")).toBeNull();
	});

	it("is shown once the transcript holds two operator messages", async () => {
		finished({ usage });
		invState.events = [said(1, "first"), said(2, "second")];
		await render();
		expect(q("context-control")?.textContent).toContain("Keep");
	});

	it("is shown with one operator message when the window has earlier events not loaded", async () => {
		finished({ usage });
		invState.events = [said(9, "latest")];
		(invState as { window?: unknown }).window = windowOf({ hasBefore: true });
		await render();
		expect(q("context-control")?.textContent).toContain("Keep");
	});
});

describe("the thread page's view level (COMP1)", () => {
	it("draws no view-level switch in the header", async () => {
		finished();
		await render();
		expect(q("thread-page")).not.toBeNull();
		expect(q("view-level")).toBeNull();
	});

	it('moves from Standard to Focus on the transcriptView command and toasts "Focus view"', async () => {
		finished();
		h.realTranscript = true;
		(invState as { window?: unknown }).window = windowOf();
		invState.events = [said(1, "first")];
		setTranscriptView("standard");
		await render();
		await act(async () => runAppCommand("transcriptView"));
		expect(localStorage.getItem("pl.transcriptView")).toBe("focus");
		expect(h.toast).toHaveBeenCalledTimes(1);
		expect(h.toast.mock.calls[0]?.[0]).toMatchObject({
			title: "Focus view",
		});
	});

	it("leaves Expand all on transcriptView so the transcript root's data-level matches the toast title", async () => {
		finished();
		h.realTranscript = true;
		(invState as { window?: unknown }).window = windowOf();
		invState.events = [said(1, "first")];
		setTranscriptView("standard");
		await render();
		await act(async () => runAppCommand("expandAll"));
		expect(q("transcript")?.getAttribute("data-level")).toBe("full");

		await act(async () => runAppCommand("transcriptView"));
		expect(h.toast.mock.calls[0]?.[0]).toMatchObject({
			title: "Focus view",
		});
		expect(q("transcript")?.getAttribute("data-level")).toBe("focus");
	});
});

describe("the thread page's opening message", () => {
	const source = "00000000-0000-4000-8000-0000000000aa";

	async function open(opening: CanonicalEvent) {
		finished();
		h.realTranscript = true;
		invState.events = [opening];
		await render();
		const row = q("transcript-operator");
		if (!row) throw new Error("no opening message");
		return row;
	}

	/** The thread "Continue as thread" makes: a person's fork, opening on the source thread's words. */
	function openContinued(name = "Fix the retries") {
		panelState.startedBy = {
			id: source,
			title: name,
			link: `/threads/${source}`,
			state: "idle",
			unread: 0,
			via: "fork",
		};
		return open({
			...said(1, "Read the retry code"),
			origin: {
				kind: "thread",
				id: source,
				name,
				link: `/threads/${source}`,
			},
		} as CanonicalEvent);
	}

	/** The message menu's Edit entry, read once the menu has drawn its Copy entry. */
	async function menuEdit(row: HTMLElement) {
		await act(async () => {
			row.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		await vi.waitFor(() =>
			expect(q("menu-copy")?.textContent).toContain("Copy"),
		);
		return q("menu-edit");
	}

	it("names the source thread and links to it, not You, on a thread continued from a sub-agent", async () => {
		const row = await openContinued();
		const starter = row.querySelector('[data-testid="transcript-starter"]');
		expect(starter?.textContent).toBe("Fix the retries");
		expect(starter?.getAttribute("href")).toBe(`/threads/${source}`);
		expect(row.textContent).not.toContain("You");
	});

	it("does not offer Edit on a thread continued from a sub-agent", async () => {
		const row = await openContinued();
		expect(await menuEdit(row)).toBeNull();
	});

	it('links a source thread titled "You" by that name and does not offer Edit', async () => {
		const row = await openContinued("You");
		const starter = row.querySelector('[data-testid="transcript-starter"]');
		expect(starter?.textContent).toBe("You");
		expect(starter?.getAttribute("href")).toBe(`/threads/${source}`);
		expect(await menuEdit(row)).toBeNull();
	});

	it("has no starter link and offers Edit when the person wrote it", async () => {
		const row = await open(said(1, "Read the retry code"));
		expect(row.querySelector('[data-testid="transcript-starter"]')).toBeNull();
		expect(row.querySelector('[data-testid="message-meta"]')?.textContent).toBe(
			`You, ${formatClock("2026-11-26T05:00:00.000Z")}, sent`,
		);
		expect((await menuEdit(row))?.textContent).toBe("Edit");
	});
});

describe("the thread page's failure dock on a cut turn (#1334 L3)", () => {
	it("is absent on a turn its agent's exits left cut, which Resume continues instead of Retry", async () => {
		finished({
			status: "failed",
			endReason: null,
			error:
				"Not resumed: OpenCode exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
			cut: { turnId: "turn-1", cause: "agent_exit" },
		});
		await render();
		expect(q("failed-dock-head")).toBeNull();
		expect(q("failed-dock-retry")).toBeNull();
	});

	it("still shows Retry on an ordinary failed turn", async () => {
		finished({
			status: "failed",
			endReason: null,
			error: "Rate limited (429)",
			cut: null,
		});
		await render();
		expect(q("failed-dock-retry")?.textContent).toBe("Retry");
	});

	const failed = {
		status: "failed",
		endReason: null,
		error: "Rate limited (429)",
		cut: null,
	};
	const retryButton = () => [
		q("failed-dock-retry")?.textContent,
		q("failed-dock-retry")?.getAttribute("title"),
	];

	it.each([
		[undefined, "Retry", 'Sends "Try that again."'],
		["unread", "Send it again", "Sends the message below again"],
		["waiting", "Send the waiting message", "Starts a turn with it"],
	])(
		"says on Retry what it sends when the line says %s",
		async (sends, label, hint) => {
			Object.assign(invState, { retrySends: sends });
			finished(failed);
			await render();
			expect(retryButton()).toEqual([label, hint]);
		},
	);

	it("says Send it again when the thread's first message was never delivered", async () => {
		finished({ ...failed, kind: "chat" });
		invState.events = [
			{
				kind: "operator_message",
				runId: "run-1",
				branchId: "run",
				path: [],
				seq: 1,
				ts: "2026-11-26T05:00:00.000Z",
				text: "Read the retry code",
				mode: "queue",
				delivered: false,
				origin: { kind: "person" },
			} as CanonicalEvent,
		];
		await render();
		expect(retryButton()).toEqual([
			"Send it again",
			"Sends the message below again",
		]);
	});

	it("sends its Retry marked as a retry, and a typed message without the mark", async () => {
		finished({
			status: "failed",
			endReason: null,
			error: "Rate limited (429)",
			cut: null,
			resumable: true,
		});
		await render();

		await act(async () => q("failed-dock-retry")?.click());
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, "something else");
		await act(async () => q("composer-send")?.click());

		expect(
			sendMessage.mock.calls.map((c) => [
				c[0],
				c[1],
				JSON.stringify(c).includes('"retry":true'),
			]),
		).toEqual([
			["Try that again.", "queue", true],
			["something else", "queue", false],
		]);
	});
});

describe("the thread page when reading its thread fails", () => {
	afterEach(() => Object.assign(invState, { error: null }));

	it("keeps the conversation when a later read can't reach the server", async () => {
		h.realTranscript = true;
		invState.events = [said(1, "Why is checkout slow?")];
		await render();
		expect(q("transcript")?.textContent).toContain("Why is checkout slow?");
		Object.assign(invState, {
			error: new Error("Unable to connect to API server"),
		});
		await render();
		expect(q("transcript")?.textContent).toContain("Why is checkout slow?");
		expect(container.textContent).not.toContain(
			"Unable to connect to API server",
		);
	});

	it.each([401, 403])(
		"takes the conversation away when the server refuses this device (%s)",
		async (status) => {
			await render();
			expect(q("transcript")).not.toBeNull();
			Object.assign(invState, {
				error: Object.assign(new Error("Pair this device again"), { status }),
			});
			await render();
			expect(q("transcript")).toBeNull();
			expect(q("composer-input")).toBeNull();
			expect(container.textContent).toContain("Pair this device again");
		},
	);

	it("says the thread is gone once the server answers that it is", async () => {
		Object.assign(invState, {
			error: Object.assign(new Error("Not found"), { status: 404 }),
		});
		await render();
		expect(q("transcript")).toBeNull();
		expect(container.textContent).toContain("No thread here.");
	});
});

describe("the thread page's end line on a stop before the agent started", () => {
	it.each(["repo_failed", "folder_gone"] as const)(
		"says when a thread stopped by %s stopped",
		async (endReason) => {
			h.realTranscript = true;
			finished({
				status: "failed",
				endReason,
				error: "The folder is gone.",
				completedAt: "2026-10-11T16:05:00.000Z",
				cut: null,
			});
			await render();
			expect(q("transcript")?.textContent).toContain(
				`Stopped at ${formatClock("2026-10-11T16:05:00.000Z")}, before the agent started`,
			);
		},
	);
});

describe("the thread page's end line names who stopped it", () => {
	const PEER = "cccccccc-0000-4000-8000-000000000003";
	const at = "2026-10-11T16:05:00.000Z";
	it.each([
		["you", undefined, "Stopped by you", null],
		[
			"another thread",
			{ by: "thread", id: PEER, title: "Alpha" },
			"Stopped by another thread, Alpha",
			`/threads/${PEER}`,
		],
		[
			"an app",
			{ by: "app", id: "app-claude", name: "Claude Code" },
			"Stopped by Claude Code",
			null,
		],
	] as const)(
		"says %s, linking only a thread",
		async (_who, stoppedBy, words, href) => {
			h.realTranscript = true;
			h.status = { status: "stopped", ...(stoppedBy ? { stoppedBy } : {}) };
			finished({ status: "cancelled", completedAt: at, cut: null });
			await render();
			expect(q("transcript")?.textContent).toContain(
				`${words} at ${formatClock(at)}`,
			);
			expect(
				q("stopped-by-thread")?.getAttribute("href") ?? null,
			).toStrictEqual(href);
		},
	);
});

describe("thread Git actions from a cached feed row", () => {
	const width = window.innerWidth;
	const viewport = (width: number) =>
		(
			window as unknown as {
				happyDOM: { setViewport: (v: { width: number }) => void };
			}
		).happyDOM.setViewport({ width });
	afterEach(() => {
		h.git = null;
		h.branch = null;
		h.runGit.mockReset();
		h.loadResult.mockReset();
		panelState.search = {};
		act(() => viewport(width));
	});
	it("asks to refresh when api switched from feat/a to feat/b and never restores", async () => {
		finished();
		h.git = {
			state: "gone",
			branch: "feat/a",
			upstream: "origin/feat/a",
			repository: "api",
		};
		h.branch = "feat/b";
		h.runGit.mockResolvedValue({ message: "Restored" });
		await render();
		await act(async () => q("git-state-strip-restore")?.click());
		expect(h.toast).toHaveBeenCalledWith({
			title: "Refresh the branch first.",
		});
		expect(h.runGit).not.toHaveBeenCalled();
	});
	it("loads detached conflicts, retries a failed import without repeating Git, and restores the phone panel on Close", async () => {
		finished();
		viewport(390);
		panelState.search = { panel: "sub-agents" };
		h.git = {
			state: "conflict",
			op: "rebase",
			files: ["cached.txt"],
			count: 1,
			repository: "api",
		};
		h.runGit.mockResolvedValue({
			message: "Resolve conflicts",
			conflicts: ["current.txt"],
		});
		let release = () => {};
		h.importResult.mockReturnValueOnce(
			new Promise<void>((done) => {
				release = done;
			}),
		);
		const fail = () => {
			throw new Error("chunk unavailable");
		};
		h.loadResult.mockImplementationOnce(fail).mockImplementationOnce(fail);
		await render();
		const open = () => q("panel-shell")?.dataset.open;
		const resolve = () => q("git-state-strip-resolve")?.click();
		const button = (label: string) =>
			Array.from(q("state-problem")?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent === label,
			);
		expect(open()).toBe("true");
		await act(async () => resolve());
		expect(h.runGit.mock.calls).toEqual([
			[
				{
					id: "inv-1",
					repository: "api",
					command: { action: "conflicts", expectedHead: "abc" },
				},
			],
		]);
		expect(open()).toBe("false");
		const loading = q("state-loading")?.getAttribute("aria-label");
		release();
		expect(loading).toBe("Loading");
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(q("state-problem")?.textContent).toContain(
			"Could not load the Git result.",
		);
		await act(async () => {
			button("Retry")?.click();
			await vi.dynamicImportSettled();
		});
		expect(h.loadResult).toHaveBeenCalledTimes(2);
		expect(h.runGit).toHaveBeenCalledTimes(1);
		await act(async () => button("Close")?.click());
		expect(open()).toBe("true");
		await act(async () => {
			resolve();
			await vi.dynamicImportSettled();
		});
		expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
			"current.txt",
		);
	});

	it.each([
		{ layout: "phone", width: 390, open: "false" },
		{ layout: "desktop", width: 1280, open: "true" },
	])(
		"Edit first focuses the conflict draft on $layout with panel open=$open",
		async ({ width, open }) => {
			finished();
			viewport(width);
			panelState.search = { panel: "sub-agents" };
			h.runGit.mockResolvedValue({
				message: "Resolve conflicts",
				conflicts: ["current.txt"],
			});
			await render();
			expect(q("panel-shell")?.dataset.open).toBe("true");
			const execute = vi.mocked(useDetailsCard).mock.calls.at(-1)?.[0].execute;
			if (!execute) throw new Error("Missing Details Git action");
			await act(async () =>
				execute({ action: "conflicts", expectedHead: "abc" }, "api"),
			);
			await act(async () => {
				await vi.dynamicImportSettled();
			});
			const edit = Array.from(
				document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
			).find((button) => button.textContent === "Edit first");
			if (!edit) throw new Error("Missing Edit first");
			navigate.mockClear();
			await act(async () => {
				edit.focus();
				edit.click();
			});
			const navigation = navigate.mock.calls.at(-1)?.[0];
			if (navigation) {
				panelState.search = navigation.search(panelState.search);
				await render();
			}
			expect(document.querySelector('[role="dialog"]')).toBeNull();
			expect(q("panel-shell")?.dataset.open).toBe(open);
			expect(q("composer-input")?.textContent).toBe(
				`Resolve the conflicts in "current.txt". Keep both sides' intent, run the tests and finish the operation.`,
			);
			expect(document.activeElement === q("composer-input")).toBe(true);
			expect(sendMessage).not.toHaveBeenCalled();
		},
	);
});

const SUB = {
	sessionId: "sub-1",
	parentSessionId: null,
	title: "Check the docs",
	state: "running",
	startedAt: "2026-10-11T16:00:00.000Z",
	endedAt: null,
};

/** Goes where the page's last navigation leads. */
async function follow() {
	panelState.search = navigate.mock.calls
		.at(-1)?.[0]
		?.search(panelState.search);
	await render();
}

/** The address without the keys a navigation clears. */
const address = () =>
	Object.fromEntries(
		Object.entries(panelState.search).filter(([, v]) => v !== undefined),
	);

it("a sub-agent opened from the transcript is named in the address, and another destination replaces it", async () => {
	panelState.search = { panel: "changes" };
	panelState.subagents = [SUB];
	await render();
	await act(async () => h.openSubagent?.("sub-1"));
	await follow();
	expect(address()).toEqual({
		panel: "sub-agents",
		section: "sub-agent:sub-1",
	});
	await waitForUi(() => expect(q("subagent-pane")).not.toBeNull());
	panelState.search = {
		panel: "pull-requests",
		section: "pull-requests:pr-1",
	};
	await render();
	expect(q("subagent-pane")).toBeNull();
	expect(q("thread-panel")?.dataset.tab).toBe("pull-request");
});

it("an address that names a sub-agent shows it and stays as it is", async () => {
	panelState.search = { panel: "sub-agents", section: "sub-agent:sub-1" };
	panelState.subagents = [SUB];
	navigate.mockClear();
	await render();
	await waitForUi(() => expect(q("subagent-pane")).not.toBeNull());
	expect(navigate).not.toHaveBeenCalled();
});

it("Open a tab opens a closed panel", async () => {
	panelState.search = {};
	await render();
	expect(q("panel-shell")?.dataset.open).toBe("false");
	navigate.mockClear();
	await act(async () => {
		expect(runAppCommand("paneAll")).toBe(true);
	});
	await follow();
	expect(q("panel-shell")?.dataset.open).toBe("true");
});

it("the panel shows the tab its address names, and not one opened behind it", async () => {
	const shown = () => q("thread-panel")?.dataset.tab;
	panelState.search = { panel: "pull-requests", section: "pull-requests:gone" };
	await render();
	expect(shown()).toBe("pull-request");
	panelState.search = { panel: "sub-agents", split: "pull-requests" };
	await render();
	expect(shown()).toBe("sub-agents");
});

it("Show browser while a sub-agent's view fills the panel replaces that view", async () => {
	panelState.search = { panel: "sub-agents" };
	panelState.subagents = [
		{
			sessionId: "sub-1",
			parentSessionId: null,
			title: "Check the docs",
			state: "running",
			startedAt: "2026-10-11T16:00:00.000Z",
			endedAt: null,
		},
	];
	await render();
	await act(async () => h.openSubagent?.("sub-1"));
	await follow();
	expect(
		q("thread-panel")?.querySelector('[data-testid="subagent-pane"]'),
	).not.toBeNull();
	await act(async () => panelState.showBrowser?.());
	await follow();
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	expect(q("thread-panel")?.dataset.tab).toBe("browser");
	expect(
		q("thread-panel")?.querySelector('[data-testid="browser-pane"]'),
	).not.toBeNull();
	expect(q("subagent-pane")).toBeNull();
});

describe("outside text never replaces the message box", () => {
	const FIRST = "pool size was halved";
	const SECOND = "p99 climbed to 4s";
	const quote = (text: string) =>
		quoteOf(text, {
			threadId: "00000000-0000-4000-8000-000000000001",
			kind: "transcript",
		}) as QuoteChip;
	const box = () => {
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		return field;
	};
	/** The box's words without its chips; a paragraph or a line break starts a new line. */
	const words = () =>
		Array.from(box().querySelectorAll("p"), (p) => {
			const line = p.cloneNode(true) as HTMLElement;
			for (const extra of line.querySelectorAll(
				".composer-chip, br.ProseMirror-trailingBreak",
			))
				extra.remove();
			for (const br of line.querySelectorAll("br")) br.replaceWith("\n");
			return line.textContent ?? "";
		})
			.join("\n")
			.split("\n")
			.map((line) => line.replace(/[^\S\n]+/g, " ").trim())
			.join("\n")
			.trim();
	const chips = (id: "composer-quote" | "composer-file") =>
		Array.from(
			box().querySelectorAll(`[data-testid="${id}"]`),
			(c) => c.querySelector('[data-testid="composer-chip-open"]')?.textContent,
		);
	const open = async () => {
		finished();
		await render();
		await act(async () => {
			await vi.dynamicImportSettled();
		});
	};
	const type = async (text: string) => {
		await act(async () => {
			getEditor(box()).commands.focus("end");
		});
		await typeIn(box(), text);
	};
	const addQuote = async (text: string) => {
		await act(async () => {
			expect(sendQuote("inv-1", quote(text))).toBe(true);
		});
		expect(chips("composer-quote")).toContain(text);
	};
	const addFile = async () => {
		const input = q("composer-file-input") as HTMLInputElement;
		Object.defineProperty(input, "files", {
			value: [new File(["p99"], "latency.txt", { type: "text/plain" })],
			configurable: true,
		});
		await act(async () => {
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(chips("composer-file")).toEqual(["latency.txt"]);
	};
	const askAsideOn = (text: string) =>
		act(async () => primeAside("inv-1", quote(text)));
	const composed = (text: string) => act(async () => compose(text));
	const send = () =>
		act(async () => {
			q("composer-send")?.click();
			await vi.dynamicImportSettled();
		});

	it("Ask aside on an empty box puts /btw and the quote chip in it", async () => {
		await open();
		await askAsideOn(FIRST);
		expect(words()).toBe("/btw");
		expect(chips("composer-quote")).toEqual([FIRST]);
	});

	it("Ask aside keeps the typed text, the earlier quote and the file, and puts /btw before the text", async () => {
		await open();
		await type("why is it slow");
		await addQuote(FIRST);
		await addFile();
		await askAsideOn(SECOND);
		expect(words()).toBe("/btw why is it slow");
		expect(chips("composer-quote")).toEqual([FIRST, SECOND]);
		expect(chips("composer-file")).toEqual(["latency.txt"]);
	});

	it("Ask aside on a box that starts with /btw adds the new quote and no second /btw", async () => {
		await open();
		await type("/btw why is it slow");
		await addQuote(FIRST);
		await askAsideOn(SECOND);
		expect(words()).toBe("/btw why is it slow");
		expect(chips("composer-quote")).toEqual([FIRST, SECOND]);
	});

	it("Ask aside on a box that starts with /compact changes nothing and says to send or clear it first", async () => {
		await open();
		await type("/compact keep the pool notes");
		await addQuote(FIRST);
		await askAsideOn(SECOND);
		expect(words()).toBe("/compact keep the pool notes");
		expect(chips("composer-quote")).toEqual([FIRST]);
		expect(q("composer-hint")?.textContent).toBe(
			"Send or clear /compact first, then ask aside.",
		);
	});

	it("Composed text goes after the typed text, quote and file, a blank line between", async () => {
		await open();
		await type("my own words");
		await addQuote(FIRST);
		await addFile();
		await composed("Resolve the conflicts in pool.ts");
		expect(words()).toBe("my own words\n\nResolve the conflicts in pool.ts");
		expect(chips("composer-quote")).toEqual([FIRST]);
		expect(chips("composer-file")).toEqual(["latency.txt"]);
		const walker = document.createTreeWalker(box(), NodeFilter.SHOW_TEXT);
		let added = walker.nextNode();
		while (added && !added.textContent?.includes("Resolve the conflicts"))
			added = walker.nextNode();
		if (!added) throw new Error("the composed text is not in the box");
		expect(
			Array.from(box().querySelectorAll(".composer-chip"), (chip) =>
				chip.compareDocumentPosition(added),
			),
		).toEqual([
			Node.DOCUMENT_POSITION_FOLLOWING,
			Node.DOCUMENT_POSITION_FOLLOWING,
		]);
	});

	it("The same composed text is added once, and again after the person edits it", async () => {
		await open();
		await type("my own words");
		await composed("Explain the retry");
		await composed("Explain the retry");
		expect(words()).toBe("my own words\n\nExplain the retry");
		await type(" in one line");
		await composed("Explain the retry");
		expect(words()).toBe(
			"my own words\n\nExplain the retry in one line\n\nExplain the retry",
		);
	});

	it("Sending /btw asks a side question with the bare text and both quotes, and keeps only the file", async () => {
		h.asidePanel = true;
		await open();
		await type("/btw why is it slow");
		await addQuote(FIRST);
		await addQuote(SECOND);
		await addFile();
		await send();
		expect(h.sideFork.mock.calls.map(([request]) => request)).toEqual([
			{
				id: "inv-1",
				mode: "side",
				text: "why is it slow",
				quotes: [quote(FIRST).quote, quote(SECOND).quote],
			},
		]);
		expect(sendMessage).not.toHaveBeenCalled();
		expect(words()).toBe("");
		expect(chips("composer-quote")).toEqual([]);
		expect(chips("composer-file")).toEqual(["latency.txt"]);
		expect(q("composer-hint")?.textContent).toBe(
			"Your files are still here. A side question can't take files.",
		);
	});

	it("Sending /btw with no side question panel listening fails and keeps the text, quote and file", async () => {
		await open();
		await type("/btw why is it slow");
		await addQuote(FIRST);
		await addFile();
		await send();
		expect(q("composer-refusal")?.textContent).toBe(
			"Side questions aren't ready yet. Try again.",
		);
		expect(words()).toBe("/btw why is it slow");
		expect(chips("composer-quote")).toEqual([FIRST]);
		expect(chips("composer-file")).toEqual(["latency.txt"]);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("Sending /btw with a quote but no question asks for one, and sends nothing to either agent", async () => {
		h.asidePanel = true;
		await open();
		await askAsideOn(FIRST);
		await send();
		expect(q("composer-refusal")?.textContent).toBe(
			"Type your question after /btw.",
		);
		expect(h.sideFork).not.toHaveBeenCalled();
		expect(sendMessage).not.toHaveBeenCalled();
		expect(words()).toBe("/btw");
		expect(chips("composer-quote")).toEqual([FIRST]);
	});

	describe("while the draft's save holds the side question back", () => {
		/** Sends `/btw` with a file while a save is on its way; returns what lets that save finish. */
		const sendDuringSave = async () => {
			let finish = () => {};
			h.saveDraft.mockClear();
			h.saveDraft.mockImplementationOnce(
				() =>
					new Promise((done) => {
						finish = () => done({ rev: 1, generation: 0 });
					}),
			);
			h.asidePanel = true;
			await open();
			await type("/btw why is it slow");
			await addFile();
			await waitForUi(() => expect(h.saveDraft).toHaveBeenCalled());
			await send();
			expect(h.sideFork).not.toHaveBeenCalled();
			return async () => {
				await act(async () => finish());
				await waitForUi(() => expect(h.sideFork).toHaveBeenCalledOnce());
				expect(h.sideFork.mock.calls[0]?.[0].text).toBe("why is it slow");
				expect(q("composer-hint")?.textContent).toBe(
					"Your files are still here. A side question can't take files.",
				);
			};
		};

		it("keeps what you typed and quoted after Send", async () => {
			const land = await sendDuringSave();
			await type(" on Mondays");
			await addQuote(SECOND);
			await land();
			expect(words()).toBe("/btw why is it slow on Mondays");
			expect(chips("composer-quote")).toEqual([SECOND]);
			expect(chips("composer-file")).toEqual(["latency.txt"]);
		});

		it("leaves the focus where you moved it, and only the file in the box", async () => {
			const land = await sendDuringSave();
			const elsewhere = document.body.appendChild(
				document.createElement("input"),
			);
			onTestFinished(() => elsewhere.remove());
			await act(async () => elsewhere.focus());
			await land();
			await act(async () => {
				await new Promise((done) => requestAnimationFrame(done));
			});
			expect(document.activeElement).toBe(elsewhere);
			expect(words()).toBe("");
			expect(chips("composer-file")).toEqual(["latency.txt"]);
		});
	});
});

describe("the thread page's Up-arrow recall", () => {
	it("offers the person's own message and never a newer one an app sent", async () => {
		finished();
		invState.events = [
			said(1, "mine"),
			{
				...said(2, "app words"),
				origin: { kind: "app", id: "app-1", name: "Claude Code" },
			} as CanonicalEvent,
		];
		await render();
		const up = async () => {
			await act(async () => {
				q("composer-input")?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "ArrowUp",
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			await settleEditor();
		};
		q("composer-input")?.focus();
		await up();
		expect(q("composer-input")?.textContent).toBe("mine");
		await up();
		expect(q("composer-input")?.textContent).toBe("mine");
	});
});

describe("typing while a PrismaLens action waits", () => {
	const askId = "00000000-0000-4000-8000-000000000007";
	const opened = (kind: "permission" | "question") =>
		({
			kind: "ask_opened",
			runId: "inv-1",
			branchId: "asks",
			path: [],
			seq: 1,
			label: null,
			ts: "2026-10-11T16:01:00.000Z",
			ask: {
				askId,
				threadId: "inv-1",
				kind,
				title: "Merge #128",
				openedAt: "2026-10-11T16:01:00.000Z",
				requiresHost: false,
				source: { kind: "tool", tool: "pl_pr_finish", requestId: "merge-1" },
				...(kind === "permission"
					? {
							permission: {
								options: [
									{ optionId: "yes", name: "Approve", kind: "allow_once" },
									{ optionId: "no", name: "Deny", kind: "reject_once" },
								],
							},
						}
					: {
							questions: [
								{
									id: "q1",
									prompt: "Which one?",
									multiSelect: false,
									allowOther: false,
									options: [
										{ id: "a", label: "One" },
										{ id: "b", label: "Two" },
									],
								},
							],
						}),
			},
		}) as unknown as CanonicalEvent;
	const type = async (text: string) => {
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, text);
		await act(async () => q("composer-send")?.click());
	};
	const says = () => q("composer-input")?.getAttribute("aria-label");

	it.each(["still runs", "has ended"])(
		"declines it with those words and sends no message, when its run %s",
		async (when) => {
			if (when === "has ended") finished();
			invState.events = [opened("permission")];
			await render();
			expect(says()).toBe("Type to decline with a reason");
			await type("Wait for the review");
			expect(h.answer.mock.calls).toEqual([
				[
					{
						id: "inv-1",
						askId,
						answer: {
							kind: "permission",
							decision: "deny",
							reason: "Wait for the review",
						},
					},
				],
			]);
			expect(sendMessage).not.toHaveBeenCalled();
		},
	);

	it("sends the words as a message while only a question waits, which has its own field", async () => {
		finished();
		invState.events = [opened("question")];
		await render();
		expect(says()).toBe("Reply");
		await type("Something else");
		expect(sendMessage.mock.calls.map((c) => c[0])).toEqual(["Something else"]);
		expect(h.answer).not.toHaveBeenCalled();
	});
});

describe("the box on a turn that takes messages while it works", () => {
	const _words = (id: string) => q(id)?.textContent ?? "";
	const type = async (text: string) => {
		const field = q("composer-input");
		if (!field) throw new Error("no composer input");
		await typeIn(field, text);
	};
	const attach = async (
		file = new File(["p99"], "latency.txt", { type: "text/plain" }),
	) => {
		const input = q("composer-file-input") as HTMLInputElement;
		Object.defineProperty(input, "files", {
			value: [file],
			configurable: true,
		});
		await act(async () => {
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
	};
	/** Ctrl+Enter in the box. */
	const sendNow = () =>
		act(async () => {
			q("composer-input")?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
			await vi.dynamicImportSettled();
		});
	/** The names in Send's right-click menu. */
	const menu = async () => {
		await act(async () => {
			q("composer-send")?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		return vi.waitFor(() => {
			const items = [...document.body.querySelectorAll('[role="menuitem"]')];
			expect(items.length).toBeGreaterThan(0);
			return items.map((i) => i.textContent);
		});
	};
	const open = async (takesNow: boolean) => {
		h.previewOn = true;
		invState.takesNow = takesNow;
		await render();
	};
	const sentNow = () =>
		sendMessage.mock.calls.map((c) => [c[0], c[1], c[2]?.fields?.keepWork]);

	it.each([
		[
			"text",
			"check the pool",
			false,
			/Enter steers: the agent reads it while it works$/,
			"Steer: the agent reads it while it works",
		],
		[
			"a slash command",
			"/review",
			false,
			/Enter puts it first, after this turn$/,
			"Send first, after this turn",
		],
		[
			"a message with a text file",
			"read this",
			true,
			/Enter steers: the agent reads it while it works$/,
			"Steer: the agent reads it while it works",
		],
	])(
		"says what Send now does with %s",
		async (_what, text, file, note, name) => {
			await open(true);
			await type(text);
			if (file) await attach();

			expect(q("send-hint")?.textContent).toMatch(note);
			expect(await menu()).toContainEqual(expect.stringContaining(name));
		},
	);

	it.each([
		[
			"stops the work where the line takes no pictures",
			false,
			/Enter stops the current work, then sends$/,
			"Stops the current work, then sends",
		],
		[
			"leaves the work where the line takes pictures",
			true,
			/Enter steers: the agent reads it while it works$/,
			"Steer: the agent reads it while it works",
		],
	])("says Send now with a picture %s", async (_what, takes, note, name) => {
		Object.assign(invState, { takesPictures: takes });
		try {
			await open(true);
			await type("look at this");
			await attach(new File(["png"], "chart.png", { type: "image/png" }));

			expect(q("send-hint")?.textContent).toMatch(note);
			expect(await menu()).toContainEqual(expect.stringContaining(name));
		} finally {
			delete (invState as Record<string, unknown>).takesPictures;
		}
	});

	it("wraps an entry of Send's menu that is too long for one line", async () => {
		await open(true);
		await type("check the pool");
		await menu();

		const label = [...document.body.querySelectorAll('[role="menuitem"] span')]
			.filter(
				(e) => e.textContent === "Steer: the agent reads it while it works",
			)
			.at(-1);
		expect(label?.classList.contains("break-words")).toBe(true);
		expect(label?.classList.contains("truncate")).toBe(false);
	});

	it("says Send now stops the work where the turn takes no message", async () => {
		await open(false);
		await type("check the pool");

		expect(q("send-hint")?.textContent).toMatch(
			/Enter stops the current work, then sends$/,
		);
	});

	it.each([
		["text", "check the pool", true, false, true],
		["a slash command", "/review", true, false, true],
		["a message with a file", "read this", true, true, undefined],
		[
			"text on a turn that takes none",
			"check the pool",
			false,
			false,
			undefined,
		],
	])(
		"tells the server to keep the work, or not, for %s",
		async (_what, text, takesNow, file, keepWork) => {
			await open(takesNow);
			await type(text);
			if (file) await attach();

			await sendNow();

			expect(sentNow()).toEqual([[text, "now", keepWork]]);
		},
	);
});

describe("a message the agent went on after", () => {
	const sent = (over: object) =>
		({
			...said(2, "alpha"),
			messageId: "m-1",
			origin: { kind: "person" },
			midTurn: true,
			wentOn: true,
			...over,
		}) as unknown as CanonicalEvent;
	/** The message's own row, on a finished turn of the real conversation. */
	async function open(over: object = {}) {
		h.realTranscript = true;
		invState.isActive = false;
		invState.thread = { ...base, status: "completed" as never };
		invState.events = [said(1, "Read the retry code"), sent(over)];
		await render();
		const row = [
			...document.body.querySelectorAll<HTMLElement>(
				'[data-testid="transcript-operator"]',
			),
		].find((r) => r.textContent?.includes("alpha"));
		if (!row) throw new Error("no such message");
		return row;
	}
	/** The message's menu, once it has drawn its Copy entry. */
	async function menu(row: HTMLElement) {
		await act(async () => {
			row.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		await vi.waitFor(() =>
			expect(q("menu-copy")?.textContent).toContain("Copy"),
		);
		return q("menu-sendAgain");
	}
	const press = async (el: HTMLElement | null) => {
		if (!el) throw new Error("no Send again in the menu");
		await act(async () => el.click());
	};

	it("says nothing about the agent having gone on", async () => {
		const row = await open();

		expect(row.textContent).not.toContain("gone on");
	});

	it("is sent again from its menu", async () => {
		const row = await open();

		const entry = await menu(row);
		expect(entry?.textContent).toContain("Send again");
		await press(entry);

		expect(h.again.mock.calls.map((c) => c[0])).toEqual([
			{ id: "inv-1", messageId: "m-1" },
		]);
	});

	it.each([
		[
			"offers no Send again once the line says it was sent again",
			["m-1"],
			null,
		],
		[
			"still offers Send again when the line names another message",
			["m-9"],
			"Send again",
		],
	])("%s", async (_name, sentAgain, words) => {
		invState.sentAgain = sentAgain;
		try {
			const row = await open();

			expect((await menu(row))?.textContent ?? null).toBe(words);
		} finally {
			invState.sentAgain = undefined;
		}
	});

	it.each<[string, object]>([
		["a message the agent read", { wentOn: undefined }],
		["an ordinary message", { wentOn: undefined, midTurn: undefined }],
		[
			"an app's message",
			{ origin: { kind: "app", id: "app-1", name: "Deploy bot" } },
		],
	])("offers no Send again on %s", async (_what, over) => {
		const row = await open(over);

		expect(await menu(row)).toBeNull();
	});

	// It draws under its sender's name, not as one of the person's rows.
	it("offers no Send again on another thread's message", async () => {
		h.realTranscript = true;
		invState.isActive = false;
		invState.thread = { ...base, status: "completed" as never };
		invState.events = [
			said(1, "Read the retry code"),
			sent({
				origin: {
					kind: "thread",
					id: "t-9",
					name: "Helper",
					link: "/threads/t-9",
				},
			}),
		];
		await render();
		const row = document.body.querySelector<HTMLElement>(
			'[data-testid="tree-message"][data-direction="received"]',
		);
		expect(row?.textContent).toContain("Helper");
		expect(row?.textContent).toContain("alpha");

		await act(async () => {
			row?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
			await vi.dynamicImportSettled();
		});

		expect(document.body.textContent).not.toContain("Send again");
	});

	it("offers no Send again on a device that may only view", async () => {
		h.operates = false;
		const row = await open();

		expect(await menu(row)).toBeNull();
	});

	it("says Not sent again, with the reason, when a second press is refused", async () => {
		const why = "This message was already sent again or dismissed";
		h.again.mockImplementation(
			(_vars: unknown, options: { onError: (e: unknown) => void }) =>
				options.onError(new Error(why)),
		);
		const row = await open();
		const screen = feedbackScreen();

		await press(await menu(row));

		expect(screen.shown()).toBe(`Not sent again: ${why}`);
	});
});

describe("a message on its way from the line to the conversation", () => {
	const WORDS = "move me";
	const waiting = {
		key: "m-7",
		messageId: "m-7",
		text: WORDS,
		attachments: [],
	};
	const given = {
		messageId: "m-7",
		text: WORDS,
		attachments: [],
		kind: "person",
		why: "Not read yet",
		handedAt: "2026-10-11T16:01:00.000Z",
	};
	const event = (seq: number, text: string, messageId: string) =>
		({
			kind: "operator_message",
			runId: "run-1",
			branchId: "run",
			path: [],
			seq,
			ts: "2026-11-26T05:00:00.000Z",
			text,
			mode: "queue",
			origin: { kind: "person" },
			messageId,
			// As a message the running turn took is recorded.
			...(messageId === "m-7" ? { mode: "now", midTurn: true } : {}),
			delivered: true,
		}) as unknown as CanonicalEvent;
	const before = [event(1, "Read the retry code", "m-1")];
	const after = [...before, event(2, WORDS, "m-7")];

	const listed = { queued: [waiting], lineAt: 1 };
	const unlisted = { queued: [], lineAt: 2 };
	const arrived = { events: after };
	const where = () =>
		[...document.body.querySelectorAll("p")]
			.filter((p) => p.textContent === WORDS)
			.map(
				(p) =>
					p
						.closest(
							'[data-testid="waiting-row"], [data-testid="handed-row"], [data-testid="transcript-operator"]',
						)
						?.getAttribute("data-testid") ?? "elsewhere",
			);
	const step = async (state: object) => {
		Object.assign(invState, state);
		await render();
	};
	const reset = () =>
		Object.assign(invState, {
			events: [],
			queued: [],
			handed: [],
			lineAt: 0,
		});

	it.each<[string, object[]]>([
		["the line drops it before the conversation has it", [unlisted, arrived]],
		[
			"the conversation has it while the line still lists it",
			[arrived, unlisted],
		],
		["both say so at once", [{ ...unlisted, ...arrived }]],
		[
			"the agent is given it, then the conversation has it",
			[{ ...unlisted, handed: [given] }, arrived, { handed: [] }],
		],
		[
			"the line drops it, then lists it as given, then the conversation has it",
			[unlisted, { handed: [given] }, arrived, { handed: [] }],
		],
	])("shows it once, on every draw, when %s", async (_order, steps) => {
		h.realTranscript = true;
		const seen: number[] = [];
		const watch = new MutationObserver(() => seen.push(where().length));
		try {
			await step({ ...listed, events: before, handed: [] });
			expect(where()).toEqual(["waiting-row"]);
			watch.observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true,
			});

			for (const next of steps) await step(next);
			await act(async () => {});

			expect([...new Set(seen)]).toEqual([1]);
			expect(where()).toEqual(["transcript-operator"]);
		} finally {
			watch.disconnect();
			reset();
		}
	});

	it("goes after 10 seconds when it left the line and never arrived", async () => {
		h.realTranscript = true;
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			await step({ ...listed, events: before });
			await step(unlisted);

			await act(async () => vi.advanceTimersByTimeAsync(9000));
			expect(where()).toEqual(["waiting-row"]);

			await act(async () => vi.advanceTimersByTimeAsync(1500));
			expect(where()).toEqual([]);
		} finally {
			vi.useRealTimers();
			reset();
		}
	});
});

describe("the message box beside waiting messages", () => {
	const rows = (n: number) =>
		Array.from({ length: n }, (_, i) => ({
			key: `m${i}`,
			messageId: `m${i}`,
			text: `waiting ${i}`,
			attachments: [],
		}));
	/** Every element of the box, by tag and test id. */
	const shape = () =>
		Array.from(
			q("thread-composer")?.querySelectorAll("*") ?? [],
			(e) => `${e.tagName} ${e.getAttribute("data-testid") ?? ""}`,
		);
	const stop = {
		by: { kind: "person" },
		cause: "stop",
		since: "2026-10-11T16:05:00.000Z",
	};

	it("holds the same elements with none, one and five waiting, held or not", async () => {
		const drawn: string[][] = [];
		const counts: number[] = [];
		try {
			// In this order no row leaves the line, so none is kept past its case.
			for (const [n, linePaused] of [
				[0, null],
				[1, null],
				[1, stop],
				[5, stop],
				[5, null],
			] as const) {
				Object.assign(invState, { queued: rows(n), linePaused });
				await render();
				drawn.push(shape());
				counts.push(
					document.body.querySelectorAll('[data-testid="waiting-row"]').length,
				);
			}
			expect(counts).toEqual([0, 1, 1, 3, 3]);
			expect(drawn[0]).toContain("DIV composer-input");
			expect(drawn.slice(1)).toEqual([drawn[0], drawn[0], drawn[0], drawn[0]]);
		} finally {
			Object.assign(invState, { queued: [] });
			delete (invState as Record<string, unknown>).linePaused;
		}
	});

	it.each<[string, number, object | null, string | undefined]>([
		["two wait", 2, null, "2 messages wait"],
		["one waits", 1, null, "1 message waits"],
		["a Stop holds two", 2, stop, "Stopped, 2 messages wait"],
		["none waits", 0, null, undefined],
	])(
		"names the way back to the end when %s",
		async (_when, n, linePaused, words) => {
			try {
				Object.assign(invState, { queued: rows(n), linePaused });
				await render();

				expect(h.waits).toBe(words);
			} finally {
				Object.assign(invState, { queued: [] });
				delete (invState as Record<string, unknown>).linePaused;
			}
		},
	);

	it("drops a message removed here from the count at once", async () => {
		try {
			Object.assign(invState, { queued: rows(2), lineAt: 1 });
			await render();
			expect(h.waits).toBe("2 messages wait");

			await act(async () => q("queued-remove")?.click());

			// The line this page holds still lists both.
			expect(invState.queued).toHaveLength(2);
			expect(h.waits).toBe("1 message waits");
		} finally {
			Object.assign(invState, { queued: [], lineAt: 0 });
		}
	});

	it("drops a message the conversation says was removed from the count", async () => {
		try {
			Object.assign(invState, { queued: rows(2), lineAt: 1 });
			await render();
			Object.assign(invState, {
				events: [
					{
						kind: "message_withdrawn",
						runId: "run-1",
						branchId: "run",
						path: [],
						seq: 1,
						ts: "2026-11-26T05:00:00.000Z",
						messageId: "m0",
					},
				],
			});
			await render();

			expect(h.waits).toBe("1 message waits");
		} finally {
			Object.assign(invState, { queued: [], lineAt: 0, events: [] });
		}
	});
});

describe("a message on its way into the running turn", () => {
	const sending = {
		id: "p-1",
		messageId: "m-9",
		mode: "now",
		text: "check the pool",
		at: "2026-10-11T16:01:00.000Z",
		attachments: [],
	};
	const lines = () =>
		Array.from(
			document.body.querySelectorAll('[data-testid="steer-line"]'),
			(e) => e.textContent?.split(" · ")[0],
		);

	it("says Sending until the server lists it, then Steering", async () => {
		try {
			Object.assign(invState, { pending: [sending] });
			await render();
			expect(lines()).toEqual(["Sending"]);

			Object.assign(invState, {
				handed: [
					{
						messageId: "m-9",
						text: "check the pool",
						attachments: [],
						kind: "person",
						why: "Sent, not read yet",
						handedAt: "2026-10-11T16:01:00.000Z",
					},
				],
			});
			await render();
			expect(lines()).toEqual(["Steering"]);
		} finally {
			Object.assign(invState, { pending: [], handed: [] });
		}
	});
});

it("names the same thread as the stopper in the header's reason and the end line", async () => {
	const completedAt = "2026-10-11T16:10:00.000Z";
	finished({ status: "cancelled", startedAt: null, completedAt });
	h.status = {
		status: "stopped",
		stoppedBy: { by: "thread", id: "t-2", title: "Fix the flaky test" },
	};
	h.realTranscript = true;
	invState.events = [said(1, "first")];
	await render();
	const words = "Stopped by another thread, Fix the flaky test";
	expect(q("status-label")?.querySelector(".sr-only")?.textContent).toBe(
		`, ${words}`,
	);
	expect(q("transcript-end")?.textContent).toBe(
		`${words} at ${formatClock(completedAt)}.`,
	);
});
