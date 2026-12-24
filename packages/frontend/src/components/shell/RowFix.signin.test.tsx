// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ListNode, threadList } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { Peek } from "./RowPeek";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: ReactNode }) =>
		createElement("a", props, children),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
	useResumeInvestigation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-session-orpc", () => ({
	useRetryNow: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));
vi.mock("@/components/agent/agent-choice", () => ({
	useAgentChoice: () => ({ harnesses: [], isLoading: false }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const interruptedThread = (
	id: string,
	cause: "sign_in" | "restart",
): ThreadRow =>
	({
		id,
		title: `Thread ${id}`,
		status: "completed",
		kind: "chat",
		origin: "local",
		schemaVersion: 1,
		createdAt: "2026-11-12T10:00:00.000Z",
		updatedAt: "2026-11-12T10:00:00.000Z",
		lastActivityAt: "2026-11-12T10:00:00.000Z",
		lastVisitedAt: "2026-11-12T10:00:00.000Z",
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		section: "needs",
		harness: "codex",
		state: { status: "interrupted", turnId: `turn-${id}`, cause },
	}) as unknown as ThreadRow;

const unit = (t: ThreadRow): ThreadUnit => ({
	section: "needs",
	threads: [t],
});

const Cards = ({ nodes }: { nodes: ListNode[] }) =>
	nodes.map((n) => (
		<div key={n.id} data-card={n.id}>
			<Peek node={n} now={NOW} titled={false} />
		</div>
	));

describe("the row card's fix for a sign-in cut (#1334)", () => {
	it("shows Copy <command> on a sign_in-cut interrupted row and keeps Resume on a restart-cut row", async () => {
		const model = threadList([
			unit(interruptedThread("si", "sign_in")),
			unit(interruptedThread("rs", "restart")),
		]);
		const { container } = await renderWithApp(<Cards nodes={model.needs} />);

		const signInRow = container.querySelector('[data-card="si"]');
		const signInFix = signInRow?.querySelector('[data-testid="row-fix"]');
		expect(signInFix?.getAttribute("data-fix")).toBe("needs.signIn");
		expect(signInFix?.textContent).toBe("Copy codex login");
		expect(signInFix?.textContent).not.toBe("Resume");

		const restartRow = container.querySelector('[data-card="rs"]');
		const restartFix = restartRow?.querySelector('[data-testid="row-fix"]');
		expect(restartFix?.getAttribute("data-fix")).toBe("needs.resume");
		expect(restartFix?.textContent).toBe("Resume");
	});

	it("copies an isolated login's own command, not the agent's default one (#1334 L6)", async () => {
		const row = {
			...interruptedThread("iso", "sign_in"),
			agentInstance: "work",
		};
		const model = threadList([unit(row)]);
		const { container } = await renderWithApp(<Cards nodes={model.needs} />, {
			api: {
				"settings.harnesses.getHarnesses": {
					harnesses: [{ id: "codex", signIn: { command: "codex login" } }],
					instances: [
						{
							id: "work",
							harness: "codex",
							signIn: { command: "codex login --home work" },
						},
					],
				},
			},
		});
		const fix = () =>
			container.querySelector('[data-testid="row-fix"]')?.textContent;
		// The agents' answer re-renders the row, so the wait for it runs inside act.
		await act(async () => {
			await vi.waitUntil(() => fix() !== undefined);
		});
		expect(fix()).toBe("Copy codex login --home work");
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('[data-testid="row-fix"]')
				?.click();
		});
		expect(writeText.mock.calls).toEqual([["codex login --home work"]]);
	});

	it("copies the command of the login a switch was cut on, not the thread's own (#1334 L6)", async () => {
		const base = interruptedThread("hop", "sign_in");
		const row = {
			...base,
			state: {
				status: "interrupted",
				turnId: "turn-hop",
				cause: "sign_in",
				login: { harness: "codex", agentInstance: "work" },
			},
		} as unknown as ThreadRow;
		const model = threadList([unit(row)]);
		const { container } = await renderWithApp(<Cards nodes={model.needs} />, {
			api: {
				"settings.harnesses.getHarnesses": {
					harnesses: [{ id: "codex", signIn: { command: "codex login" } }],
					instances: [
						{
							id: "work",
							harness: "codex",
							signIn: { command: "codex login --home work" },
						},
					],
				},
			},
		});
		const fix = () =>
			container.querySelector('[data-testid="row-fix"]')?.textContent;
		await act(async () => {
			await vi.waitUntil(
				() => fix() !== undefined && fix() !== "Copy codex login",
				{ timeout: 2_000 },
			);
		});
		expect(fix()).toBe("Copy codex login --home work");
	});
});
