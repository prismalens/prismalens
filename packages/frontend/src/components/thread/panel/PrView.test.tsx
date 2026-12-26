// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PrCheckLog,
	PrCheckRun,
	PrReviewThread,
	ThreadLink,
} from "@prismalens/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { onCompose } from "@/lib/compose";
import { saveErrors } from "@/lib/save-errors";
import { feedbackScreen } from "@/test/feedback-screen";
import {
	type ApiRequest,
	type RenderedApp,
	renderWithApp,
} from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SendTurn } from "../send-turn";
import { PrView } from "./PrView";
import type { PullRequestView } from "./PullRequests";
import { checkFixMessage, reviewFixMessage } from "./pr-fix";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const threadLinksState = vi.hoisted(() => ({
	links: [] as ThreadLink[],
}));

const settingsState = vi.hoisted(() => ({
	rerunChecks: false,
}));

vi.mock("@/lib/api/hooks/use-thread-tree-orpc", () => ({
	useThreadLinks: () => ({
		data: { started: threadLinksState.links },
		isLoading: false,
	}),
}));

vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useThreadContextSettings: () => ({
		data: { rerunChecks: settingsState.rerunChecks },
		isLoading: false,
	}),
}));

vi.mock("@/lib/api/hooks/use-pr-subscriptions", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-pr-subscriptions")
	>()),
	usePrSubscriptions: () => ({
		data: { subscriptions: [] },
		isPending: false,
		isError: false,
	}),
}));

/** A kept log for `runId`, so the open row reads no log from the API. */
const keptLog = (runId: string, headSha: string | null = null): PrCheckLog => ({
	runId,
	headSha,
	step: "Run it",
	lines: ["failed"],
	unavailable: null,
	fetchedAt: "2026-11-18T00:00:00.000Z",
});

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		...props
	}: {
		children: ReactNode;
		to?: string;
		params?: Record<string, string>;
	}) => {
		let href = to ?? "";
		if (params) {
			for (const [k, v] of Object.entries(params)) {
				href = href.replace(`$${k}`, v);
			}
		}
		return (
			<a href={href} {...props}>
				{children}
			</a>
		);
	},
}));

let container: HTMLDivElement;
let app: RenderedApp | undefined;

beforeEach(() => {
	app = undefined;
	threadLinksState.links = [];
	settingsState.rerunChecks = false;
});

async function show(ui: React.ReactNode) {
	if (app) await app.rerender(ui);
	else app = await renderWithApp(ui);
	container = app.container;
}

const basePr: PullRequestView = {
	id: "pr-1",
	number: 42,
	host: "github",
	can: { rerunCheck: true },
	repo: "acme/shop",
	title: "feat: new feature",
	url: "https://github.com/acme/shop/pull/42",
	state: "open",
	tone: "open",
	checks: { state: "failing", total: 10, failed: 2, pending: 0 },
	review: "none",
	conflicts: false,
	source: "branch",
	fetchedAt: null,
};

describe("PrView (#1176)", () => {
	it("renders failing rows first with their log, the others line and more on host link", async () => {
		const runs: PrCheckRun[] = [
			{ id: "run-pass", name: "lint", state: "passing" },
			{ id: "run-fail-1", name: "e2e-tests", state: "failing" },
			{ id: "run-fail-2", name: "unit-tests", state: "failing" },
		];
		const logs: PrCheckLog[] = [
			{
				runId: "run-fail-1",
				headSha: null,
				step: "Run vitest",
				lines: ["FAIL src/example.test.ts", "Expected true to be false"],
				unavailable: null,
				fetchedAt: "2026-11-18T00:00:00.000Z",
			},
		];
		const pr: PullRequestView = {
			...basePr,
			checks: { state: "failing", total: 10, failed: 2, pending: 0 },
			checkRuns: runs,
			checkLogs: logs,
		};

		await show(<PrView pr={pr} />);

		const renderedRuns = container.querySelectorAll(
			'[data-testid="pr-check-run"]',
		);
		expect(renderedRuns).toHaveLength(2);
		expect(renderedRuns[0]?.getAttribute("data-name")).toBe("e2e-tests");
		expect(renderedRuns[1]?.getAttribute("data-name")).toBe("unit-tests");

		// First failing check opens by default and shows its log
		expect(
			container.querySelector('[data-testid="pr-check-tail"]')?.textContent,
		).toContain("Failed at Run vitest");
		expect(
			container.querySelector('[data-testid="pr-check-lines"]')?.textContent,
		).toBe("FAIL src/example.test.ts\nExpected true to be false");

		// "{n} other checks" line where n = total - failed = 10 - 2 = 8
		const othersBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="pr-others-line"]',
		);
		expect(othersBtn?.textContent).toContain("8 other checks");

		// Expanding "{n} other checks" shows "{k} more on the host"
		// 8 others, 1 kept passing run => 7 more on host
		await act(async () => {
			othersBtn?.click();
		});

		const moreLink = container.querySelector('[data-testid="pr-others-more"]');
		expect(moreLink?.textContent).toContain("7 more on the host");
		expect(moreLink?.getAttribute("href")).toBe(pr.url);
	});

	it("shows Cancelled label and does not offer a fix button on a cancelled row", async () => {
		const run: PrCheckRun = {
			id: "run-cancel",
			name: "deploy-preview",
			state: "failing",
			cancelled: true,
		};
		const pr: PullRequestView = {
			...basePr,
			checks: { state: "failing", total: 1, failed: 1, pending: 0 },
			checkRuns: [run],
			checkLogs: [keptLog(run.id ?? "")],
		};

		await show(<PrView pr={pr} threadId="thread-1" />);

		const cancelledBadge = container.querySelector(
			'[data-testid="pr-check-cancelled"]',
		);
		expect(cancelledBadge?.textContent).toBe("Cancelled");

		// The row is open by default: should not have a "Fix in a new thread" or "Go to thread" button
		expect(container.querySelector('[data-testid="pr-fix-thread"]')).toBeNull();
		expect(container.querySelector('[data-testid="pr-fix-go-to"]')).toBeNull();
	});

	it('shows "Go to thread" on a covered finding', async () => {
		const run: PrCheckRun = {
			id: "run-covered",
			name: "build",
			appId: "CI",
			state: "failing",
			headSha: "sha123",
		};
		const pr: PullRequestView = {
			...basePr,
			headSha: "sha123",
			checks: { state: "failing", total: 1, failed: 1, pending: 0 },
			checkRuns: [run],
			checkLogs: [keptLog(run.id ?? "", "sha123")],
		};
		// Set covering fix thread link in mock
		threadLinksState.links = [
			{
				id: "fix-thread-456",
				via: "fix",
				state: "running",
				status: "working",
				title: "Fix build",
				link: "/threads/fix-thread-456",
				unread: 0,
				fix: {
					prId: pr.id,
					headSha: "sha123",
					items: [{ kind: "check", ident: "CI::build" }],
				},
			},
		];

		await show(<PrView pr={pr} threadId="thread-1" />);

		const goTo = container.querySelector('[data-testid="pr-fix-go-to"]');
		expect(goTo).not.toBeNull();
		expect(goTo?.textContent).toContain("Go to thread");
		expect(goTo?.getAttribute("href")).toBe("/threads/fix-thread-456");
		expect(container.querySelector('[data-testid="pr-fix-thread"]')).toBeNull();
	});

	it('renders "Ask the agent to fix" only when own is true', async () => {
		const run: PrCheckRun = {
			id: "run-1",
			name: "typecheck",
			state: "failing",
		};
		const pr: PullRequestView = {
			...basePr,
			checks: { state: "failing", total: 1, failed: 1, pending: 0 },
			checkRuns: [run],
		};

		// When own is false / omitted
		await show(<PrView pr={pr} own={false} />);
		expect(container.querySelector('[data-testid="pr-fix-check"]')).toBeNull();

		// When own is true
		await show(<PrView pr={pr} own={true} />);
		const askBtn = container.querySelector('[data-testid="pr-fix-check"]');
		expect(askBtn).not.toBeNull();
		expect(askBtn?.textContent).toBe("Ask the agent to fix");
	});

	it("disables Re-run when the setting is off", async () => {
		const run: PrCheckRun = {
			id: "run-rerun",
			name: "unit-tests",
			state: "failing",
			rerunnable: true,
		};
		const pr: PullRequestView = {
			...basePr,
			checks: { state: "failing", total: 1, failed: 1, pending: 0 },
			checkRuns: [run],
			checkLogs: [keptLog(run.id ?? "")],
		};

		settingsState.rerunChecks = false;
		await show(<PrView pr={pr} threadId="thread-1" />);

		const rerunBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="rerun-button"]',
		);
		expect(rerunBtn).not.toBeNull();
		expect(rerunBtn?.disabled).toBe(true);
		expect(rerunBtn?.getAttribute("data-blocked")).toBe("Re-run is off");

		// When setting is enabled
		settingsState.rerunChecks = true;
		await show(<PrView pr={pr} threadId="thread-1" />);

		const rerunBtnActive = container.querySelector<HTMLButtonElement>(
			'[data-testid="rerun-button"]',
		);
		expect(rerunBtnActive?.disabled).toBe(false);
		expect(rerunBtnActive?.getAttribute("data-blocked")).toBeNull();
	});

	it("lets a check run again after another check was re-run before the first answered", async () => {
		const runs: PrCheckRun[] = ["one", "two"].map((name) => ({
			id: `run-${name}`,
			name,
			state: "failing",
			rerunnable: true,
		}));
		const answer: Record<string, () => void> = {};
		const sent: string[] = [];
		settingsState.rerunChecks = true;
		app = await renderWithApp(
			<PrView
				pr={{
					...basePr,
					checks: { state: "failing", total: 2, failed: 2, pending: 0 },
					checkRuns: runs,
					checkLogs: runs.map((r) => keptLog(r.id ?? "")),
				}}
				threadId="thread-1"
			/>,
			{
				api: {
					"threads.prCheckRerun": (req: ApiRequest) => {
						const runId = String(
							{ ...req.params, ...(req.body as object) }.runId,
						);
						sent.push(runId);
						return new Promise((resolve) => {
							answer[runId] = () =>
								resolve({ state: "done", message: "Started" });
						});
					},
				},
			},
		);
		container = app.container;
		const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
		const buttons = () =>
			Array.from(
				container.querySelectorAll<HTMLButtonElement>(
					'[data-testid="rerun-button"]',
				),
			);
		if (buttons().length < 2) {
			const closed = container.querySelector<HTMLElement>(
				'[aria-expanded="false"]',
			);
			await act(async () => closed?.click());
		}
		expect(buttons().length).toBe(2);
		await act(async () => buttons()[0]?.click());
		await settle();
		await act(async () => buttons()[1]?.click());
		await settle();
		expect(sent).toEqual(["run-one", "run-two"]);
		expect(buttons().map((b) => b.disabled)).toEqual([true, true]);
		await act(async () => {
			answer["run-one"]?.();
			answer["run-two"]?.();
		});
		await settle();
		expect(buttons().map((b) => b.disabled)).toEqual([false, false]);
		await act(async () => buttons()[0]?.click());
		await settle();
		expect(sent).toEqual(["run-one", "run-two", "run-one"]);
	});
});

describe("PrView fix request on a failing check", () => {
	const run: PrCheckRun = { id: "run-1", name: "typecheck", state: "failing" };
	const log = keptLog("run-1");
	const pr: PullRequestView = {
		...basePr,
		checks: { state: "failing", total: 1, failed: 1, pending: 0 },
		checkRuns: [run],
		checkLogs: [log],
	};
	const button = (label: string) =>
		[...container.querySelectorAll<HTMLButtonElement>("button")].find(
			(b) => b.textContent === label,
		);

	async function open() {
		const send = vi.fn(() => Promise.resolve());
		const drafted: string[] = [];
		const off = onCompose((t) => drafted.push(t));
		await show(
			<SendTurn.Provider value={send}>
				<PrView pr={pr} own threadId="thread-1" />
			</SendTurn.Provider>,
		);
		return { send, drafted, off };
	}

	it("Ask the agent to fix sends the check's fix prompt directly and drafts nothing", async () => {
		const { send, drafted, off } = await open();
		await act(async () => button("Ask the agent to fix")?.click());
		off();
		expect(send.mock.calls).toEqual([[checkFixMessage(pr, run, log)]]);
		expect(drafted).toEqual([]);
	});

	it("a double click on Ask the agent to fix sends once while the send is pending, then works again", async () => {
		let settle: () => void = () => {};
		const send = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					settle = resolve;
				}),
		);
		await show(
			<SendTurn.Provider value={send}>
				<PrView pr={pr} own threadId="thread-1" />
			</SendTurn.Provider>,
		);
		await act(async () => {
			button("Ask the agent to fix")?.click();
			button("Ask the agent to fix")?.click();
		});
		expect(send.mock.calls).toEqual([[checkFixMessage(pr, run, log)]]);

		await act(async () => settle());
		await act(async () => button("Ask the agent to fix")?.click());
		expect(send.mock.calls).toEqual([
			[checkFixMessage(pr, run, log)],
			[checkFixMessage(pr, run, log)],
		]);
	});

	it("Edit first drafts the same prompt and sends nothing", async () => {
		const { send, drafted, off } = await open();
		await act(async () => button("Edit first")?.click());
		off();
		expect(drafted).toEqual([checkFixMessage(pr, run, log)]);
		expect(send).not.toHaveBeenCalled();
	});
});

describe("PrView Ask appends to the draft (PRVIEW write)", () => {
	const run: PrCheckRun = { id: "run-1", name: "typecheck", state: "failing" };
	const log = keptLog("run-1");
	const checkPr: PullRequestView = {
		...basePr,
		id: "pr-append-check",
		checks: { state: "failing", total: 1, failed: 1, pending: 0 },
		checkRuns: [run],
		checkLogs: [log],
	};
	const reviewPr: PullRequestView = {
		...basePr,
		id: "pr-append-review",
		checks: { state: "passing", total: 1, failed: 0, pending: 0 },
		reviewThreads: [
			{
				id: "t-open",
				path: "src/open.ts",
				line: 15,
				author: "bob",
				resolved: false,
				outdated: false,
				excerpt: "Please fix",
				replies: 0,
			},
		],
	};
	const click = (testId: string) =>
		act(async () => {
			container
				.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
				?.click();
		});

	async function open(pr: PullRequestView, tab?: "reviews") {
		const send = vi.fn(() => Promise.resolve());
		const onAppend = vi.fn();
		const drafted: string[] = [];
		const off = onCompose((t) => drafted.push(t));
		await show(
			<SendTurn.Provider value={send}>
				<PrView
					pr={pr}
					own
					threadId="thread-1"
					initialTab={tab}
					onAppend={onAppend}
				/>
			</SendTurn.Provider>,
		);
		return { send, onAppend, drafted, off };
	}

	it("a failing check's Ask the agent to fix appends its fix prompt once, sends nothing and replaces no draft", async () => {
		const { send, onAppend, drafted, off } = await open(checkPr);
		await click("pr-fix-check");
		off();
		expect(onAppend.mock.calls).toEqual([[checkFixMessage(checkPr, run, log)]]);
		expect(send).not.toHaveBeenCalled();
		expect(drafted).toEqual([]);
	});

	it("a closed review row whose Resolve failed says why once, and still does open", async () => {
		vi.stubGlobal("reportError", vi.fn());
		app = await renderWithApp(
			<PrView
				pr={{
					...reviewPr,
					account: "someone",
					reviewThreads: reviewPr.reviewThreads?.map((t) => ({
						...t,
						canResolve: true,
					})),
				}}
				own
				threadId="thread-1"
				initialTab="reviews"
			/>,
			{
				api: {
					"threads.prReviewResolve": () => {
						throw new Error("The host refused it.");
					},
				},
			},
		);
		container = app.container;
		const said = () =>
			[...container.querySelectorAll('[role="alert"]')].map(
				(e) => e.textContent,
			);
		const press = (el: Element | null | undefined) =>
			act(async () => (el as HTMLElement).click());
		const toggle = () =>
			container.querySelector('[data-testid="pr-review-toggle"]');
		await press(toggle());
		await press(
			[...container.querySelectorAll("button")].find(
				(b) => b.textContent === "Resolve",
			),
		);
		const line = "Could not confirm the change: The host refused it.";
		await waitForUi(() => expect(said()).toEqual([line]));
		await press(toggle());
		expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
		expect(said()).toEqual([line]);
		await press(toggle());
		expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
		expect(
			container.querySelector('[data-testid="pr-fix-review"]'),
		).not.toBeNull();
		expect(said()).toEqual([line]);
	});

	it("a refused refresh says why in the header, once", async () => {
		vi.stubGlobal("reportError", vi.fn());
		const screen = feedbackScreen();
		app = await renderWithApp(<PrView pr={checkPr} own threadId="thread-1" />, {
			queryClient: new QueryClient({ mutationCache: saveErrors() }),
			api: {
				"threads.refreshPullRequests": () => {
					throw new Error("The host refused it.");
				},
			},
		});
		container = app.container;
		const said = () =>
			container.querySelector('[data-testid="pr-refreshed"]')?.textContent;
		expect(said()).not.toContain("Refresh failed");
		await act(async () =>
			[...container.querySelectorAll("button")]
				.find((b) =>
					/^Refresh/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""),
				)
				?.click(),
		);
		await waitForUi(() =>
			expect(said()).toMatch(/^Refresh failed.* · The host refused it\.$/),
		);
		expect(screen.shown()).toBeNull();
	});

	it("a double click on a check's Ask appends once", async () => {
		const { onAppend, off } = await open(checkPr);
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('[data-testid="pr-fix-check"]')
				?.click();
			container
				.querySelector<HTMLButtonElement>('[data-testid="pr-fix-check"]')
				?.click();
		});
		off();
		expect(onAppend.mock.calls).toEqual([[checkFixMessage(checkPr, run, log)]]);
	});

	it("an open review thread's Ask the agent to fix appends its fix prompt once, sends nothing and replaces no draft", async () => {
		const { send, onAppend, drafted, off } = await open(reviewPr, "reviews");
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="pr-review-toggle"]')
				?.click(),
		);
		await click("pr-fix-review");
		off();
		expect(onAppend.mock.calls).toEqual([
			[
				reviewFixMessage(
					reviewPr,
					reviewPr.reviewThreads?.[0] as PrReviewThread,
				),
			],
		]);
		expect(send).not.toHaveBeenCalled();
		expect(drafted).toEqual([]);
	});

	it("returning to a PR opens the tab last chosen, not the default", async () => {
		const pr: PullRequestView = {
			...reviewPr,
			id: "pr-remembered-tab",
			checkRuns: [run],
			checkLogs: [log],
		};
		await show(<PrView pr={pr} />);
		expect(
			container
				.querySelector('[data-testid="pr-tab-checks"]')
				?.getAttribute("data-state"),
		).toBe("active");
		const reviews = container.querySelector<HTMLElement>(
			'[data-testid="pr-tab-reviews"]',
		);
		await act(async () => {
			reviews?.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, button: 0 }),
			);
			reviews?.click();
		});
		expect(
			container
				.querySelector('[data-testid="pr-tab-reviews"]')
				?.getAttribute("data-state"),
		).toBe("active");

		await show(<div />);
		await show(<PrView pr={pr} />);
		expect(
			container
				.querySelector('[data-testid="pr-tab-reviews"]')
				?.getAttribute("data-state"),
		).toBe("active");
		expect(
			container
				.querySelector('[data-testid="pr-tab-checks"]')
				?.getAttribute("data-state"),
		).toBe("inactive");
	});
});
