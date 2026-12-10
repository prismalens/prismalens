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
const investigation = vi.hoisted(() => ({
	data: {
		id: "inv-1",
		harness: "opencode",
		model: null,
		status: "failed",
		endReason: null,
		error: null,
		session: undefined,
		cut: { turnId: "turn-7", cause: "provider" },
	},
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/agent/agent-choice", () => ({
	useAgentChoice: () => ({ harnesses: [] }),
	agentCurrentModel: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useInvestigation: () => investigation,
	useResumeInvestigation: () => resume,
}));
vi.mock("@/lib/api/hooks/use-session-orpc", () => ({
	useRetryNow: () => idle,
	useSetAutoResume: () => idle,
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

function Page() {
	const slots = useAppSlots({
		page: "thread",
		threadId: "inv-1",
		incidentId: null,
		live: false,
		asks: [],
	});
	const dock = slots.dock?.find((d) => d?.id === "interrupted");
	return (
		<>
			{dock?.node}
			<OpenToasts />
		</>
	);
}

let container: HTMLDivElement;
let root: Root;

const skipButton = () =>
	container.querySelector<HTMLButtonElement>(
		'[data-testid="interrupted-dock-skip"]',
	);
const resumeButton = () =>
	container.querySelector<HTMLButtonElement>(
		'[data-testid="interrupted-dock-resume"]',
	);
const undo = () => container.querySelector('[data-testid="toast-undo"]');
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
	await act(async () => root.render(<Page />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	toastStore({ title: "reset" }).dismiss();
	vi.useRealTimers();
});

describe("the interrupted dock's skip, wired in useAppSlots (#1334 L3-03)", () => {
	it("shows 'Carrying on without the refused message' with Undo, and sends one { id, turnId, skip: true } request at 5000 ms, not before", async () => {
		await click(skipButton());

		expect(
			container.querySelector('[data-testid="toast-title"]')?.textContent,
		).toBe("Carrying on without the refused message");
		expect(undo()?.textContent).toBe("Undo");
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
		expect(undo()).not.toBeNull();

		await tick(5_000);

		expect(resume.mutate).toHaveBeenCalledTimes(1);
		expect(undo()).toBeNull();
		expect(container.querySelector('[data-testid="toast-title"]')).toBeNull();
	});

	it("sends nothing after Undo inside the window, and enables the skip button again", async () => {
		await click(skipButton());
		expect(skipButton()?.disabled).toBe(true);
		await tick(3_000);

		await click(undo());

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
