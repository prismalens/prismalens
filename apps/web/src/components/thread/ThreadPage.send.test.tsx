// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	ComposerScope,
	Quote,
	ReferenceRef,
	SettledInfo,
} from "@prismalens/wire";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type { SendEnvelope, SendInterceptor } from "@/lib/composer-send";
import { formatDate } from "@/lib/format-time";
import { terminalStore } from "@/lib/terminal/store";
import type { AttachmentView } from "@/lib/thread-events";
import { feedbackScreen } from "@/test/feedback-screen";
import type { ComposerReply } from "./Composer";
import type { ThreadPanelProps } from "./panel/ThreadPanel";
import { agentRequest, SendTurn } from "./send-turn";
import { ThreadPage } from "./ThreadPage";

/** What a child of the page reads from the SendTurn context. */
const sendTurnProbe = vi.hoisted(() => ({
	send: null as null | ((text: string) => Promise<unknown>),
}));
let capturedProps: {
	onSend?: (
		env: SendEnvelope,
		now: boolean,
	) => Promise<ComposerReply> | ComposerReply;
	dock?: ReactNode;
	onChoice?: (next: {
		harnessId?: string;
		model?: string;
		effort?: string | null;
	}) => void;
	locked?: boolean;
	choice?: { model: string; effort: string | null };
	blockedReason?: string | null;
	placeholder?: string;
	sendLabel?: string;
	nextSession?: string | null;
	outside?: { id: number; kind: string; text?: string }[];
	notice?: string | null;
} = {};
/** The page's transcript edit and its rewind dialog's handback, as the page wired them. */
const rewindState = vi.hoisted(() => ({
	edit: null as null | { send: (seq: number, text: string) => void },
	onKept: null as null | ((kept: { text: string; why: string }) => void),
}));

const threadStatuses = vi.hoisted(() => ({
	data: undefined as
		| {
				statuses: Record<
					string,
					{ status: string; settledAt?: string; settled?: SettledInfo }
				>;
		  }
		| undefined,
	dataUpdatedAt: 0,
}));
const settleCall = vi.hoisted(() => vi.fn());
vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (
			env: SendEnvelope,
			now: boolean,
		) => Promise<ComposerReply> | ComposerReply;
		dock?: ReactNode;
		strip?: ReactNode;
		onChoice?: (next: {
			harnessId?: string;
			model?: string;
			effort?: string | null;
		}) => void;
		locked?: boolean;
		choice?: { model: string; effort: string | null };
		blockedReason?: string | null;
		placeholder?: string;
		sendLabel?: string;
		nextSession?: string | null;
		outside?: { id: number; kind: string; text?: string }[];
		notice?: string;
	}) => {
		capturedProps = {
			outside: props.outside ?? [],
			notice: props.notice ?? null,
			blockedReason: props.blockedReason ?? null,
			...(props.placeholder ? { placeholder: props.placeholder } : {}),
			...(props.sendLabel ? { sendLabel: props.sendLabel } : {}),
			onSend: props.onSend,
			dock: props.dock,
			...(props.onChoice ? { onChoice: props.onChoice } : {}),
			...(props.locked !== undefined ? { locked: props.locked } : {}),
			...(props.choice ? { choice: props.choice } : {}),
			nextSession: props.nextSession ?? null,
		};
		return <div data-testid="composer">{props.strip}</div>;
	},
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

// The box reads the thread's own routes; DetailsBox.test.tsx covers it.
vi.mock("./box/DetailsBox", () => ({ DetailsBox: () => null }));
// The card reads the computer's apps; no folder opens from these cases.
vi.mock("@/components/shared/use-folder-opener", () => ({
	useFolderOpener: () => undefined,
}));
vi.mock("./box/DetailsButton", () => ({ DetailsButton: () => null }));
// The header's parent crumb reads the thread tree, outside what these tests cover.
vi.mock("./over/OverLine", () => ({ OverLine: () => null }));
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
	tabs: [] as string[],
	tab: null as string | null,
}));
const invState = vi.hoisted(() => ({
	thread: {
		id: "inv-1",
		title: "Checkout thread",
		status: "running" as const,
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
const preview = vi.hoisted(() => ({ on: false }));
const said = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/hooks/use-allowances-orpc", () => ({
	useAllowances: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-previews-orpc", () => ({
	usePreview: () => preview.on,
}));
vi.mock("@/lib/feedback", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/feedback")>();
	return {
		...actual,
		// Heard, and still shown.
		confirmed: (c: Parameters<typeof actual.confirmed>[0]) => {
			said(c);
			actual.confirmed(c);
		},
	};
});

vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useAnsweredHere: () => [],
	useAnswerAsk: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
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
		mutateAsync: vi.fn(),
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
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useRestoreQueuedMessage: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useSendMessageAgain: () => ({ mutate: vi.fn(), isPending: false }),
	useSendQueuedNow: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
	}),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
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
	useThreadBatch: () => ({
		count: { mutateAsync: vi.fn(async () => ({ threads: 0 })) },
		apply: { mutateAsync: vi.fn() },
		undo: { mutateAsync: vi.fn() },
	}),
	useVisitThread: vi.fn(),
	useFeedRow: () => undefined,
	useThreadAskState: () => ({ asks: new Map() }),
	useThreadStatuses: () => threadStatuses,
	useSettleThread: () => ({ mutate: vi.fn(), mutateAsync: settleCall }),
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
}));
vi.mock("@/lib/api/hooks/use-thread-context-orpc", () => ({
	useThreadContext: () => ({ data: undefined, isLoading: false }),
}));

vi.mock("@/lib/api/hooks/use-thread-pull-requests", () => ({
	usePanelPullRequests: () => ({ data: undefined, watch: () => undefined }),
	useWatchPullRequest: () => ({ set: vi.fn(), wants: () => undefined }),
}));

vi.mock("@/hooks/use-page-title", () => ({
	usePageTitle: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: (p: {
		children: ReactNode;
		params?: { id?: string };
		"data-testid"?: string;
	}) => (
		<a href={`/threads/${p.params?.id}`} data-testid={p["data-testid"]}>
			{p.children}
		</a>
	),
	useSearch: () => panelState.search,
	useLocation: () => null,
	useNavigate: () => navigate,
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/components/thread/Transcript", () => ({
	Transcript: (props: {
		edit?: { send: (seq: number, text: string) => void };
		items?: { kind: string; text?: string }[];
		tail?: ReactNode;
	}) => {
		rewindState.edit = props.edit ?? null;
		return (
			<div data-testid="transcript">
				{props.items?.map((i) => i.kind === "divider" && i.text)}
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
vi.mock("@/components/thread/transcript/ChildCards", () => ({
	ParentBar: () => null,
}));

vi.mock("@/components/thread/RunDock", () => ({
	RunDock: () => <div data-testid="run-dock" />,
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

let container: HTMLDivElement;
let root: Root;

// The page loads its composer and Details panel after its first frame; warm both, or under
// load the panel's chunk outlasts a 1 s waitFor.
beforeAll(async () => {
	await import("./Composer");
	await import("./panel/ThreadPanel");
	await import("@/components/shared/OpenFolder");
});

beforeEach(() => {
	localStorage.clear();
	preview.on = false;
	said.mockClear();
	capturedProps = {};
	invState.events = [];
	rewindState.edit = null;
	rewindState.onKept = null;
	slotState.slots.interceptors = [];
	sendTurnProbe.send = null;
	sendMessage.mockClear();
	forkThread.mockClear();
	navigate.mockClear();
	panelState.search = {};
	panelState.tabs = [];
	panelState.tab = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

it("gives the terminal the thread's folder once its workspace exists, and none before", async () => {
	const { workspace } = invState.thread;
	invState.thread.workspace = null;
	await act(async () => root.render(<ThreadPage id="inv-1" />));
	expect(terminalStore.get().place).toEqual({ thread: "inv-1", soon: true });
	invState.thread.workspace = workspace;
	await act(async () => root.render(<ThreadPage key="again" id="inv-1" />));
	expect(terminalStore.get().place).toEqual({
		thread: "inv-1",
		folder: "/app",
	});
});

describe("ThreadPage send handling (#1024)", () => {
	const view: AttachmentView = {
		id: "att-view-1",
		name: "snapshot.png",
		mimeType: "image/png",
		size: 1024,
	};
	const quote: Quote = {
		source: {
			threadId: "11111111-1111-1111-1111-111111111111",
			kind: "transcript",
		},
		text: "quote line",
	};
	const reference: ReferenceRef = {
		kind: "file",
		id: "apps/web/src/index.ts",
		label: "index.ts",
	};
	const draftScope: ComposerScope =
		"thread:11111111-1111-1111-1111-111111111111";
	const text = "Investigate the failure";
	const envelope: SendEnvelope = {
		text,
		attachments: [view],
		quotes: [quote],
		references: [reference],
		draftScope,
		draftRev: 4,
		compact: true,
	};

	it("forwards every envelope field to sendMessage and resolves sent", async () => {
		await act(async () => {
			root.render(<ThreadPage id="inv-1" />);
		});

		const send = capturedProps.onSend;
		if (!send) throw new Error("ThreadPage did not mount the composer");
		const receipt = await send(envelope, true);

		expect(sendMessage).toHaveBeenCalledTimes(1);
		expect(sendMessage).toHaveBeenCalledWith(text, "now", {
			attachments: [view],
			fields: {
				quotes: [quote],
				references: [reference],
				draftScope,
				draftRev: 4,
				compact: true,
			},
		});
		expect(receipt).toEqual({ result: "sent" });
	});

	it("resolves result deferred and does not call sendMessage when an interceptor defers", async () => {
		const interceptor = vi.fn().mockResolvedValue({
			result: "deferred" as const,
		});
		slotState.slots.interceptors = [interceptor];

		await act(async () => {
			root.render(<ThreadPage id="inv-1" />);
		});

		const send = capturedProps.onSend;
		if (!send) throw new Error("ThreadPage did not mount the composer");
		const receipt = await send(envelope, true);

		expect(receipt).toEqual({ result: "deferred" });
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("clears a button's unsent message once the box sends the same words, not when the thread refuses them", async () => {
		const screen = feedbackScreen();
		await act(async () => {
			root.render(<ThreadPage id="inv-1" />);
		});
		const said = "Message not sent: Offline.";
		sendMessage.mockRejectedValueOnce(new Error("Offline."));
		await act(async () => {
			await agentRequest(sendTurnProbe.send)("Commit this");
		});
		expect(screen.standing()).toBe(said);
		const box = () =>
			act(async () => {
				await capturedProps.onSend?.(
					{ text: "Commit this", attachments: [], quotes: [], references: [] },
					false,
				);
			});
		sendMessage.mockResolvedValueOnce(false);
		await box();
		expect(screen.standing()).toBe(said);
		await box();
		expect(screen.standing()).toBeNull();
		expect(sendMessage.mock.calls.map(([words]) => words)).toEqual([
			"Commit this",
			"Commit this",
			"Commit this",
		]);
	});

	it("sends a generated chat instruction straight through, past a free-text question interceptor", async () => {
		const answered = vi.fn();
		const interceptor = vi.fn(async (env: SendEnvelope) => {
			answered(env.text);
			return { result: "sent" as const };
		});
		slotState.slots.interceptors = [interceptor];
		await act(async () => {
			root.render(<ThreadPage id="inv-1" />);
		});

		const sendTurn = sendTurnProbe.send;
		if (!sendTurn) throw new Error("no SendTurn context reached the child");
		const instruction = "Resolve the merge conflicts in src/a.ts.";
		await act(async () => {
			await sendTurn(instruction);
		});

		expect(sendMessage).toHaveBeenCalledTimes(1);
		expect(sendMessage).toHaveBeenCalledWith(instruction, "queue", {
			attachments: [],
			fields: {},
		});
		expect(interceptor).not.toHaveBeenCalled();
		expect(answered).not.toHaveBeenCalled();
	});

	describe("the next message's model and effort (#1024)", () => {
		afterEach(() => {
			invState.isActive = true;
		});

		it("locks the agent chips while the run works", async () => {
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			expect(capturedProps.locked).toBe(true);
		});

		it("sends a picked model and effort with the next follow-up only, then the run's own again", async () => {
			invState.isActive = false;
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			expect(capturedProps.locked).toBe(false);
			await act(async () =>
				capturedProps.onChoice?.({ model: "other-model", effort: "high" }),
			);
			expect(capturedProps.choice).toMatchObject({
				model: "other-model",
				effort: "high",
			});
			const plain = {
				...envelope,
				attachments: [],
				quotes: [],
				references: [],
			};
			const { draftScope: _s, draftRev: _r, compact: _c, ...bare } = plain;
			await act(async () => {
				await capturedProps.onSend?.(bare, false);
			});
			expect(sendMessage).toHaveBeenLastCalledWith(text, "queue", {
				attachments: [],
				fields: { model: "other-model", effort: "high" },
			});
			await act(async () => {
				await capturedProps.onSend?.(bare, false);
			});
			expect(sendMessage).toHaveBeenLastCalledWith(text, "queue", {
				attachments: [],
				fields: {},
			});
		});

		it("keeps a pick of another agent, says the handoff, and sends it (#1166)", async () => {
			invState.isActive = false;
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			await act(async () =>
				capturedProps.onChoice?.({ harnessId: "codex", model: "gpt-x" }),
			);
			expect(capturedProps.choice).toMatchObject({
				harness: { id: "codex" },
				model: "gpt-x",
			});
			expect(capturedProps.nextSession).toBe("Switches to Codex");
			const {
				draftScope: _s,
				draftRev: _r,
				compact: _c,
				...bare
			} = {
				...envelope,
				attachments: [],
				quotes: [],
				references: [],
			};
			await act(async () => {
				await capturedProps.onSend?.(bare, false);
			});
			expect(sendMessage).toHaveBeenLastCalledWith(text, "queue", {
				attachments: [],
				fields: { harness: "codex", model: "gpt-x" },
			});
		});

		it("after picking an effort, picking another model on the same agent keeps it; picking a model on another agent drops it", async () => {
			invState.isActive = false;
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});

			const plain = {
				...envelope,
				attachments: [],
				quotes: [],
				references: [],
			};
			const { draftScope: _s, draftRev: _r, compact: _c, ...bare } = plain;

			await act(async () => capturedProps.onChoice?.({ effort: "high" }));
			await act(async () => capturedProps.onChoice?.({ model: "other-model" }));
			expect(capturedProps.choice).toMatchObject({
				model: "other-model",
				effort: "high",
			});
			await act(async () => {
				await capturedProps.onSend?.(bare, false);
			});
			expect(sendMessage).toHaveBeenLastCalledWith(text, "queue", {
				attachments: [],
				fields: { model: "other-model", effort: "high" },
			});

			await act(async () => capturedProps.onChoice?.({ effort: "high" }));
			await act(async () =>
				capturedProps.onChoice?.({ harnessId: "codex", model: "gpt-x" }),
			);
			expect(capturedProps.choice).toMatchObject({
				harness: { id: "codex" },
				model: "gpt-x",
			});
			expect(capturedProps.choice?.effort).toBeNull();
			await act(async () => {
				await capturedProps.onSend?.(bare, false);
			});
			expect(sendMessage).toHaveBeenLastCalledWith(text, "queue", {
				attachments: [],
				fields: { harness: "codex", model: "gpt-x" },
			});
		});
	});

	// The fork route for a thread that kept no workspace: ThreadPage's startsFresh.
	describe("a thread that kept no workspace", () => {
		beforeEach(() => {
			invState.isActive = false;
			invState.ended = true;
			invState.resumeBlockedReason = "No workspace to continue in";
		});
		afterEach(() => {
			invState.isActive = true;
			invState.ended = false;
			invState.resumeBlockedReason = null;
		});

		it("leaves the box open, reading Reply, with the send button saying it goes to a new thread (cc4a20440)", async () => {
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			expect(capturedProps.blockedReason).toBeNull();
			expect(capturedProps.placeholder).toBe("Reply");
			expect(capturedProps.sendLabel).toBe("Send to a new thread");
		});

		it("forks the thread with the message and its quotes, then opens the fork", async () => {
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			const receipt = await capturedProps.onSend?.(
				{ text, attachments: [], quotes: [quote], references: [] },
				false,
			);
			expect(forkThread).toHaveBeenCalledWith({
				id: "inv-1",
				mode: "fork",
				text,
				quotes: [quote],
			});
			expect(navigate).toHaveBeenCalledWith({
				to: "/threads/$id",
				params: { id: "inv-fork" },
			});
			expect(sendMessage).not.toHaveBeenCalled();
			expect(receipt).toEqual({ result: "sent" });
		});

		it("refuses files, which a fork can't carry yet", async () => {
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			await expect(
				capturedProps.onSend?.(
					{ text, attachments: [view], quotes: [], references: [] },
					false,
				),
			).rejects.toThrow("Files can't start a new thread from here yet.");
			expect(forkThread).not.toHaveBeenCalled();
		});
	});
});

describe("ThreadPage pane tabs (#1199)", () => {
	describe("Files tab on folder and unmapped workspaces", () => {
		const defaultWorkspace = invState.thread.workspace;
		afterEach(() => {
			invState.thread.workspace = defaultWorkspace;
		});

		it.each(["folder" as const, "unmapped" as const])(
			"on %s an address that names Files opens its tab, alone or beside another, and none opens unasked",
			async (layout) => {
				invState.thread.workspace = {
					layout,
					cwd: "/app/folder",
					repos: [],
				};

				panelState.search = { panel: "sub-agents" };
				await act(async () => {
					root.render(<ThreadPage id="inv-1" />);
				});
				expect(panelState.tabs).toEqual(["sub-agents"]);
				expect(panelState.tab).toBe("sub-agents");

				panelState.search = { panel: "files" };
				await act(async () => {
					root.render(<ThreadPage id="inv-1" />);
				});
				expect(panelState.tabs).toEqual(["sub-agents", "files"]);
				expect(panelState.tab).toBe("files");

				panelState.search = { panel: "sub-agents", split: "files" };
				await act(async () => {
					root.render(<ThreadPage id="inv-1" />);
				});
				expect(panelState.tabs).toEqual(["sub-agents", "files"]);
				expect(panelState.tab).toBe("sub-agents");
			},
		);

		it("keeps the Files tab on a thread with no workspace and says there are none", async () => {
			invState.thread.workspace = null;
			panelState.search = { panel: "files" };
			await act(async () => {
				root.render(<ThreadPage id="inv-1" />);
			});
			expect(panelState.tabs).toEqual(["files"]);
			expect(panelState.tab).toBe("files");
			// The pane's body loads when its tab first draws.
			await act(async () => {
				await vi.dynamicImportSettled();
			});
			const none = container.querySelector('[data-testid="files-none-here"]');
			expect(none?.querySelector("p")?.textContent).toBe("No files here");
		});
	});
});

describe("ThreadPage keeps an edit a rewind did not send (#1193)", () => {
	it("hands the edited text to the composer to add to its draft, and shows why it was not sent", async () => {
		invState.events = [
			{
				kind: "operator_message",
				runId: "inv-1",
				branchId: "run",
				path: [],
				seq: 3,
				ts: "2026-11-26T05:00:00.000Z",
				text: "Use port 80",
				mode: "queue",
				delivered: true,
			} as CanonicalEvent,
		];
		await act(async () => {
			root.render(<ThreadPage id="inv-1" />);
		});
		const edit = rewindState.edit;
		if (!edit)
			throw new Error("ThreadPage did not hand the transcript an edit");
		await act(async () => edit.send(3, "Use port 8080"));
		await vi.waitFor(() => expect(rewindState.onKept).not.toBeNull());
		await act(async () =>
			rewindState.onKept?.({
				text: "Use port 8080",
				why: "The agent is out of credit.",
			}),
		);

		expect(capturedProps.outside).toEqual([
			{ id: 1, kind: "text", text: "Use port 8080" },
		]);
		expect(capturedProps.notice).toBe("The agent is out of credit.");
	});
});

describe("a thread you stopped reads Stopped in its header", () => {
	const initial = invState.thread.status;
	const width = window.innerWidth;
	const viewport = (w: number) =>
		(
			window as unknown as {
				happyDOM: { setViewport: (v: { width: number }) => void };
			}
		).happyDOM.setViewport({ width: w });
	afterEach(() => {
		invState.thread.status = initial;
		invState.isActive = true;
		threadStatuses.data = undefined;
		viewport(width);
	});

	it("says Settled once you settle it", async () => {
		(invState.thread as { status: string }).status = "cancelled";
		invState.isActive = false;
		threadStatuses.data = {
			statuses: {
				"inv-1": { status: "stopped", settledAt: "2026-12-16T10:00:00.000Z" },
			},
		};
		await act(async () => root.render(<ThreadPage id="inv-1" />));

		expect(
			container.querySelector('[data-testid="thread-state"] [data-status]')
				?.textContent,
		).toBe("Settled");
	});

	it.each([
		["desktop", 1280],
		["phone", 390],
	])("says Stopped, not Done, at %s width", async (_name, w) => {
		viewport(w);
		(invState.thread as { status: string }).status = "cancelled";
		await act(async () => root.render(<ThreadPage id="inv-1" />));

		const status = container.querySelector(
			'[data-testid="thread-state"] [data-status]',
		);
		expect(status?.textContent).toBe("Stopped");
	});
});

describe("a settled thread says so on the message box", () => {
	const DAY = formatDate("2026-12-16T10:00:00.000Z");
	const initial = { ...invState.thread };
	const settled: SettledInfo = {
		by: "merge",
		pr: 418,
		at: "2026-12-16T10:00:00.000Z",
		actionId: "act-1",
		ends: {
			wakes: 0,
			watches: 1,
			doneAt: "2026-12-16T10:00:30.000Z",
		},
	};
	const line = () => container.querySelector('[data-testid="settled-line"]');
	const button = () =>
		container.querySelector<HTMLButtonElement>(
			'[data-testid="settled-line-reopen"]',
		);
	const answer = (info?: SettledInfo) => {
		threadStatuses.data = {
			statuses: {
				"inv-1": {
					status: "done",
					...(info ? { settledAt: info.at, settled: info } : {}),
				},
			},
		};
		threadStatuses.dataUpdatedAt = Date.now() + 1000;
	};
	const draw = () => act(async () => root.render(<ThreadPage id="inv-1" />));
	beforeEach(() => {
		(invState.thread as { status: string }).status = "completed";
		invState.isActive = false;
		settleCall.mockReset().mockResolvedValue({});
		answer(settled);
	});
	afterEach(() => {
		Object.assign(invState.thread, initial);
		invState.isActive = true;
		threadStatuses.data = undefined;
		threadStatuses.dataUpdatedAt = 0;
	});

	it("says why, when and what it ended, and offers Reopen", async () => {
		await draw();
		expect(line()?.textContent).toMatch(
			new RegExp(
				`^Settledwhen #418 merged ${DAY} .*Ended 1 pull request watchReopen$`,
			),
		);
	});

	it("names the thread whose agent settled it and links to it, or only names it once it is gone", async () => {
		const by = (gone: boolean): SettledInfo => ({
			by: "thread",
			at: settled.at,
			actionId: "act-2",
			thread: { id: "inv-9", title: "Release notes draft", gone },
		});
		const link = () =>
			container.querySelector('[data-testid="settled-line-thread"]');
		answer(by(false));
		await draw();
		expect(link()?.textContent).toBe("“Release notes draft”");
		expect(link()?.getAttribute("href")).toBe("/threads/inv-9");
		answer(by(true));
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		expect(line()?.textContent).toMatch(
			new RegExp(`^Settledby “Release notes draft” ${DAY} .*Reopen$`),
		);
		expect(link()).toBeNull();
	});

	it("shows no line while a run is live, whatever the last settle said", async () => {
		invState.isActive = true;
		await draw();
		expect(line()).toBeNull();
	});

	it("Reopen names the settle it takes back, keeps the line until the server answers, then takes it away and moves focus", async () => {
		let taken = (_: object) => {};
		settleCall.mockReturnValue(
			new Promise((r) => {
				taken = r;
			}),
		);
		await draw();
		button()?.focus();
		await act(async () => button()?.click());
		expect(settleCall.mock.calls).toEqual([
			[{ id: "inv-1", settled: false, onlyIf: "act-1" }],
		]);
		expect(line()?.textContent).toContain("Reopen");
		threadStatuses.dataUpdatedAt = 0;
		await act(async () => taken({}));
		expect(line()).toBeNull();
		await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
	});

	it("keeps the line and its button when the server refuses, and says so", async () => {
		settleCall.mockRejectedValue(new Error("No connection"));
		await draw();
		await act(async () => button()?.click());
		expect(line()?.querySelector('[role="alert"]')?.textContent).toBe(
			"Not reopened: No connection",
		);
		expect(button()?.textContent).toBe("Reopen");
	});

	it("a newer settle keeps the button and its focus, and drops what was said of the older one", async () => {
		settleCall.mockRejectedValue(new Error("No connection"));
		await draw();
		const was = button();
		was?.focus();
		await act(async () => was?.click());
		expect(line()?.querySelector('[role="alert"]')?.textContent).toBe(
			"Not reopened: No connection",
		);
		answer({ ...settled, actionId: "act-2" });
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		expect(line()?.querySelector('[role="alert"]')).toBeNull();
		expect(line()?.textContent).toContain("when #418 merged");
		expect(button()).toBe(was);
		expect(document.activeElement).toBe(was);
	});

	it("leaves an earlier settle's line in the transcript until this one has ended something itself", async () => {
		invState.events = [
			{
				runId: "inv-1",
				branchId: "watches",
				path: [],
				label: null,
				kind: "jobs_ended",
				seq: 1,
				ts: "2026-12-10T10:00:00.000Z",
				text: "Settling ended 2 scheduled wakes. Re-arm what you still need.",
			} as unknown as CanonicalEvent,
		];
		const said = "Settling ended 2 scheduled wakes";
		const { doneAt: _, ...willEnd } = settled.ends ?? {};
		answer({ ...settled, ends: willEnd as SettledInfo["ends"] });
		await draw();
		expect(line()?.textContent).toContain("Will end 1 pull request watch");
		expect(container.textContent).toContain(said);

		// Ended now, but the loaded part of the transcript stops at the earlier settle.
		answer(settled);
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		expect(line()?.textContent).toContain("Ended 1 pull request watch");
		expect(container.textContent).toContain(said);

		// This settle's own event is written at its settled time.
		invState.events = [
			...invState.events,
			{
				...invState.events[0],
				seq: 2,
				ts: settled.at,
				text: "Settling ended 1 PR watch. Re-arm what you still need.",
			} as unknown as CanonicalEvent,
		];
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		expect(container.textContent).toContain(said);
		expect(container.textContent).not.toContain("Settling ended 1 PR watch");
	});

	it("follows the server's next answer: reopened elsewhere, the line goes", async () => {
		await draw();
		expect(line()).not.toBeNull();
		answer();
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		expect(line()).toBeNull();
	});
});

describe("a send that turned out otherwise", () => {
	const env: SendEnvelope = {
		text: "check the pool",
		attachments: [],
		quotes: [],
		references: [],
	};

	it.each<[string, boolean, "queued" | "sent", string[]]>([
		[
			"a queued one the button offered to send",
			false,
			"queued",
			["Added to queue"],
		],
		["a sent one the button offered to queue", true, "sent", ["Sent"]],
		["a sent one the button offered to send", false, "sent", []],
		["a queued one the button offered to queue", true, "queued", []],
	])("says what became of %s", async (_name, working, taken, words) => {
		preview.on = true;
		Object.assign(invState, {
			isActive: working,
			ended: !working,
			resumable: !working,
			thread: {
				...invState.thread,
				status: working ? "running" : "completed",
			},
		});
		sendMessage.mockReset().mockResolvedValue(taken);
		await act(async () => root.render(<ThreadPage id="inv-1" />));
		await vi.waitFor(() => expect(capturedProps.onSend).toBeDefined());

		await act(async () => {
			await capturedProps.onSend?.(env, false);
		});

		expect(said.mock.calls.map((c) => c[0].what)).toEqual(words);
	});
});
