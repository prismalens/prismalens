// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk } from "@prismalens/contracts";
import { onlineManager } from "@tanstack/react-query";
import { act, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useOpenThreadAsks } from "@/lib/api/hooks/use-open-thread-asks";
import { sendFeedbackTo } from "@/lib/feedback";
import { renderWithApp } from "@/test/render";
import { AskDock } from "./AskDock";
import { useHeldAsk } from "./held-ask";

const THREAD = "00000000-0000-4000-8000-000000000001";
const NONE: CanonicalEvent[] = [];

const merge = (askId: string): PendingAsk => ({
	askId,
	threadId: THREAD,
	kind: "permission",
	requiresHost: false,
	source: { kind: "tool", tool: "pl_pr_finish", requestId: "r-1" },
	title: "Merge PR #7",
	openedAt: "2026-11-11T10:00:00.000Z",
	permission: {
		toolKind: "other",
		options: [],
		input: '{"action":"merge"}',
	},
});

const question = (askId: string): PendingAsk => ({
	askId,
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Which format?",
	openedAt: "2026-11-11T10:00:00.000Z",
	questions: [
		{
			id: "q0",
			prompt: "Which format?",
			multiSelect: false,
			allowOther: false,
			required: false,
			options: [
				{ id: "a", label: "Brief" },
				{ id: "b", label: "Everything that changed since spring" },
			],
		},
	],
});

/** What the run asks and whether it goes on: the test's hand on the page. */
let page: { asks: (list: PendingAsk[]) => void; live: (on: boolean) => void };

/** The dock as the thread's page feeds it: an ask leaves while its answer is on the way. */
function Dock({ ask }: { ask: PendingAsk }) {
	const [asks, setAsks] = useState([ask]);
	const [live, setLive] = useState(true);
	const [shown, setShown] = useState<string | null>(null);
	page = { asks: setAsks, live: setLive };
	const { openAsks } = useOpenThreadAsks(THREAD, NONE, asks);
	const held = useHeldAsk(THREAD, openAsks, shown, live);
	return openAsks.length || held ? (
		<AskDock
			asks={openAsks}
			held={held}
			threadId={THREAD}
			agent="Agent"
			onHost
			onShown={setShown}
		/>
	) : null;
}

const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => onlineManager.setOnline(true));

const app = async (ask: PendingAsk, answerAsk: (sent: never) => unknown) => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	await renderWithApp(<Dock ask={ask} />, {
		api: {
			"threads.asks": () => ({ asks: [] }),
			"operator.whoami": () => ({
				via: "local",
				scopes: ["admin:access"],
				reason: null,
			}),
			"investigations.answerAsk": answerAsk,
		},
	});
	await vi.waitFor(() => expect(q("ask-dock")).not.toBeNull());
};

it("brings the card back with the reason when its answer does not go through, and clears it on the next try", async () => {
	let refuse = true;
	await app(merge("ask-refused"), () => {
		if (refuse) throw new Error("This ask is no longer waiting.");
		return { outcome: "answered" };
	});
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toBe(
			"This ask is no longer waiting.",
		),
	);
	expect(q("ask-dock-allow")?.hasAttribute("disabled")).toBe(false);

	refuse = false;
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() =>
		expect(q("ask-dock-chosen")?.textContent).toBe("Approved"),
	);
	expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("tries an answer at once while the browser says it is offline, never holding it to act later", async () => {
	const sent = vi.fn(() => ({ outcome: "answered" }));
	await app(merge("ask-offline"), sent);
	onlineManager.setOnline(false);
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
	await vi.waitFor(() => expect(q("ask-dock-chosen")).not.toBeNull());

	await act(async () => {
		onlineManager.setOnline(true);
		await new Promise((r) => setTimeout(r, 50));
	});
	expect(sent).toHaveBeenCalledTimes(1);
});

const press = (key: string, more: KeyboardEventInit = {}) =>
	act(async () => {
		document.body.dispatchEvent(
			new KeyboardEvent("keydown", {
				key,
				bubbles: true,
				cancelable: true,
				...more,
			}),
		);
	});
const wait = (ms: number) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});

it.each([
	["Approve", merge, "ask-dock-allow", "Approved"],
	["Decline", merge, "ask-dock-deny", "Declined"],
	["an option", question, "ask-dock-option", "Brief"],
	["Skip", question, "ask-dock-decline", "Skipped"],
])(
	"after %s the card keeps its place, inert, and says what was chosen",
	async (name, make, button, words) => {
		await app(make(`ask-hold-${name}`), () => ({ outcome: "answered" }));
		await act(async () => q(button)?.click());

		expect(q("ask-dock-chosen")?.textContent).toBe(words);
		expect(q("ask-dock")?.dataset.askId).toBe(`ask-hold-${name}`);
		expect(q("ask-dock")?.hasAttribute("inert")).toBe(true);
	},
);

it("says Answered for an option too long for the card's corner", async () => {
	await app(question("ask-long-option"), () => ({ outcome: "answered" }));
	await press("2");
	expect(q("ask-dock-chosen")?.textContent).toBe("Answered");
});

it("gives the room back 3 s after the answer, and not before", async () => {
	await app(question("ask-timed"), () => ({ outcome: "answered" }));
	await press("1");
	await wait(2_500);
	expect(q("ask-dock-chosen")?.textContent).toBe("Brief");
	await wait(700);
	expect(q("ask-dock")).toBeNull();
}, 10_000);

it("gives the room back at once when the run ends", async () => {
	await app(question("ask-ends"), () => ({ outcome: "answered" }));
	await press("1");
	expect(q("ask-dock-chosen")?.textContent).toBe("Brief");
	await act(async () => page.live(false));
	expect(q("ask-dock")).toBeNull();
});

it("keeps no card for an ask that closed by itself", async () => {
	await app(question("ask-closed"), () => ({ outcome: "answered" }));
	await act(async () => page.asks([]));
	expect(q("ask-dock")).toBeNull();
});

it.each([
	["Alt+Y", merge, () => press("y", { altKey: true, code: "KeyY" })],
	["Alt+N", merge, () => press("n", { altKey: true, code: "KeyN" })],
	["a number", question, () => press("1")],
	["a click", merge, () => act(async () => q("ask-dock-allow")?.click())],
])(
	"%s in the next ask's first moment answers nothing, and answers it after",
	async (name, make, answer) => {
		const sent: string[] = [];
		await app(make(`ask-one-${name}`), (input) => {
			sent.push((input as { params: { askId: string } }).params.askId);
			return { outcome: "answered" };
		});
		await answer();
		await act(async () => page.asks([make(`ask-two-${name}`)]));
		expect(q("ask-dock")?.dataset.askId).toBe(`ask-two-${name}`);
		expect(q("ask-dock-chosen")).toBeNull();

		await answer();
		await wait(50);
		expect(sent).toEqual([`ask-one-${name}`]);

		await wait(450);
		await answer();
		await vi.waitFor(() =>
			expect(sent).toEqual([`ask-one-${name}`, `ask-two-${name}`]),
		);
	},
);

it("a key held down never goes on to answer the next ask", async () => {
	const sent: string[] = [];
	await app(merge("ask-repeat-1"), (input) => {
		sent.push((input as { params: { askId: string } }).params.askId);
		return { outcome: "answered" };
	});
	await press("y", { altKey: true, code: "KeyY" });
	await act(async () => page.asks([merge("ask-repeat-2")]));
	await wait(450);
	await press("y", { altKey: true, code: "KeyY", repeat: true });
	await wait(50);
	expect(sent).toEqual(["ask-repeat-1"]);
	expect(q("ask-dock")?.dataset.askId).toBe("ask-repeat-2");
});

/** An agent's command PrismaLens can hold, answered with what the server says it keeps. */
const always = async (askId: string, reply: object) => {
	const notices: {
		title?: unknown;
		description?: unknown;
		action?: { props: { "data-testid"?: string; onClick: () => void } };
	}[] = [];
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		notices.push(t as never);
		return { id: "n", dismiss: () => {}, update: () => {} };
	});
	const removed: string[] = [];
	await renderWithApp(
		<Dock
			ask={{
				...merge(askId),
				source: { kind: "agent" },
				title: "npm test",
				permission: {
					toolKind: "execute",
					command: "npm test",
					options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
					allow: { kind: "command", rule: "npm test", label: "npm test" },
				},
			}}
		/>,
		{
			api: {
				"threads.asks": () => ({ asks: [] }),
				"operator.whoami": () => ({
					via: "local",
					scopes: ["admin:access"],
					reason: null,
				}),
				"investigations.answerAsk": () => reply,
				"allowances.remove": (req: { params: Record<string, string> }) => {
					removed.push(req.params.id ?? "");
					return [];
				},
			},
		},
	);
	await vi.waitFor(() => expect(q("ask-dock-always")).not.toBeNull());
	await act(async () => q("ask-dock-always")?.click());
	await vi.waitFor(() => expect(q("ask-dock-chosen")).not.toBeNull());
	await wait(50);
	return { notices, removed };
};

const RULE = "11111111-1111-4111-8111-111111111111";
const standing = (id: string | null, place: "project" | "thread") => ({
	outcome: "approved",
	standing: { kind: "command", label: "npm test", id, place },
});

it.each(["project", "thread"] as const)(
	"says what an Always allow now covers in this %s, and Undo removes that rule",
	async (place) => {
		const { notices, removed } = await always(
			`ask-undo-${place}`,
			standing(RULE, place),
		);
		expect(notices.map((n) => [n.title, n.description])).toEqual([
			["Always allowed", `Every npm test command in this ${place}`],
		]);
		const undo = notices[0]?.action;
		expect(undo?.props["data-testid"]).toBe("always-undo");
		expect(removed).toEqual([]);
		await act(async () => undo?.props.onClick());
		await vi.waitFor(() => expect(removed).toEqual([RULE]));
	},
);

it("offers no Undo for a rule that was held already", async () => {
	const { notices } = await always("ask-held", standing(null, "project"));
	expect(notices.map((n) => [n.title, n.description, n.action])).toEqual([
		["Always allowed", "Every npm test command in this project", undefined],
	]);
});

it("says nothing when the server holds no standing yes", async () => {
	const { notices } = await always("ask-none", { outcome: "approved" });
	expect(notices).toEqual([]);
});
