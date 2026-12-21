// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppSlots } from "./slots.app";

const idle = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const openNewThread = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
const investigation = vi.hoisted(() => ({
	data: {
		id: "inv-1",
		harness: "claude-code",
		model: "haiku",
		status: "failed",
		endReason: "blocked",
		error: null,
		cut: null,
		session: {
			limit: {
				mode: "out_of_credit",
				agent: "Claude Code",
				since: "2026-12-17T15:00:00.000Z",
				autoResume: false,
				resetsAt: null,
				attempts: 1,
			},
		},
	},
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/api/hooks/use-threads-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-threads-orpc")
	>()),
	useThreadRoots: () => ({ data: undefined }),
	useThreadRootActions: () => ({}),
}));
vi.mock("@/components/agent/agent-choice", () => ({
	useAgentChoice: () => ({
		harnesses: [
			{
				id: "claude-code",
				label: "Claude Code",
				runnable: true,
				models: { entries: [] },
			},
			{
				id: "opencode",
				label: "OpenCode",
				runnable: true,
				models: { entries: [] },
			},
		],
	}),
	agentCurrentModel: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useInvestigation: () => investigation,
	useResumeInvestigation: () => idle,
}));
vi.mock("@/lib/api/hooks/use-session-orpc", () => ({
	useRetryNow: () => idle,
	useSetAutoResume: () => idle,
}));
vi.mock("@/components/thread/composer/quote", async (orig) => ({
	...(await orig<object>()),
	openNewThread,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const send = vi.fn(async () => {});

function Page() {
	const slots = useAppSlots({
		page: "thread",
		threadId: "inv-1",
		incidentId: null,
		live: false,
		asks: [],
		send,
	});
	return <>{slots.dock?.find((d) => d?.id === "usage-limit")?.node}</>;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	await act(async () => root.render(<Page />));
	// The dock is a lazy part: wait for its real body to replace the placeholder.
	for (let i = 0; i < 50; i++) {
		if (container.querySelector('[data-testid="limit-dock-switch"]')) break;
		await act(() => new Promise((r) => setTimeout(r, 20)));
	}
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	send.mockReset();
	send.mockImplementation(async () => {});
	toast.mockClear();
	openNewThread.mockClear();
});

describe("Switch agent on an account stop", () => {
	it("hands the same thread to OpenCode with a send naming it, under 'Continue here with', and opens no new thread", async () => {
		const trigger = container.querySelector<HTMLElement>(
			'[data-testid="limit-dock-switch"]',
		);
		if (!trigger) throw new Error("no Switch agent button");
		expect(trigger.textContent).toBe("Switch agent");
		await act(async () => {
			trigger.dispatchEvent(
				new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
			);
			trigger.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
			);
			trigger.click();
			await new Promise((r) => setTimeout(r, 0));
		});
		const labels = [
			...document.querySelectorAll(
				'[role="menu"] [role="group"], [role="menu"] div',
			),
		]
			.map((e) => e.textContent)
			.filter((t) => t === "Continue here with" || t === "New thread with");
		expect(labels).toEqual(["Continue here with"]);
		const item = document.querySelector<HTMLElement>(
			'[data-testid="limit-dock-switch-agent"]',
		);
		expect(item?.textContent).toBe("OpenCode");
		await act(async () => {
			item?.click();
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(send).toHaveBeenCalledExactlyOnceWith(
			"Continue where you left off.",
			{
				harness: "opencode",
			},
		);
		expect(openNewThread).not.toHaveBeenCalled();
	});

	it("says the switch did not happen, with the server's reason, when the send fails, and keeps Switch agent", async () => {
		send.mockRejectedValueOnce(
			new Error("OpenCode is off. Turn it on in Settings → Agents."),
		);
		const trigger = container.querySelector<HTMLElement>(
			'[data-testid="limit-dock-switch"]',
		);
		if (!trigger) throw new Error("no Switch agent button");
		await act(async () => {
			trigger.dispatchEvent(
				new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
			);
			trigger.click();
			await new Promise((r) => setTimeout(r, 0));
		});
		const item = document.querySelector<HTMLElement>(
			'[data-testid="limit-dock-switch-agent"]',
		);
		if (!item) throw new Error("no OpenCode item");
		await act(async () => {
			item.click();
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(toast).toHaveBeenCalledExactlyOnceWith({
			title: "Not switched to OpenCode",
			description: "OpenCode is off. Turn it on in Settings → Agents.",
			variant: "destructive",
		});
		expect(
			container.querySelector('[data-testid="limit-dock-switch"]')?.textContent,
		).toBe("Switch agent");
	});
});
