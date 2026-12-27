// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One message is drawn once on the thread page, in the one place its state gives it. */
import type { CanonicalEvent, ThreadContext } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendInterceptor } from "@/lib/composer-send";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import type { ThreadPanelProps } from "./panel/ThreadPanel";
import { ThreadPage } from "./ThreadPage";

/** The page's transcript edit and its rewind dialog's handback, as the page wired them. */
const rewindState = vi.hoisted(() => ({
	edit: null as null | { send: (seq: number, text: string) => void },
	onKept: null as null | ((kept: { text: string; why: string }) => void),
}));

const threadStatuses = vi.hoisted(() => ({
	data: undefined as
		| { statuses: Record<string, { status: string; settledAt?: string }> }
		| undefined,
}));
vi.mock("./Composer", () => ({
	Composer: (props: { dock?: ReactNode }) => (
		<div data-testid="composer">{props.dock}</div>
	),
}));

const h = vi.hoisted(() => ({ operates: true, stopped: 0, resume: vi.fn() }));

vi.mock("@/lib/api/hooks/use-scheduled-orpc", () => ({
	useThreadJobs: () => ({ list: { data: undefined, isError: false } }),
	useScheduledItems: () => ({
		items: [],
		stopped: h.stopped,
		resume: { mutate: h.resume, isPending: false, error: null },
	}),
	useThreadCommands: () => ({ list: { data: undefined, isError: false } }),
}));

const slotState = vi.hoisted(() => ({
	slots: {
		dock: null as ReactNode,
		composerFooter: null as ReactNode,
		banner: null as ReactNode,
		interceptors: [] as SendInterceptor[],
	},
}));

// The header's parent crumb reads the thread tree, outside what these tests cover.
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
/** The URL's search, the thread's context and the panel's tabs as the page holds them. */
const panelState = vi.hoisted(() => ({
	search: {} as Record<string, unknown>,
	context: undefined as ThreadContext | undefined,
	tabs: [] as string[],
	tab: null as string | null,
}));
const invState = vi.hoisted(() => ({
	thread: {
		id: "inv-1",
		title: "Thread Thread",
		status: "running" as const,
		kind: "chat",
		harness: "mock-harness",
		model: "base-model",
		effort: null,
		accessLevel: "auto-edits",
		startedAt: "2026-10-11T16:00:00.000Z",
		completedAt: null,
		error: null,
		stopRequested: false,
		lastTurnOutcome: null,
		endReason: null,
		workspace: { layout: "single", cwd: "/app", repos: [] } as {
			layout: "single" | "folder" | "unmapped";
			cwd: string;
			repos: never[];
		} | null,
	},
	isLoading: false,
	error: null,
	refetch: vi.fn(),
	isActive: true,
	stopRequested: false,
	events: [] as CanonicalEvent[],
	pending: [],
	queued: [],
	handed: [],
	unsure: [],
	lineAt: 0,
	steps: [],
	asks: [],
	ended: false,
	resumable: false,
	continuable: false,
	resumeBlockedReason: null as string | null,
	stop: vi.fn(),
}));

vi.mock("@/components/thread/useThreadRun", () => ({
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
				id: "mock-harness",
				label: "Agent",
				checked: { outcome: "answers-acp" },
			},
			{ id: "codex", label: "Codex", checked: { outcome: "answers-acp" } },
		],
		effective: undefined,
		model: "base-model",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	modelName: (_h: unknown, m: string) => m,
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));

// 3d891b694: the header reads who answered from the answer calls.
vi.mock("@/lib/api/hooks/use-previews-orpc", () => ({
	usePreview: () => true,
}));

vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useAnsweredHere: () => [],
	useSendMessageAgain: () => ({ mutate: vi.fn(), isPending: false }),
	useDismissMessage: () => ({ mutate: vi.fn(), isPending: false }),
	useEditQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useWithdrawQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useRestoreQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useSendQueuedNow: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useAnswerAsk: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useResumeThread: () => ({
		mutate: vi.fn(),
		isPending: false,
	}),
	useHandoffPreview: (_id: string, harness: string | undefined) => ({
		data: harness
			? { route: "handoff", carried: "2 messages", preflight: null }
			: undefined,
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
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true, operates: h.operates }),
}));

vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useRepository: () => ({ data: null }),
}));

// The header reads a run's thread by its run (#1101).

vi.mock("@/components/shell/ThreadMenu", () => ({ ThreadMenu: () => null }));

// The attention lane's hooks and bell call the API; this file tests sending only.
vi.mock("@/lib/attention/use-attention", () => ({
	useOpeningRead: () => ({ data: undefined, isFetched: false }),
	useReadAdvance: vi.fn(),
	useTabVisible: () => true,
}));
// 2e87e72c3: the header ⋯ reads the follow state at every width.
vi.mock("./BrowserMark", () => ({ BrowserMark: () => null }));
vi.mock("@/components/attention/FollowButton", () => ({
	FollowButton: () => null,
}));
// The follow hook lives apart from its button, which loads after the first content.
vi.mock("@/components/attention/thread-follow", () => ({
	useThreadFollow: () => ({ follow: null, choose: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: { canEdit: false } }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadBatch: () => ({
		count: { mutateAsync: vi.fn(async () => ({ threads: 0 })) },
		apply: { mutateAsync: vi.fn() },
		undo: { mutateAsync: vi.fn() },
	}),
	useVisitThread: vi.fn(),
	useFeedRow: () => undefined,
	useThreadAskState: () => ({ asks: new Map() }),
	useThreadStatuses: () => threadStatuses,
	useSettleThread: () => ({ mutate: vi.fn() }),
	useForkThread: () => ({ mutateAsync: forkThread }),
	useThreadRoots: () => ({ data: undefined, error: null, isFetching: false }),
	useThreadRootActions: () => ({}),
}));
vi.mock("./aside", () => ({
	AsideHost: () => null,
	askAside: vi.fn(),
	btwQuestion: () => null,
	onPrimeAside: () => () => {},
}));

vi.mock("@/lib/api/hooks/use-thread-tree-orpc", () => ({
	useThreadLinks: () => ({ data: undefined }),
	useLinksFollowSubagents: () => undefined,
	useRevokeTreeAllowance: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-thread-context-orpc", () => ({
	useThreadContext: () => ({ data: panelState.context, isLoading: false }),
}));

vi.mock("@/lib/api/hooks/use-thread-pull-requests", () => ({
	useWatchPullRequest: () => ({ wants: () => undefined, set: vi.fn() }),
	usePanelPullRequests: () => ({ data: undefined, watch: () => undefined }),
}));

vi.mock("@/hooks/use-page-title", () => ({
	usePageTitle: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => children,
	useSearch: () => panelState.search,
	useLocation: () => null,
	useNavigate: () => navigate,
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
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

vi.mock("@/components/shell/PanelShell", () => ({
	RightPanel: ({ children }: { children: ReactNode }) => children,
	// The page reads the panel's Widen state since the diff-and-panes climb fix.
	useRightPanelWidth: () => ({ can: false, wide: false, setWide: () => {} }),
}));

vi.mock("./panel/ThreadPanel", () => ({
	ThreadPanel: ({ panel, body }: ThreadPanelProps) => {
		const tab = panel.view.tabs.find((t) => t.id === panel.view.active);
		panelState.tabs = panel.view.tabs.map((t) => t.type);
		panelState.tab = tab?.type ?? null;
		return <div data-testid="thread-panel">{tab && body(tab)}</div>;
	},
}));

vi.mock("./panel/use-thread-panes", () => ({
	useThreadPanes: () => ({ tools: [], open: () => {} }),
}));

vi.mock("./panel/KindTab", () => ({
	KindTab: () => null,
}));

vi.mock("@/components/schedules/schedule-templates", () => ({
	AddScheduleFromThread: () => null,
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

const base = { ...invState.thread };
const TEXT = "check the pool";
/** Every element that can hold a message on the page. */
const PLACES = [
	"waiting-row",
	"handed-row",
	"unsure-row",
	"transcript-operator",
	"transcript-inbound",
	"tree-message",
];

beforeAll(async () => {
	await import("./Composer");
});

beforeEach(() => {
	localStorage.clear();
	for (const key of ["retrySends", "resends", "linePaused"] as const)
		delete (invState as Record<string, unknown>)[key];
	Object.assign(invState, { events: [], queued: [], handed: [], unsure: [] });
});

const event = (seq: number, over: object) =>
	({
		runId: "run-1",
		branchId: "main",
		path: [],
		seq,
		ts: `2026-11-12T00:00:0${seq}Z`,
		...over,
	}) as unknown as CanonicalEvent;

type Source = "thread" | "child" | "schedule" | "pr";
const PEER = "cccccccc-0000-4000-8000-000000000003";

/** What is stored as a message arrives: its arrival, and another thread's card as well. */
const arrived = (
	source: Source,
	messageId = "m-1",
	seq = 1,
	state: "waiting" | "failed" = "waiting",
) => [
	event(seq, {
		kind: "message_inbound",
		messageId,
		source,
		state,
		arrivedAt: `2026-11-12T00:00:0${seq}Z`,
		text: TEXT,
		line: state === "failed" ? "Not delivered" : "Waiting",
		...(state === "failed" ? { cause: "refused" } : {}),
		...(source === "thread" || source === "child"
			? { from: { id: PEER, name: "Alpha", link: `/threads/${PEER}` } }
			: {}),
	}),
	...(source === "thread" || source === "child"
		? [
				event(seq + 1, {
					kind: "thread_message",
					direction: "received",
					mode: "queue",
					messageId,
					peerId: PEER,
					peerTitle: "Alpha",
					peerLink: `/threads/${PEER}`,
					text: TEXT,
				}),
			]
		: []),
];

/** The message as the stored line lists it, wherever it lists it. */
const listed = (source: Source, messageId = "m-1") => ({
	key: messageId,
	messageId,
	text: TEXT,
	attachments: [],
	quotes: [],
	references: [],
	kind: source,
	from: source === "schedule" ? "nightly" : "Alpha",
	why: "Waiting",
	handedAt: "2026-11-12T00:00:05Z",
});

/** Draws the page and says which places hold the message, and how often its words show. */
async function drawn(state: object, thread: object = {}) {
	Object.assign(invState, {
		...state,
		thread: { ...base, ...thread },
	});
	const app = await renderWithApp(<ThreadPage id="inv-1" />);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	app.acknowledgeUnmocked();
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const places = [
		...document.body.querySelectorAll<HTMLElement>(
			PLACES.map((id) => `[data-testid="${id}"]`).join(","),
		),
	]
		.filter((el) => el.textContent?.includes(TEXT))
		.map((el) => el.dataset.testid);
	const times = (document.body.textContent?.split(TEXT).length ?? 1) - 1;
	return { places, times };
}

const failedRun = { status: "failed", error: "Rate limited (429)", cut: null };
const atRest = { isActive: false, ended: true };

describe("another thread's message", () => {
	it.each<[string, string, object, object]>([
		["waits in the line", "waiting-row", { queued: [listed("thread")] }, {}],
		[
			"is handed over, not read",
			"handed-row",
			{ handed: [listed("thread")] },
			{},
		],
		[
			"may not have been read",
			"unsure-row",
			{ ...atRest, unsure: [listed("thread")] },
			{ status: "completed" },
		],
		[
			"is what a failed turn sends again",
			"unsure-row",
			{
				...atRest,
				resumable: true,
				retrySends: "unread",
				resends: listed("thread"),
			},
			failedRun,
		],
		["waits with no line to list it", "transcript-inbound", {}, {}],
	])("is drawn once when it %s", async (_state, place, state, over) => {
		expect(await drawn({ events: arrived("thread"), ...state }, over)).toEqual({
			places: [place],
			times: 1,
		});
	});

	it("is drawn once, on its arrival row, when it was not delivered", async () => {
		expect(
			await drawn({ events: arrived("thread", "m-1", 1, "failed") }),
		).toEqual({ places: ["transcript-inbound"], times: 1 });
	});
});

describe.each<Source>(["child", "schedule", "pr"])("a %s message", (source) => {
	it("is drawn once, in its waiting row, while it waits in the line", async () => {
		expect(
			await drawn({ events: arrived(source), queued: [listed(source)] }),
		).toEqual({ places: ["waiting-row"], times: 1 });
	});
});

it("draws two messages with the same words as two waiting rows", async () => {
	expect(
		await drawn({
			events: [...arrived("thread", "m-1", 1), ...arrived("thread", "m-2", 3)],
			queued: [listed("thread", "m-1"), listed("thread", "m-2")],
		}),
	).toEqual({ places: ["waiting-row", "waiting-row"], times: 2 });
});

it("draws a refused first message once, on the row the button sends again", async () => {
	const refused = event(1, {
		kind: "operator_message",
		text: TEXT,
		mode: "queue",
		delivered: false,
		origin: { kind: "person" },
	});

	expect(
		await drawn(
			{ ...atRest, resumable: true, events: [refused] },
			{ ...failedRun, kind: "chat" },
		),
	).toEqual({ places: ["unsure-row"], times: 1 });
});
