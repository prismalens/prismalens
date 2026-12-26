// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, ThreadContext } from "@prismalens/contracts";
import { FIRST_MESSAGE_LOST } from "@prismalens/contracts";
import { act, type ReactNode, useContext } from "react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type { SendInterceptor } from "@/lib/composer-send";
import { renderWithApp } from "@/test/render";
import type { ThreadPanelProps } from "./panel/ThreadPanel";
import { SendTurn } from "./send-turn";
import { ThreadPage } from "./ThreadPage";

/** What a child of the page reads from the SendTurn context. */
const sendTurnProbe = vi.hoisted(() => ({
	send: null as null | ((text: string) => Promise<unknown>),
}));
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
	useScheduledItems: () => ({
		items: [],
		stopped: h.stopped,
		resume: { mutate: h.resume, isPending: false, error: null },
	}),
	useThreadCommands: () => ({ list: { data: undefined, isError: false } }),
}));

function SendTurnProbe() {
	sendTurnProbe.send = useContext(SendTurn);
	return null;
}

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
	vi.fn().mockResolvedValue({ investigationId: "inv-fork" }),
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
	investigation: {
		id: "inv-1",
		title: "Thread Investigation",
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

vi.mock("@/components/investigation/useInvestigationRun", () => ({
	useInvestigationRun: () => ({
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

vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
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
	useResumeInvestigation: () => ({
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

vi.mock("@/components/investigation/Transcript", () => ({
	Transcript: (props: {
		edit?: { send: (seq: number, text: string) => void };
		tail?: ReactNode;
	}) => {
		rewindState.edit = props.edit ?? null;
		return (
			<div data-testid="transcript">
				<SendTurnProbe />
				{props.tail}
			</div>
		);
	},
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
vi.mock("@/components/investigation/transcript/ChildCards", () => ({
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

const base = { ...invState.investigation };
const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeAll(async () => {
	await import("./Composer");
});

beforeEach(() => {
	localStorage.clear();
	h.operates = true;
	h.stopped = 0;
	h.resume.mockClear();
	for (const key of ["retrySends", "resends", "events"] as const)
		delete (invState as Record<string, unknown>)[key];
	invState.events = [];
	invState.unsure = [];
});

/** A thread at rest with a held line, its last turn ended as `over` says. */
async function rest(
	over: object,
	resumable = false,
	queued: object[] = [
		{ key: "m1", messageId: "m1", text: "Then the logs", attachments: [] },
	],
	cause = over === stopped ? "stop" : "failed_run",
) {
	Object.assign(invState, {
		isActive: false,
		ended: true,
		resumable,
		linePaused: {
			by: { kind: "person" },
			cause,
			since: "2026-10-11T16:05:00.000Z",
		},
		queued,
		investigation: { ...base, ...over },
	});
	// The header's own reads are not under test.
	const app = await renderWithApp(<ThreadPage id="inv-1" />);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	app.acknowledgeUnmocked();
}

const failed = { status: "failed", error: "Rate limited (429)", cut: null };
const cutTurn = {
	status: "failed",
	error: "PrismaLens stopped during this turn.",
	cut: { turnId: "turn-1", cause: "restart" },
};
const stopped = { status: "cancelled" };

describe("Continue over held messages on the thread page", () => {
	it.each<[string, object, boolean]>([
		["a stopped thread", stopped, false],
		[
			"a failed turn that can't be retried",
			{ ...failed, error: FIRST_MESSAGE_LOST },
			false,
		],
		["a cut turn", cutTurn, true],
	])("is offered on %s", async (_name, over, resumable) => {
		await rest(over, resumable);
		expect(q("line-continue")?.textContent).toBe("Continue (1)");
	});

	it("is not shown while the only message is one the Stop does not hold", async () => {
		const [text, attachments] = ["Answer the message above.", []];
		await rest(stopped, false, [
			{ key: "m1", messageId: "m1", text, attachments, passesHold: true },
		]);
		expect(q("waiting-row")?.textContent).toContain(text);
		expect(q("line-held")).toBeNull();
	});

	it("sends when the hold on screen began", async () => {
		await rest(stopped);
		await act(async () => q("line-continue")?.click());
		expect(h.resume.mock.calls.map((c) => c[0])).toEqual([
			{ since: "2026-10-11T16:05:00.000Z" },
		]);
	});

	it("is not offered on a device that may not operate", async () => {
		h.operates = false;
		await rest(stopped);
		expect(q("line-held")?.textContent).toBe("You stopped the thread");
		expect(q("line-continue")).toBeNull();
	});
});

/** Whether the list ends the conversation, and so comes before `below`. */
const endsConversation = (list: string, below: string) => {
	const item = q(list);
	const under = q(below);
	if (!item || !under) throw new Error(`missing ${item ? below : list}`);
	return [
		q("transcript")?.contains(item) ?? false,
		!!(item.compareDocumentPosition(under) & Node.DOCUMENT_POSITION_FOLLOWING),
	];
};

describe("where the waiting messages stand", () => {
	afterEach(() => {
		slotState.slots.dock = null;
	});

	// The slot stands in for the boxes it holds: a question, or a usage limit.
	it.each(["ask-dock", "usage-limit"])(
		"ends the conversation, above the box in the page's slot (%s)",
		async (box) => {
			slotState.slots.dock = <div data-testid={box} />;
			await rest(stopped);
			expect(endsConversation("waiting-list", box)).toEqual([true, true]);
		},
	);

	it("ends the conversation, above a failed run's notice", async () => {
		await rest(failed, true);
		expect(endsConversation("waiting-list", "failed-dock-retry")).toEqual([
			true,
			true,
		]);
	});
});

describe("the one next step on a failed run", () => {
	const waits = (n: number) =>
		Array.from({ length: n }, (_, i) => ({
			key: `m${i}`,
			messageId: `m${i}`,
			text: `waiting ${i}`,
			attachments: [],
		}));
	const step = () => [
		q("failed-dock-retry")?.textContent ?? null,
		q("failed-dock-retry")?.getAttribute("title") ?? null,
	];
	const hold = () => [
		q("line-held")?.textContent ?? null,
		q("line-continue")?.textContent ?? null,
	];

	it.each([
		["again", 0, "Retry", 'Sends "Try that again."'],
		["again", 1, "Retry", 'Sends "Try that again", then the one that waits'],
		["again", 3, "Retry", 'Sends "Try that again", then the 3 that wait'],
		["unread", 0, "Send it again", "Sends the message below again"],
		[
			"unread",
			1,
			"Send it again",
			"Sends the message below again, then the one that waits",
		],
		[
			"unread",
			3,
			"Send it again",
			"Sends the message below again, then the 3 that wait",
		],
		["waiting", 1, "Send the waiting message", "Starts a turn with it"],
		[
			"waiting",
			3,
			"Send the 3 waiting messages",
			"Sends them on, one turn each",
		],
	])(
		"says what it sends (%s, %i waiting), with no heading or Continue beside it",
		async (sends, n, label, hint) => {
			if (sends !== "again") Object.assign(invState, { retrySends: sends });
			await rest(failed, true, waits(n));

			expect(step()).toEqual([label, hint]);
			expect(hold()).toEqual([null, null]);
		},
	);

	it("is left to Continue when a Stop holds the line and only waiting messages would go", async () => {
		Object.assign(invState, { retrySends: "waiting" });
		await rest(failed, true, waits(2), "stop");

		expect(q("failed-dock-head")).not.toBeNull();
		expect(step()).toEqual([null, null]);
		expect(hold()).toEqual(["You stopped the thread", "Continue (2)"]);
	});

	it("leaves the heading and Continue where the run can't be retried", async () => {
		await rest({ ...failed, error: FIRST_MESSAGE_LOST }, false, waits(2));

		expect(step()).toEqual([null, null]);
		expect(hold()).toEqual(["The last run failed", "Continue (2)"]);
	});
});

describe("the message the failed run's button sends again", () => {
	const given = (messageId: string, text: string) => ({
		messageId,
		text,
		attachments: [],
		why: "May not have been read: the turn ended without a sign it was read",
		handedAt: "2026-10-11T16:01:00.000Z",
	});
	const rows = () =>
		[...document.body.querySelectorAll('[data-testid="unsure-row"]')].map(
			(r) => [
				r.querySelector('[data-testid="unsure-text"]')?.textContent,
				[...r.querySelectorAll("button")]
					.map((b) => b.getAttribute("data-testid"))
					.filter((id) => id !== "unsure-text"),
			],
		);
	it("is shown once above the strip, with no buttons, when the line doesn't list it as unread", async () => {
		Object.assign(invState, {
			retrySends: "unread",
			resends: given("m-1", "check the pool"),
		});
		await rest(failed, true, []);

		expect(rows()).toEqual([["check the pool", []]]);
		expect(endsConversation("unsure-list", "failed-dock-retry")).toEqual([
			true,
			true,
		]);
	});

	it("keeps only Dismiss on its unread row, and other unread rows keep both", async () => {
		Object.assign(invState, {
			retrySends: "unread",
			resends: given("m-1", "check the pool"),
			unsure: [given("m-0", "an older one"), given("m-1", "check the pool")],
		});
		await rest(failed, true, []);

		expect(rows()).toEqual([
			["an older one", ["unsure-sendAgain", "unsure-dismiss"]],
			["check the pool", ["unsure-dismiss"]],
		]);
		expect(endsConversation("unsure-list", "failed-dock-retry")).toEqual([
			true,
			true,
		]);
	});

	it("is the first message that never reached the agent, saying so", async () => {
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
		await rest({ ...failed, kind: "chat" }, true, []);

		expect(rows()).toEqual([["Read the retry code", []]]);
		expect(q("unsure-why")?.textContent).toBe("The agent never got this");
		expect(endsConversation("unsure-list", "failed-dock-retry")).toEqual([
			true,
			true,
		]);
	});

	it("is not shown when Retry sends something else", async () => {
		Object.assign(invState, { resends: given("m-1", "check the pool") });
		await rest(failed, true, []);

		expect(rows()).toEqual([]);
	});
});
