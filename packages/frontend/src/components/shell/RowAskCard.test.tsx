// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowAskState } from "./RowAsk";
import { RowAsk } from "./RowAskCard";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));

const ask = {
	askId: "00000000-0000-4000-8000-000000000001",
	threadId: "00000000-0000-4000-8000-000000000002",
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Run the migration",
	openedAt: "2026-11-12T11:58:00.000Z",
} as PendingAsk;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("RowAsk, the ask card", () => {
	it("puts the cursor in the reason field when Decline with a reason opens it", async () => {
		const decline = vi.fn();
		await act(async () =>
			root.render(
				createElement(RowAsk, {
					state: {
						ask,
						busy: false,
						onHost: true,
						decline,
					} as unknown as RowAskState,
					ended: false,
					accessLevel: null,
					now: Date.parse("2026-11-12T12:00:00.000Z"),
					count: 1,
					openHref: () => {},
				}),
			),
		);
		await act(async () => {
			host
				.querySelector<HTMLButtonElement>('[data-testid="row-ask-deny-reason"]')
				?.click();
		});
		expect(document.activeElement?.getAttribute("data-testid")).toBe(
			"row-ask-reason",
		);
	});

	const card = (props: Partial<Parameters<typeof RowAsk>[0]>) =>
		act(async () =>
			root.render(
				createElement(RowAsk, {
					state: { ask, busy: false, onHost: true } as unknown as RowAskState,
					ended: false,
					accessLevel: "supervised",
					now: Date.parse("2026-11-12T12:00:00.000Z"),
					count: 1,
					openHref: () => {},
					...props,
				}),
			),
		);
	const text = (id: string) =>
		host.querySelector(`[data-testid="${id}"]`)?.textContent;

	it("folds a long command, so Approve and Decline stay in view", async () => {
		const long = Array.from({ length: 30 }, (_, i) => `echo step ${i}`).join(
			"\n",
		);
		await card({
			state: {
				ask: { ...ask, detail: long },
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		const fold = host.querySelector('[data-testid="ask-fold"]');
		expect(fold?.getAttribute("data-open")).toBe("false");
		expect(fold?.querySelector("code")?.textContent).toBe(long);
		const outside = [...host.querySelectorAll("button")].filter(
			(b) => !fold?.contains(b),
		);
		expect(outside.map((b) => b.textContent)).toEqual(
			expect.arrayContaining(["ApproveY", "DeclineN"]),
		);
	});

	it.each([
		["an agent's ask", { kind: "agent" }, "Goes as the next message"],
		[
			"a PrismaLens tool's ask",
			{ kind: "tool", tool: "pl_thread_cancel", requestId: "r-1" },
			"Reason",
		],
	])(
		"the reason field says how the words of %s reach it",
		async (_name, source, hint) => {
			await card({
				state: {
					ask: { ...ask, source },
					busy: false,
					onHost: true,
				} as unknown as RowAskState,
			});
			await act(async () => {
				host
					.querySelector<HTMLButtonElement>(
						'[data-testid="row-ask-deny-reason"]',
					)
					?.click();
			});
			expect(
				host
					.querySelector('[data-testid="row-ask-reason"]')
					?.getAttribute("placeholder"),
			).toBe(hint);
		},
	);

	it("draws an ask that names its action as the thread's own card does, and answers it from there", async () => {
		const approve = vi.fn();
		const decline = vi.fn();
		await act(async () =>
			root.render(
				createElement(RowAsk, {
					state: {
						ask: {
							...ask,
							permission: {
								toolKind: "other",
								options: [],
								action: { kind: "undo_turn", turn: 3 },
							},
						} as PendingAsk,
						busy: false,
						onHost: true,
						approve,
						decline,
					} as unknown as RowAskState,
					ended: false,
					accessLevel: "supervised",
					now: Date.parse("2026-11-12T12:00:00.000Z"),
					count: 1,
					openHref: () => {},
				}),
			),
		);
		const q = (id: string) =>
			host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		expect(q("ask-action-title")?.textContent).toBe("Turn 3");
		expect(q("row-ask-why")).toBeNull();
		expect(host.textContent).not.toContain("Run the migration");
		expect(q("row-ask-approve")?.textContent).toBe("Undo turn");
		await act(async () => q("row-ask-approve")?.click());
		expect(approve).toHaveBeenCalledTimes(1);
		await act(async () => q("row-ask-decline")?.click());
		expect(decline.mock.calls).toEqual([[]]);
	});

	it("holds an action's exact input behind its mark, not the detail that sums it up", async () => {
		await card({
			state: {
				ask: {
					...ask,
					detail: "Undo turn 3",
					permission: {
						toolKind: "act",
						options: [],
						input: '{"turn":3}',
						action: { kind: "undo_turn", turn: 3 },
					},
				} as PendingAsk,
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		await act(async () => {
			host
				.querySelector<HTMLElement>('[data-testid="ask-action-why"]')
				?.click();
			await vi.dynamicImportSettled();
		});
		expect(
			document.querySelector('[data-testid="ask-action-input"]')?.textContent,
		).toBe('{"turn":3}');
	});

	it("shows a command once when the title only repeats it, and keeps a title that says more", async () => {
		const asking = (title: string) =>
			card({
				state: {
					ask: {
						...ask,
						title,
						permission: {
							toolKind: "execute",
							options: [],
							command: "pnpm db:migrate --env staging",
						},
					} as PendingAsk,
					busy: false,
					onHost: true,
				} as unknown as RowAskState,
			});
		const titles = () =>
			[...host.querySelectorAll('[data-testid="row-ask-title"]')].map(
				(e) => e.textContent,
			);
		await asking("`pnpm db:migrate --env staging`");
		expect(titles()).toEqual([]);
		expect(text("row-ask-subject")).toBe("pnpm db:migrate --env staging");
		expect(host.textContent?.split("pnpm db:migrate")).toHaveLength(2);
		await asking("Update the staging database");
		expect(titles()).toEqual(["Update the staging database"]);
		expect(text("row-ask-subject")).toBe("pnpm db:migrate --env staging");
	});

	it("says our rule and the thread's mode beside the agent's message, which carries the agent's name", async () => {
		const passedOn = {
			...ask,
			permission: { why: "unattended", options: [] },
		} as unknown as PendingAsk;
		await card({
			state: {
				ask: passedOn,
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
			accessLevel: "auto",
			said: { agent: "claude-code", text: "Clears the stuck connections." },
		});
		expect(text("row-ask-why")).toBe(
			"Asked because this run had nobody watching, so it waits for you · Auto",
		);
		expect(text("row-ask-mode")).toBe("Auto");
		expect(text("row-ask-said")).toBe(
			"Claude Code: Clears the stuck connections.",
		);
	});

	it("says beside the buttons how much of a request is left out, and nothing when it is whole", async () => {
		await card({});
		expect(text("ask-left-out")).toBeUndefined();
		await card({
			state: {
				ask: { ...ask, leftOut: { chars: 7_232, inStep: true } },
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		expect(text("ask-left-out")).toBe(
			"7,232 characters of this request are not shown here. Open the agent's step in the thread to read the rest.",
		);
	});

	it("says our rule and the thread's mode when the agent left no message", async () => {
		await card({});
		expect(text("row-ask-why")).toBe(
			"Asked because this thread runs in Ask always.",
		);
		expect(text("row-ask-mode")).toBe("Ask always");
		expect(host.querySelector('[data-testid="row-ask-said"]')).toBeNull();
	});
});

describe("Always allow in the sidebar card", () => {
	const once = [
		{ optionId: "a", name: "Allow", kind: "allow_once" },
		{ optionId: "r", name: "Reject", kind: "reject_once" },
	];
	const standing = { optionId: "s", name: "Always", kind: "allow_always" };

	it.each([
		["no allow_always", false, once],
		["an allow_always", true, [...once, standing]],
	])(
		"with %s among the options, shows the button: %s",
		async (_case, shown, options) => {
			await act(async () =>
				root.render(
					createElement(RowAsk, {
						state: {
							ask: {
								...ask,
								permission: {
									toolKind: "execute",
									command: "npm test",
									options,
								},
							},
							busy: false,
							onHost: true,
							decline: vi.fn(),
						} as unknown as RowAskState,
						ended: false,
						accessLevel: null,
						now: Date.parse("2026-11-12T12:00:00.000Z"),
						count: 1,
						openHref: () => {},
					}),
				),
			);
			expect(
				host.querySelector('[data-testid="row-ask-deny-reason"]'),
			).not.toBeNull();
			expect(
				host.querySelector('[data-testid="row-ask-always"]') !== null,
			).toBe(shown);
			expect(host.textContent?.includes("Always")).toBe(shown);
		},
	);
});
