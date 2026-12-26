// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast as toastStore, useToast } from "@/hooks/use-toast";
import { useAppSlots } from "./slots.app";

const resume = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const idle = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const scheduled = vi.hoisted(() => ({ stopped: null as string | null }));
const roots = vi.hoisted(() => ({
	data: undefined as unknown,
	error: null as Error | null,
	isFetching: false,
	refetch: vi.fn(),
}));
const startAgain = vi.hoisted(() => ({
	mutate: vi.fn(),
	reset: vi.fn(),
	isPending: false,
	error: null as Error | null,
}));
const choice = vi.hoisted(() => ({
	harnesses: [] as unknown[],
	instances: [] as unknown[],
}));
const investigation = vi.hoisted(() => ({
	data: {
		id: "inv-1",
		harness: "opencode",
		agentInstance: null as string | null,
		model: null,
		status: "failed",
		endReason: null as string | null,
		error: null,
		session: undefined as unknown,
		cut: { turnId: "turn-7", cause: "provider" } as Record<string, unknown>,
	},
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/agent/agent-choice", () => ({
	useAgentChoice: () => choice,
	agentCurrentModel: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useInvestigation: () => investigation,
	useResumeInvestigation: () => resume,
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadRoots: () => roots,
	useThreadRootActions: () => ({ startAgain }),
}));
vi.mock("@/lib/api/hooks/use-scheduled-orpc", () => ({
	useScheduledItems: () => ({
		items: [],
		stopped: scheduled.stopped,
		resume: idle,
	}),
}));
vi.mock("@/lib/api/hooks/use-session-orpc", () => ({
	useRetryNow: () => idle,
	useSetAutoResume: () => idle,
}));
// The button's terminal check needs a query client; the test reads only the login it was given.
vi.mock("@/components/thread/session/SignInButton", () => ({
	SignInButton: ({ login }: { login: { command: string } }) => (
		<span data-testid="sign-in-login">{login.command}</span>
	),
}));
// The Radix action needs its toast root; the test shows the action node on its own.
vi.mock("@/components/ui/toast", () => ({
	ToastAction: ({
		children,
		onClick,
	}: {
		children: ReactNode;
		onClick?: () => void;
	}) => (
		<button type="button" data-testid="toast-undo" onClick={onClick}>
			{children}
		</button>
	),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The toasts that are still open, with the action each carries. */
function OpenToasts() {
	const { toasts } = useToast();
	return (
		<div data-testid="toasts">
			{toasts
				.filter((t) => t.open !== false)
				.map((t) => (
					<div key={t.id}>
						<span data-testid="toast-title">{t.title}</span>
						{t.action}
					</div>
				))}
		</div>
	);
}

function Page({ threadId = "inv-1" }: { threadId?: string }) {
	const slots = useAppSlots({
		page: "thread",
		threadId,
		live: false,
		asks: [],
	});
	const dock = (id: string) => slots.dock?.find((d) => d?.id === id)?.node;
	return (
		<>
			{dock("interrupted")}
			{dock("repositories")}
			{dock("usage-limit")}
			{dock("paused-jobs")}
			<OpenToasts />
		</>
	);
}

let container: HTMLDivElement;
let root: Root;
let probe: HTMLDivElement;
let probeRoot: Root;

const skipButton = () =>
	container.querySelector<HTMLButtonElement>(
		'[data-testid="interrupted-dock-skip"]',
	);
const resumeButton = () =>
	container.querySelector<HTMLButtonElement>(
		'[data-testid="interrupted-dock-resume"]',
	);
const dockUndo = () =>
	container.querySelector<HTMLButtonElement>(
		'[data-testid="interrupted-dock-undo"]',
	);
const click = async (el: Element | null) => {
	if (!el) throw new Error("element not in the DOM");
	await act(async () => {
		(el as HTMLElement).click();
	});
};
const tick = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

beforeEach(async () => {
	vi.useFakeTimers();
	resume.mutate.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	probe = document.createElement("div");
	document.body.appendChild(probe);
	probeRoot = createRoot(probe);
	investigation.data.cut = { turnId: "turn-7", cause: "provider" };
	choice.harnesses = [];
	choice.instances = [];
	await act(async () => root.render(<Page />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	await act(async () => probeRoot.unmount());
	probe.remove();
	toastStore({ title: "reset" }).dismiss();
	vi.useRealTimers();
});

describe("the repositories dock, wired in useAppSlots", () => {
	it("Check again clears an earlier action's error and reads the repositories again", async () => {
		investigation.data.endReason = "repo_failed";
		const failed = (name: string) => ({
			roots: [
				{
					memberId: name,
					name,
					path: `/work/${name}`,
					skipped: null,
					failure: `${name} has no branch dev`,
					state: null,
				},
			],
			gone: [],
			unreachable: [],
			canStartAgain: true,
		});
		startAgain.error = new Error("This thread already started again.");
		const draw = () => root.render(<Page threadId="inv-2" />);
		// As the real hooks do: reset drops the error, and a read brings the new list.
		startAgain.reset.mockImplementation(() => {
			startAgain.error = null;
			draw();
		});
		roots.refetch.mockImplementation(() => {
			roots.data = failed("web");
			draw();
		});
		try {
			await act(async () => draw());
			expect(container.textContent).toContain(
				"This thread already started again.",
			);
			await click(
				container.querySelector('[data-testid="repo-failed-dock-check"]'),
			);
			expect(container.textContent).not.toContain(
				"This thread already started again.",
			);
			expect(container.textContent).toContain("web has no branch dev");
		} finally {
			investigation.data.endReason = null;
			startAgain.error = null;
			startAgain.reset.mockReset();
			roots.refetch.mockReset();
			roots.data = undefined;
		}
	});

	it("a deleted folder takes the place of a usage limit that is still waiting", async () => {
		investigation.data.endReason = "folder_gone";
		investigation.data.session = {
			limit: { kind: "usage_limit", resetsAt: null, autoResume: null },
		};
		try {
			await act(async () => root.render(<Page threadId="inv-3" />));
			expect(
				container.querySelector('[data-testid="gone-dock"]'),
			).not.toBeNull();
			expect(container.querySelector('[data-testid="limit-dock"]')).toBeNull();
		} finally {
			investigation.data.endReason = null;
			investigation.data.session = undefined;
		}
	});
});

describe("the paused schedules strip, wired in useAppSlots", () => {
	const strip = () =>
		container.querySelector('[data-testid="paused-jobs-dock"]');

	it("shows only when there is a line, and says it", async () => {
		expect(strip()).toBeNull();
		scheduled.stopped = "1 schedule paused";
		try {
			await act(async () => root.render(<Page threadId="inv-4" />));
			expect(strip()?.textContent).toBe("1 schedule pausedResume");
		} finally {
			scheduled.stopped = null;
		}
	});
});

describe("the interrupted dock's skip, wired in useAppSlots (#1334 L3-03)", () => {
	it("shows 'Carrying on without the refused message' with Undo, and sends one { id, turnId, skip: true } request at 5000 ms, not before", async () => {
		await click(skipButton());

		expect(
			container.querySelector('[data-testid="toast-title"]')?.textContent,
		).toBe("Carrying on without the refused message");
		expect(container.querySelector('[data-testid="toast-undo"]')).toBeNull();
		expect(dockUndo()?.textContent).toBe("Undo");
		expect(dockUndo()?.title).toBe("Keep the refused message");
		expect(
			[...container.querySelectorAll("button")].filter(
				(button) => button.textContent === "Undo",
			),
		).toHaveLength(1);
		await tick(4_999);
		expect(resume.mutate).not.toHaveBeenCalled();

		await tick(1);
		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(resume.mutate.mock.calls[0]?.[0]).toStrictEqual({
			id: "inv-1",
			turnId: "turn-7",
			skip: true,
		});
	});

	it("disables the skip button inside the window, and a second click starts no second timer: one skip request in total", async () => {
		await click(skipButton());
		expect(skipButton()?.disabled).toBe(true);

		await tick(2_000);
		await click(skipButton());
		await tick(10_000);

		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(resume.mutate.mock.calls[0]?.[0]).toStrictEqual({
			id: "inv-1",
			turnId: "turn-7",
			skip: true,
		});
	});

	it("dismisses the toast when the 5 s timer fires, so Undo is no longer in the DOM once the request is sent", async () => {
		await click(skipButton());
		expect(dockUndo()).not.toBeNull();

		await tick(5_000);

		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(dockUndo()).toBeNull();
		expect(container.querySelector('[data-testid="toast-title"]')).toBeNull();
	});

	it("sends nothing after Undo inside the window, and enables the skip button again", async () => {
		await click(skipButton());
		expect(skipButton()?.disabled).toBe(true);
		await tick(3_000);

		await click(dockUndo());

		expect(skipButton()?.disabled).toBe(false);
		await tick(10_000);
		expect(resume.mutate).not.toHaveBeenCalled();
	});

	it("cancels a pending skip when Resume is pressed inside the window: only the Resume request goes out, with no skip", async () => {
		await click(skipButton());
		await tick(1_000);

		await click(resumeButton());
		await tick(10_000);

		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(resume.mutate.mock.calls[0]?.[0]).toStrictEqual({
			id: "inv-1",
			turnId: "turn-7",
		});
		expect(skipButton()?.disabled).toBe(false);
	});
});

const alertText = () =>
	container.querySelector('[role="alert"]')?.textContent ?? null;
const openToastTitles = () =>
	[...probe.querySelectorAll('[data-testid="toast-title"]')].map(
		(e) => e.textContent,
	);

describe("a pending skip that outlives its page or its cut (#1334 L3-03)", () => {
	it("cancels from the dock's own Undo after another toast replaced the Undo toast: no skip request at 5 s and the skip button is enabled again", async () => {
		await act(async () => probeRoot.render(<OpenToasts />));
		await click(skipButton());
		expect(dockUndo()?.title).toBe("Keep the refused message");
		await act(async () => {
			toastStore({ title: "Something else" });
		});
		expect(openToastTitles()).toStrictEqual(["Something else"]);
		await tick(2_000);

		await click(dockUndo());

		expect(skipButton()?.disabled).toBe(false);
		expect(dockUndo()).toBeNull();
		await tick(10_000);
		expect(resume.mutate).not.toHaveBeenCalled();
	});

	it("sends no skip request when the thread page unmounts at 2 s, and dismisses the Undo toast", async () => {
		await act(async () => probeRoot.render(<OpenToasts />));
		await click(skipButton());
		expect(openToastTitles()).toStrictEqual([
			"Carrying on without the refused message",
		]);
		await tick(2_000);

		await act(async () => root.render(<div />));
		await tick(10_000);

		expect(resume.mutate).not.toHaveBeenCalled();
		expect(openToastTitles()).toStrictEqual([]);
	});

	it("sends no skip request when the thread changes at 2 s, and enables the skip button again", async () => {
		await click(skipButton());
		await tick(2_000);

		await act(async () => root.render(<Page threadId="inv-2" />));

		expect(skipButton()?.disabled).toBe(false);
		await tick(10_000);
		expect(resume.mutate).not.toHaveBeenCalled();
	});

	it("sends no skip request when the cut changes to turn-9 at 2 s, enables the skip button for the new cut and drops the old cut's Resume error", async () => {
		await click(resumeButton());
		await click(skipButton());
		const onError = resume.mutate.mock.calls[0]?.[1]?.onError as (
			e: Error,
		) => void;
		await act(async () => onError(new Error("old cut failed")));
		expect(alertText()).toBe("old cut failed");
		expect(skipButton()?.disabled).toBe(true);
		await tick(2_000);

		investigation.data.cut = { turnId: "turn-9", cause: "provider" };
		await act(async () => root.render(<Page />));

		expect(skipButton()?.disabled).toBe(false);
		expect(alertText()).toBeNull();
		await tick(10_000);
		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(resume.mutate.mock.calls[0]?.[0]).toStrictEqual({
			id: "inv-1",
			turnId: "turn-7",
		});
	});
});

describe("the interrupted dock's sign-in, wired in useAppSlots (#1334 L6)", () => {
	it("signs in the login a switch was cut on, not the thread's own", async () => {
		choice.harnesses = [
			{ id: "opencode", signIn: { command: "opencode auth login" } },
			{ id: "claude-code", signIn: { command: "claude /login" } },
		];
		choice.instances = [
			{
				id: "work",
				harness: "claude-code",
				signIn: { command: "claude /login --home work" },
			},
		];
		investigation.data.cut = {
			turnId: "turn-7",
			cause: "sign_in",
			login: { harness: "claude-code", agentInstance: "work" },
		};
		await act(async () => root.render(<Page threadId="inv-1" key="login" />));
		expect(
			container.querySelector('[data-testid="sign-in-login"]')?.textContent,
		).toBe("claude /login --home work");
	});
});
