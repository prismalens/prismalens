// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppSlots } from "./slots.app";

const h = vi.hoisted(() => ({ stopped: 0 }));
const resume = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const idle = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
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
	useScheduledItems: () => ({ items: [], stopped: h.stopped, resume: idle }),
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

function Page({ lineHeld }: { lineHeld: boolean }) {
	const slots = useAppSlots({
		page: "thread",
		threadId: "inv-1",
		live: false,
		asks: [],
		lineHeld,
	});
	return (
		<>
			{slots.banner}
			{slots.composerFooter}
			{slots.dock?.map((d) => d && <div key={d.id}>{d.node}</div>)}
		</>
	);
}

let container: HTMLDivElement;
let root: Root;

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const jobsDock = async (lineHeld: boolean) => {
	h.stopped = 1;
	investigation.data.status = "cancelled";
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	await act(async () => root.render(<Page lineHeld={lineHeld} />));
	return container.querySelector('[data-testid="paused-jobs-dock"]');
};

describe("the paused jobs' own dock", () => {
	it("shows when no held messages head the box", async () => {
		expect(await jobsDock(false)).not.toBeNull();
	});

	it("gives way to the held messages' heading, which counts the jobs", async () => {
		expect(await jobsDock(true)).toBeNull();
	});
});
