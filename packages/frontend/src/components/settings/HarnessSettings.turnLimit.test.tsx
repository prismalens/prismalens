// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { HarnessSettings } from "./HarnessSettings";

// Each section has its own tests; this file reads the Unattended turn limit row and the requests it sends.
vi.mock("./SharedSetOffer", () => ({ SharedSetOffer: () => null }));
vi.mock("./SharedSetSettings", () => ({ SharedSetSettings: () => null }));
vi.mock("./AgentThreadsSettings", () => ({
	AgentThreadsGroup: () => null,
	ThreadCapRows: () => null,
}));
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
}));
vi.mock("@/lib/terminal/store", () => ({
	terminalStore: { stage: vi.fn() },
	useTerminalState: (pick: (s: { hosts: number }) => unknown) =>
		pick({ hosts: 1 }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: [],
		effective: undefined,
		model: "",
		efforts: {},
		axes: { accessLevels: {} },
		setting: "auto",
		customModels: {},
		isLoading: false,
		isError: false,
	}),
	AgentModelPicker: () => null,
	EffortChip: () => null,
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (typeof Element.prototype.hasPointerCapture === "undefined") {
	Element.prototype.hasPointerCapture = () => false;
}
if (typeof Element.prototype.setPointerCapture === "undefined") {
	Element.prototype.setPointerCapture = () => {};
}
if (typeof Element.prototype.releasePointerCapture === "undefined") {
	Element.prototype.releasePointerCapture = () => {};
}
if (typeof Element.prototype.scrollIntoView === "undefined") {
	Element.prototype.scrollIntoView = () => {};
}

type Body = { unattendedTurnMinutes?: number | null };

/** The page over a fake API that keeps the saved settings and holds each PATCH until the test lets it go. */
async function page(
	opts: { saved?: number; hold?: boolean; refuseFirst?: boolean } = {},
) {
	let settings: Record<string, unknown> = {
		harness: "auto",
		canEditRuntime: true,
		...(opts.saved ? { unattendedTurnMinutes: opts.saved } : {}),
	};
	const sent: Body[] = [];
	const settled: Body[] = [];
	const gates: Array<() => void> = [];
	const app = await renderWithApp(<HarnessSettings />, {
		api: {
			"agents.managed.status": { jobs: [], offer: null },
			"agents.updates.list": { rows: [] },
			"settings.harnesses.getHarnesses": {
				harnesses: [] as HarnessStatus[],
				selection: { harness: null },
			},
			"settings.harnesses.getSettings": () => settings,
			"settings.harnesses.updateSettings": async ({ body }) => {
				const patch = body as Body;
				sent.push(patch);
				if (opts.refuseFirst && sent.length === 1) throw new Error("offline");
				if (opts.hold)
					await new Promise<void>((resolve) => gates.push(resolve));
				const { unattendedTurnMinutes: minutes, ...rest } = patch;
				settings = { ...settings, ...rest };
				if (minutes === null) delete settings.unattendedTurnMinutes;
				else if (minutes !== undefined)
					settings.unattendedTurnMinutes = minutes;
				settled.push(patch);
				return settings;
			},
		},
	});
	const select = () =>
		app.container.querySelector<HTMLButtonElement>(
			'[data-testid="harness-unattended-turn-limit"]',
		);
	await vi.waitFor(() => {
		if (!select()) throw new Error("the row has not drawn");
	});
	const reset = () =>
		Array.from(
			app.container
				.querySelector('[data-testid="harness-unattended-turn-limit-row"]')
				?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent === "Reset");
	/** Opens the select and picks `label`, the way a pointer does. */
	const pick = async (label: string) => {
		await act(async () => {
			select()?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					ctrlKey: false,
					pointerType: "mouse",
				}),
			);
		});
		const option = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="option"]'),
		).find((o) => o.textContent === label);
		if (!option) throw new Error(`no option ${label}`);
		await act(async () => {
			option.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			option.dispatchEvent(
				new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
			);
		});
	};
	const release = async () => {
		await act(async () => {
			gates.shift()?.();
		});
	};
	return { app, select, reset, pick, release, sent, settled };
}

describe("Settings → Agent → Unattended turn limit saves (#1334)", () => {
	it("Reset sends the settings request with unattendedTurnMinutes null", async () => {
		const p = await page({ saved: 120 });
		await vi.waitFor(() => {
			if (!p.reset()) throw new Error("no Reset yet");
		});
		await act(async () => p.reset()?.click());
		await vi.waitFor(() => {
			if (p.sent.length < 1) throw new Error("no request sent");
		});
		expect(p.sent).toEqual([{ unattendedTurnMinutes: null }]);
	});

	it("choosing a limit sends that one value", async () => {
		const p = await page();
		await p.pick("30 minutes");
		await vi.waitFor(() => {
			if (p.sent.length < 1) throw new Error("no request sent");
		});
		expect(p.sent).toEqual([{ unattendedTurnMinutes: 30 }]);
	});

	it("a Reset pressed while a selection is still saving is sent only after that save settles, and is the last request", async () => {
		const p = await page({ saved: 120, hold: true });
		await p.pick("30 minutes");
		await vi.waitFor(() => {
			if (p.sent.length < 1) throw new Error("the selection was not sent");
		});
		await act(async () => p.reset()?.click());
		// Let any request the click would send go out; none may while the selection is unsettled.
		await act(() => new Promise((r) => setTimeout(r, 50)));
		expect(p.sent).toEqual([{ unattendedTurnMinutes: 30 }]);
		expect(p.settled).toEqual([]);

		await p.release();
		await vi.waitFor(() => {
			if (p.sent.length < 2)
				throw new Error("Reset was not sent after the selection");
		});
		expect(p.settled).toEqual([{ unattendedTurnMinutes: 30 }]);
		expect(p.sent).toEqual([
			{ unattendedTurnMinutes: 30 },
			{ unattendedTurnMinutes: null },
		]);

		await p.release();
		await vi.waitFor(() => {
			if (p.settled.length < 2) throw new Error("Reset has not settled");
		});
		expect(p.settled.at(-1)).toEqual({ unattendedTurnMinutes: null });
		expect(p.sent).toHaveLength(2);
	});

	it("a save the server refuses does not hold back the next one", async () => {
		const p = await page({ saved: 120, refuseFirst: true });
		await act(async () => p.reset()?.click());
		await vi.waitFor(() => {
			if (p.sent.length < 1) throw new Error("no request sent");
		});
		await act(async () => p.reset()?.click());
		await vi.waitFor(() => {
			if (p.settled.length < 1)
				throw new Error("the second save did not go through");
		});
		expect(p.sent).toEqual([
			{ unattendedTurnMinutes: null },
			{ unattendedTurnMinutes: null },
		]);
		expect(p.settled).toEqual([{ unattendedTurnMinutes: null }]);
	});
});
