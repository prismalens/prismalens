// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/wire";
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
			expect.arrayContaining(["Approve", "Decline"]),
		);
	});

	it("heads the card with the agent's own reason, over the exact command", async () => {
		await card({
			state: {
				ask: {
					...ask,
					permission: {
						toolKind: "execute",
						command: "pnpm db:migrate",
						says: "Apply the new migration",
						options: [],
					},
				},
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		expect(text("row-ask-title")).toBe("Apply the new migration");
		expect(text("row-ask-subject")).toBe("pnpm db:migrate");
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
});

describe("the answers an agent will remember, in the sidebar card", () => {
	const once = [
		{ optionId: "a", name: "Allow", kind: "allow_once" },
		{ optionId: "r", name: "Reject", kind: "reject_once" },
	];
	const standing = {
		optionId: "s",
		name: "Yes, and don't ask again for npm",
		kind: "allow_always",
		at: 2,
	};

	it.each([
		["none", [], once],
		["one", [standing], [...once, standing]],
	])(
		"with %s offered, shows it as the agent worded it and sends that option",
		async (_case, shown, options) => {
			const choose = vi.fn();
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
							choose,
						} as unknown as RowAskState,
						ended: false,
						now: Date.parse("2026-11-12T12:00:00.000Z"),
						count: 1,
						openHref: () => {},
					}),
				),
			);
			expect(
				host.querySelector('[data-testid="row-ask-deny-reason"]'),
			).not.toBeNull();
			const choices = [
				...host.querySelectorAll<HTMLElement>('[data-testid="row-ask-choice"]'),
			];
			expect(choices.map((c) => c.textContent)).toEqual(
				shown.map((o) => o.name),
			);
			for (const choice of choices) await act(async () => choice.click());
			expect(choose.mock.calls).toEqual(shown.map((o) => [o]));
		},
	);
});
