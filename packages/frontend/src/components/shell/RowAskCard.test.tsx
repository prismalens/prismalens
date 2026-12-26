// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { type RowAskState, useRowAsk } from "./RowAsk";
import { RowAsk } from "./RowAskCard";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", async (actual) => ({
	...(await actual<object>()),
	Link: ({
		to,
		params,
		search,
		children,
		...rest
	}: {
		to: string;
		params: { id: string };
		search: object;
		children: ReactNode;
	}) => (
		<a
			{...rest}
			href={`${to.replace("$id", params.id)}?${new URLSearchParams(Object.entries(search))}`}
		>
			{children}
		</a>
	),
}));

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

	it("keeps a long command's two ends, and opens it whole in its thread", async () => {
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
		expect(text("row-ask-subject")).toBe(
			"echo step 0\necho step 1\necho step 2Read all 30 linesecho step 28\necho step 29",
		);
		expect(
			host.querySelector('[data-testid="ask-read-all"]')?.getAttribute("href"),
		).toBe(`/threads/${ask.threadId}?panel=command&command=${ask.askId}`);
	});

	it.each([
		["an agent's ask", { kind: "agent" }],
		[
			"a PrismaLens tool's ask",
			{ kind: "tool", tool: "pl_thread_cancel", requestId: "r-1" },
		],
	])("the field for %s asks for a reason", async (_name, source) => {
		await card({
			state: {
				ask: { ...ask, source },
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		await act(async () => {
			host
				.querySelector<HTMLButtonElement>('[data-testid="row-ask-deny-reason"]')
				?.click();
		});
		expect(
			host
				.querySelector('[data-testid="row-ask-reason"]')
				?.getAttribute("placeholder"),
		).toBe("Reason");
	});

	it("heads a command with the agent's own reason, and says nothing of its own", async () => {
		await card({
			state: {
				ask: {
					...ask,
					title: "git push",
					permission: {
						toolKind: "execute",
						options: [],
						command: "git push",
						why: "auto_passed_on",
						says: "Publish the fix",
					},
				} as PendingAsk,
				busy: false,
				onHost: true,
			} as unknown as RowAskState,
		});
		expect(text("row-ask-title")).toBe("Publish the fix");
		expect(text("row-ask-subject")).toBe("git push");
		expect(host.textContent).not.toContain("Asked because");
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
});

describe("Always allow in the sidebar card", () => {
	const once = [
		{ optionId: "a", name: "Allow", kind: "allow_once" },
		{ optionId: "r", name: "Reject", kind: "reject_once" },
	];
	const standing = { optionId: "s", name: "Always", kind: "allow_always" };

	it.each([
		["no allow_always", false, once, undefined],
		["an allow_always", true, [...once, standing], undefined],
		[
			"no allow_always but a rule PrismaLens holds",
			true,
			once,
			{ kind: "command", rule: "npm test", label: "npm test" },
		],
	])(
		"with %s among the options, shows the button: %s",
		async (_case, shown, options, allow) => {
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
									allow,
								},
							},
							busy: false,
							onHost: true,
							decline: vi.fn(),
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
			expect(
				host.querySelector('[data-testid="row-ask-always"]') !== null,
			).toBe(shown);
			expect(host.textContent?.includes("Always")).toBe(shown);
		},
	);
});

describe("who asks and the answer keys in the sidebar card", () => {
	const draw = (source: PendingAsk["source"], project: string | null = null) =>
		act(async () =>
			root.render(
				createElement(RowAsk, {
					state: {
						ask: {
							...ask,
							source,
							permission: {
								toolKind: "execute",
								command: "npm test",
								options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
								allow: { kind: "exact", rule: "npm test", label: "npm test" },
							},
						},
						busy: false,
						onHost: true,
					} as unknown as RowAskState,
					ended: false,
					now: Date.parse("2026-11-12T12:00:00.000Z"),
					count: 1,
					openHref: () => {},
					project,
				}),
			),
		);
	const answers = () => [
		...host.querySelectorAll<HTMLElement>("[data-ask-answers] button"),
	];

	it("orders Decline, Always allow, Approve, and shows no key cap even with Alt held", async () => {
		await draw({ kind: "agent" });
		await act(async () => {
			document.body.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Alt", bubbles: true }),
			);
		});
		expect(answers().map((b) => b.textContent)).toEqual([
			"Decline",
			"Always allow",
			"Approve",
		]);
		expect(answers().map((b) => b.getAttribute("aria-keyshortcuts"))).toEqual([
			"N",
			null,
			"Y",
		]);
		expect(host.querySelector('[data-testid="ask-key"]')).toBeNull();
	});

	it.each([
		["a project", "shop", "This exact command in this project"],
		["no project", null, "This exact command in this thread"],
	])(
		"Always allow in %s describes what it covers",
		async (_case, project, covers) => {
			await draw({ kind: "agent" }, project);
			expect(
				host
					.querySelector('[data-testid="row-ask-always"]')
					?.getAttribute("aria-description"),
			).toBe(covers);
		},
	);

	it("names a sub-agent that asks, linking to it, and nothing for the thread's own agent", async () => {
		const who = () => host.querySelector('[data-testid="ask-who"]');
		await draw({ kind: "agent" });
		expect(who()).toBeNull();
		await draw({ kind: "subagent", title: "Explore", sessionId: "sub-7" });
		expect(who()?.textContent).toBe("Explore");
		expect(who()?.getAttribute("href")).toBe(
			`/threads/${ask.threadId}?panel=thread&section=sub-agent%3Asub-7`,
		);
	});
});

it("answers a standing yes in one press of Always allow, with no choice of where beside it", async () => {
	const sent: unknown[] = [];
	const held = {
		...ask,
		permission: {
			toolKind: "execute",
			command: "npm test",
			options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
			allow: { kind: "exact", rule: "npm test", label: "npm test" },
		},
	} as PendingAsk;
	function Card() {
		return createElement(RowAsk, {
			state: useRowAsk({ ask: held, ended: false }),
			ended: false,
			now: Date.parse("2026-11-12T12:00:00.000Z"),
			count: 1,
			openHref: () => {},
			project: "shop",
		});
	}
	const app = await renderWithApp(createElement(Card), {
		api: {
			"operator.whoami": () => ({
				via: "local",
				scopes: ["admin:access"],
				reason: null,
			}),
			"investigations.answerAsk": (req) => {
				sent.push(req.body);
				return { outcome: "approved" };
			},
		},
	});
	const always = () =>
		app.container.querySelector<HTMLButtonElement>(
			'[data-testid="row-ask-always"]',
		);
	await vi.waitFor(() => expect(always()?.disabled).toBe(false));
	expect(
		app.container.querySelector('[aria-label="Where to always allow"]'),
	).toBeNull();
	await act(async () => always()?.click());
	await vi.waitFor(() =>
		expect(sent).toStrictEqual([
			{ answer: { kind: "permission", decision: "approve", scope: "always" } },
		]),
	);
});
