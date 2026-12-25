// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageLimits } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";
import { AgentLimitsRow, UsageLimitsPanel } from "./UsageLimitsPanel";

const readLimits = vi.hoisted(() =>
	vi.fn(async (input: { agent: string }) => ({
		agent: input.agent,
		windows: [],
	})),
);

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		usage: {
			limits: {
				key: () => ["usage", "limits"],
				queryOptions: () => ({
					queryKey: ["usage", "limits"],
					queryFn: async () => served,
				}),
			},
			readLimits: {
				mutationOptions: () => ({ mutationFn: readLimits }),
			},
		},
	},
}));

// A query or mutation answers between polls; waiting inside act keeps that update in it.
const settle = (check: () => void) => waitForUi(check);

let served: UsageLimits = { agents: [] };
const NOW = new Date("2026-11-26T12:00:00.000Z").getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	readLimits.mockReset();
	client = new QueryClient();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	vi.useRealTimers();
});

const render = async (limits: UsageLimits, readOnOpen = false) => {
	await act(async () => {
		root.render(
			<QueryClientProvider client={client}>
				<UsageLimitsPanel limits={limits} now={NOW} readOnOpen={readOnOpen} />
			</QueryClientProvider>,
		);
	});
};

const text = (id: string) =>
	container.querySelector(`[data-testid="${id}"]`)?.textContent;

describe("UsageLimitsPanel empty agents (#1171)", () => {
	it("says an agent shows after a run, does not report, or has no limits with an API key", async () => {
		await render({
			agents: [
				{ agent: "claude-code", windows: [], empty: "no-run-yet" },
				{ agent: "codex", windows: [], empty: "api-key" },
				{ agent: "opencode", windows: [], empty: "not-reported" },
			],
		});
		expect(text("limits-empty-claude-code")).toBe("Shows after a run");
		expect(text("limits-empty-codex")).toBe(
			"Doesn't report limits: signed in with an API key",
		);
		expect(text("limits-empty-opencode")).toBe("Not reported");
	});
});

describe("a window's pace (#1101)", () => {
	const pace = "50% of the window has passed";
	const half: UsageLimits = {
		agents: [
			{
				agent: "codex",
				windows: [
					{
						window: "session",
						type: null,
						usedPercent: 30,
						resetsAt: new Date(NOW + 150 * 60_000).toISOString(),
						status: null,
						at: ago(1),
					},
				],
			},
		],
	};
	const meter = () =>
		container.querySelector<HTMLButtonElement>('[data-testid="usage-meter"]');

	it("shows on keyboard focus", async () => {
		await render(half);
		await act(async () => meter()?.focus());
		expect(document.querySelector('[data-testid="hint"]')?.textContent).toBe(
			pace,
		);
	});

	it("is written under the bar by a press, and taken away by the next", async () => {
		await render(half);
		expect(text("usage-window-pace")).toBeUndefined();
		await act(async () => meter()?.click());
		expect(text("usage-window-pace")).toBe(pace);
		expect(meter()?.getAttribute("aria-expanded")).toBe("true");
		await act(async () => meter()?.click());
		expect(text("usage-window-pace")).toBeUndefined();
	});
});

describe("UsageLimitsPanel limit reads on open (#1180)", () => {
	it("reads once an agent whose newest read is over 5 minutes old, never a fresh one or one without a read", async () => {
		const limits: UsageLimits = {
			agents: [
				{
					agent: "claude-code",
					windows: [],
					empty: "no-run-yet",
					checkedAt: ago(6),
				},
				{
					agent: "codex",
					windows: [],
					empty: "no-run-yet",
					checkedAt: ago(10),
					triedAt: ago(2),
				},
				{ agent: "opencode", windows: [], empty: "not-reported" },
			],
		};
		await render(limits, true);
		await render({ agents: [...limits.agents] }, true);
		expect(readLimits.mock.calls.map((c) => c[0])).toEqual([
			{ agent: "claude-code" },
		]);
	});

	it("reads an agent that has never been read", async () => {
		await render(
			{ agents: [{ agent: "codex", windows: [], empty: "no-run-yet" }] },
			true,
		);
		expect(readLimits.mock.calls.map((c) => c[0])).toEqual([
			{ agent: "codex" },
		]);
	});

	it("starts no read when the panel is not asked to", async () => {
		await render({
			agents: [{ agent: "codex", windows: [], empty: "no-run-yet" }],
		});
		expect(readLimits).not.toHaveBeenCalled();
	});

	it("shows the shown read's Checked time and a later failed try", async () => {
		await render({
			agents: [
				{
					agent: "claude-code",
					windows: [],
					empty: "no-run-yet",
					checkedAt: ago(3),
					triedAt: ago(1),
				},
			],
		});
		expect(text("limits-checked-claude-code")).toBe("Checked 3m ago");
		expect(text("limits-tried-claude-code")).toBe("Last try failed 1m ago");
	});
});

describe("UsageLimitsPanel Refresh", () => {
	it("reads an agent on Refresh even when its read is fresh, and offers none for an agent with no read", async () => {
		let settle = () => {};
		readLimits.mockImplementationOnce(
			(input) =>
				new Promise((r) => {
					settle = () => r({ agent: input.agent, windows: [] });
				}),
		);
		await render(
			{
				agents: [
					{
						agent: "claude-code",
						windows: [],
						empty: "no-run-yet",
						checkedAt: ago(1),
					},
					{ agent: "opencode", windows: [], empty: "not-reported" },
				],
			},
			true,
		);
		expect(readLimits).not.toHaveBeenCalled();
		expect(
			container.querySelector('[data-testid="limits-refresh-opencode"]'),
		).toBe(null);
		const button = container.querySelector<HTMLButtonElement>(
			'[data-testid="limits-refresh-claude-code"]',
		);
		expect(button?.textContent).toBe("Refresh");
		await act(async () => button?.click());
		expect(readLimits.mock.calls.map((c) => c[0])).toEqual([
			{ agent: "claude-code" },
		]);
		expect(text("limits-refresh-claude-code")).toBe("Reading…");
		expect(button?.disabled).toBe(true);
		await act(async () => settle());
		expect(text("limits-refresh-claude-code")).toBe("Refresh");
	});
});

describe("UsageLimitsPanel reads of two agents at once", () => {
	it("returns both buttons to Refresh once both reads settle, one of them failed", async () => {
		const settle: Record<string, () => void> = {};
		readLimits.mockImplementation(
			(input) =>
				new Promise((resolve, reject) => {
					settle[input.agent] =
						input.agent === "codex"
							? () => reject(new Error("read failed"))
							: () => resolve({ agent: input.agent, windows: [] });
				}),
		);
		await render(
			{
				agents: [
					{
						agent: "claude-code",
						windows: [],
						empty: "no-run-yet",
						checkedAt: ago(9),
					},
					{
						agent: "codex",
						windows: [],
						empty: "no-run-yet",
						checkedAt: ago(9),
					},
				],
			},
			true,
		);
		expect(readLimits.mock.calls.map((c) => c[0])).toEqual([
			{ agent: "claude-code" },
			{ agent: "codex" },
		]);
		expect(text("limits-refresh-claude-code")).toBe("Reading…");
		expect(text("limits-refresh-codex")).toBe("Reading…");
		await act(async () => {
			settle["claude-code"]?.();
			settle.codex?.();
		});
		const button = (agent: string) =>
			container.querySelector<HTMLButtonElement>(
				`[data-testid="limits-refresh-${agent}"]`,
			);
		expect([
			button("claude-code")?.textContent,
			button("claude-code")?.disabled,
		]).toEqual(["Refresh", false]);
		expect([button("codex")?.textContent, button("codex")?.disabled]).toEqual([
			"Refresh",
			false,
		]);
	});
});

describe("AgentLimitsRow (#1180)", () => {
	it("shows the agent's Checked time and reads it again when its read is old", async () => {
		served = {
			agents: [
				{
					agent: "codex",
					windows: [],
					empty: "no-run-yet",
					checkedAt: ago(7),
				},
			],
		};
		await act(async () => {
			root.render(
				<QueryClientProvider client={client}>
					<AgentLimitsRow agent="codex" />
				</QueryClientProvider>,
			);
		});
		await settle(() => {
			if (!text("limits-checked-codex")) throw new Error("limits not loaded");
		});
		expect(text("limits-checked-codex")).toBe("Checked 7m ago");
		expect(readLimits.mock.calls.map((c) => c[0])).toEqual([
			{ agent: "codex" },
		]);
	});
});

describe("UsageLimitsPanel meters", () => {
	const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
	const cell = (row: Element, id: string) =>
		row.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
	const rows = () =>
		[...container.querySelectorAll('[data-testid="usage-window"]')].map((r) => [
			r.getAttribute("data-state"),
			cell(r, "usage-window-name"),
			cell(r, "usage-window-used"),
			cell(r, "usage-window-state"),
			cell(r, "usage-window-forecast"),
			cell(r, "usage-reset"),
		]);

	it("draws one meter per window in the agent's colour: share used, state, forecast and reset; no rings", async () => {
		await render({
			agents: [
				{
					agent: "claude-code",
					windows: [
						{
							window: "session",
							type: "five_hour",
							usedPercent: 40,
							resetsAt: at(150),
							status: "allowed",
							at: ago(1),
						},
						{
							window: "weekly",
							type: "seven_day",
							usedPercent: 93,
							resetsAt: at(130 * 60),
							status: "allowed_warning",
							at: ago(1),
						},
						{
							key: "second-session",
							window: "session",
							type: "five_hour",
							usedPercent: 100,
							resetsAt: at(60),
							status: "rejected",
							at: ago(1),
						},
						{
							window: "model",
							type: "seven_day_opus",
							usedPercent: null,
							resetsAt: at(130 * 60),
							status: null,
							at: ago(1),
						},
					],
				},
			],
		});
		expect(container.querySelector('[data-testid="usage-ring"]')).toBeNull();
		expect(rows()).toEqual([
			[
				"room",
				"Session, 5 hours",
				"40%",
				null,
				"At its average so far, lasts to the reset",
				"2h 30m",
			],
			[
				"near",
				"Weekly",
				"93%",
				"Near the limit",
				"At its average so far, runs out in 2h 52m",
				"5d 10h",
			],
			["full", "Session, 5 hours", "100%", "Limit reached", null, "1h"],
			["unknown", "Weekly, Opus", null, "Not reported", null, "5d 10h"],
		]);
		const fill = container.querySelector(
			'[data-testid="usage-meter-fill"]',
		) as HTMLElement;
		expect(fill.style.width).toBe("40%");
		expect(fill.style.background).toBe(
			"var(--brand-claude-code, var(--text-2))",
		);
	});
});
