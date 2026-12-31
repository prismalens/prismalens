// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AskDock } from "./AskDock";
import { DockLeadProvider } from "./dock-lead";

const mockAnswerMutate = vi.fn();
const h = vi.hoisted(() => ({ sideways: true }));

vi.mock("@/lib/api/hooks/use-previews-orpc", () => ({
	usePreview: (id: string) => id === "sideways-questions" && h.sideways,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: false }),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useAnswerAsk: () => ({ mutate: mockAnswerMutate, isPending: false }),
	useAnswerSecret: () => ({ mutate: vi.fn(), isPending: false }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	h.sideways = true;
	mockAnswerMutate.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const q = <T extends HTMLElement = HTMLElement>(id: string) =>
	container.querySelector(`[data-testid="${id}"]`) as T;

const THREAD = "00000000-0000-4000-8000-000000000001";

const baseAsk = (over: Partial<PendingAsk>): PendingAsk => ({
	askId: "ask-1",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Question title",
	openedAt: "2026-11-11T10:00:00.000Z",
	...over,
});

const command = (askId: string, openedAt: string) =>
	baseAsk({
		askId,
		openedAt,
		kind: "permission",
		permission: {
			toolKind: "execute",
			command: "make release",
			options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
		},
	});

describe("several questions, one at a time", () => {
	const options = (...labels: string[]) =>
		labels.map((label) => ({ id: label.toLowerCase(), label }));
	const several = (over: Partial<PendingAsk> = {}) =>
		baseAsk({
			askId,
			title: "Before the deploy",
			questions: [
				{
					id: "env",
					prompt: "Which environment?",
					multiSelect: false,
					allowOther: true,
					required: true,
					options: options("Dev", "Prod"),
				},
				{
					id: "checks",
					prompt: "Which checks?",
					multiSelect: true,
					allowOther: false,
					required: true,
					options: options("Unit", "Lint"),
				},
				{
					id: "when",
					prompt: "When?",
					multiSelect: false,
					allowOther: false,
					required: true,
					options: options("Now", "Tonight"),
				},
			],
			...over,
		});
	let now = 0;
	let taken = 0;
	let askId = "";
	beforeEach(() => {
		taken += 1;
		askId = `ask-3q-${taken}`;
		now = 1_000;
		vi.spyOn(performance, "now").mockImplementation(() => now);
	});
	afterEach(() => vi.restoreAllMocks());

	const dock = (...asks: PendingAsk[]) =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<DockLeadProvider lead="ask" setAskWaiting={() => {}}>
						<AskDock asks={asks} threadId={THREAD} agent="Claude Code" />
						<input data-testid="composer-editor" />
					</DockLeadProvider>
				</TooltipProvider>,
			),
		);
	/** Past the moment in which a press was meant for the question before. */
	const later = () => {
		now += 401;
	};
	const shown = () => q("ask-dock-question");
	const step = () => q("ask-dock-step").textContent;
	const options3 = () => [
		...shown().querySelectorAll<HTMLButtonElement>(
			'[data-testid="ask-dock-option"]',
		),
	];
	const pressed = () => options3().map((o) => o.getAttribute("aria-pressed"));
	const tap = async (at: number) => {
		later();
		await act(async () => options3()[at]?.click());
	};
	const click = async (id: string) => {
		later();
		await act(async () => q(id).click());
	};
	const key = async (k: string, at = "ask-dock") => {
		later();
		await act(async () => {
			q(at).dispatchEvent(
				new KeyboardEvent("keydown", {
					key: k,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
	};
	const off = (id: string) => q<HTMLButtonElement>(id).disabled;
	const sent = () => mockAnswerMutate.mock.calls.map(([a]) => a);

	it("sets the questions side by side in one track, the one on screen live and the others inert", async () => {
		await dock(several());
		expect(step()).toBe("1 of 3");
		expect(
			[...q("ask-dock-track").children].map((f) => [
				f.getAttribute("aria-label"),
				f.getAttribute("data-testid"),
				f.hasAttribute("inert"),
			]),
		).toEqual([
			["Which environment?", "ask-dock-question", false],
			["Which checks?", "ask-dock-question-kept", true],
			["When?", "ask-dock-question-kept", true],
		]);
		expect(q("ask-dock-back").classList.contains("invisible")).toBe(true);
		expect(q("ask-dock-next").textContent).toBe("Next");
		expect(q("ask-dock-submit")).toBeNull();
		expect(q("ask-dock-other")).toBeNull();
	});

	it("goes on by itself on a one-pick question, by Next on a several-pick one, and sends all at the end in one call", async () => {
		await dock(several());
		await tap(1);
		expect(step()).toBe("2 of 3");
		expect(q("ask-dock-back").classList.contains("invisible")).toBe(false);
		expect(off("ask-dock-next")).toBe(false);
		await tap(0);
		await tap(1);
		expect(step()).toBe("2 of 3");
		expect(off("ask-dock-next")).toBe(false);
		await click("ask-dock-next");
		expect(step()).toBe("3 of 3");
		expect(q("ask-dock-next")).toBeNull();
		expect(q("ask-dock-submit").textContent).toBe("Send");
		expect(off("ask-dock-submit")).toBe(false);
		await tap(0);
		expect(step()).toBe("3 of 3");
		expect(sent()).toEqual([]);
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{
				id: THREAD,
				askId,
				answer: {
					kind: "question",
					answers: {
						env: { options: ["prod"] },
						checks: { options: ["unit", "lint"] },
						when: { options: ["now"] },
					},
				},
			},
		]);
	});

	it("sends nothing while a required question is missing, and brings the first missing one on screen", async () => {
		await dock(several());
		await click("ask-dock-next");
		await click("ask-dock-next");
		await tap(0);
		await click("ask-dock-submit");
		expect(sent()).toEqual([]);
		expect(step()).toBe("1 of 3");
		await tap(0);
		await click("ask-dock-next");
		expect(step()).toBe("3 of 3");
		await click("ask-dock-submit");
		expect(sent()).toEqual([]);
		expect(step()).toBe("2 of 3");
	});

	const optional = () =>
		several({
			questions: several().questions?.map((x) => ({ ...x, required: false })),
		});

	it("leaves a question left blank out of what it sends", async () => {
		await dock(optional());
		await tap(1);
		await click("ask-dock-next");
		await tap(1);
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{
				id: THREAD,
				askId,
				answer: {
					kind: "question",
					answers: {
						env: { options: ["prod"] },
						when: { options: ["tonight"] },
					},
				},
			},
		]);
	});

	it("sends a decline when every question may be left and all are blank", async () => {
		await dock(optional());
		await click("ask-dock-next");
		await click("ask-dock-next");
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{ id: THREAD, askId, answer: { kind: "decline" } },
		]);
	});

	it("Back returns to a question with its answers kept", async () => {
		await dock(several());
		await tap(1);
		await tap(1);
		await click("ask-dock-back");
		expect(step()).toBe("1 of 3");
		expect(pressed()).toEqual(["false", "true"]);
		await click("ask-dock-next");
		expect(pressed()).toEqual(["false", "true"]);
	});

	/** A drag or wheel that leaves the track showing question `on`, in a 300 px wide card. */
	const swipe = async (on: number) => {
		const track = q("ask-dock-track");
		Object.defineProperty(track, "clientWidth", {
			value: 300,
			configurable: true,
		});
		Object.defineProperty(track, "scrollLeft", {
			value: on * 300,
			writable: true,
			configurable: true,
		});
		await act(async () => {
			track.dispatchEvent(new Event("scroll"));
		});
	};
	const rest = (ms: number) =>
		act(async () => {
			vi.advanceTimersByTime(ms);
		});

	it("takes the step the track stops on, 100 ms after the last scroll", async () => {
		await dock(several());
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await swipe(1);
		await rest(99);
		expect(step()).toBe("1 of 3");
		await swipe(2);
		await rest(99);
		expect(step()).toBe("1 of 3");
		await rest(1);
		expect(step()).toBe("3 of 3");
		expect(shown().getAttribute("aria-label")).toBe("When?");
		vi.useRealTimers();
	});

	it("drops a press within 400 ms of the track stopping on another question", async () => {
		await dock(several());
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await swipe(1);
		await rest(100);
		now += 399;
		await act(async () => options3()[0]?.click());
		expect(pressed()).toEqual(["false", "false"]);
		now += 2;
		await act(async () => options3()[0]?.click());
		expect(pressed()).toEqual(["true", "false"]);
		vi.useRealTimers();
	});

	it("number keys pick from the question on screen and Enter goes on, and neither does from the message box", async () => {
		await dock(several());
		await key("2", "composer-editor");
		expect(step()).toBe("1 of 3");
		await key("2");
		expect(step()).toBe("2 of 3");
		await key("2");
		expect(pressed()).toEqual(["false", "true"]);
		await key("Enter", "composer-editor");
		expect(step()).toBe("2 of 3");
		await key("Enter");
		expect(step()).toBe("3 of 3");
		await key("1");
		await key("Enter");
		expect(sent().map((a) => a.answer)).toEqual([
			{
				kind: "question",
				answers: {
					env: { options: ["prod"] },
					checks: { options: ["lint"] },
					when: { options: ["now"] },
				},
			},
		]);
	});

	it.each([
		["a press on an option", () => act(async () => options3()[0]?.click())],
		[
			"a number key",
			() =>
				act(async () => {
					q("ask-dock").dispatchEvent(
						new KeyboardEvent("keydown", { key: "1", bubbles: true }),
					);
				}),
		],
	])(
		"%s within 400 ms of moving to another question does nothing, and works after",
		async (_case, answer) => {
			await dock(several());
			await tap(0);
			now += 399;
			await answer();
			expect(pressed()).toEqual(["false", "false"]);
			now += 2;
			await answer();
			expect(pressed()).toEqual(["true", "false"]);
		},
	);

	it("Next within 400 ms of moving to another question does nothing", async () => {
		await dock(
			several({
				questions: several().questions?.map((x) => ({
					...x,
					required: false,
				})),
			}),
		);
		await click("ask-dock-next");
		now += 399;
		await act(async () => q("ask-dock-next").click());
		expect(step()).toBe("2 of 3");
	});

	it("Back within 400 ms of moving to another question does nothing", async () => {
		await dock(several());
		await tap(0);
		now += 399;
		await act(async () => q("ask-dock-back").click());
		expect(step()).toBe("2 of 3");
	});

	it("Skip all within 400 ms of moving to another question does nothing", async () => {
		await dock(
			several({
				source: { kind: "tool", tool: "pl_ask_user", requestId: "r-1" },
			}),
		);
		await tap(0);
		now += 399;
		await act(async () => q("ask-dock-decline").click());
		expect(sent()).toEqual([]);
	});

	it("keeps the step and the answers when folded and shown again, and when paged to another ask and back", async () => {
		const other = command("ask-other", "2026-11-11T11:00:00.000Z");
		await dock(several(), other);
		await tap(1);
		await tap(0);
		await click("ask-dock-reply");
		expect(q("ask-dock-question")).toBeNull();
		await act(async () =>
			q("ask-dock-hidden").querySelector("button")?.click(),
		);
		expect(step()).toBe("2 of 3");
		expect(pressed()).toEqual(["true", "false"]);
		const page = (name: string) =>
			act(async () =>
				container.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.click(),
			);
		await page("Next ask");
		expect(q("ask-dock").dataset.askId).toBe("ask-other");
		await page("Previous ask");
		expect(step()).toBe("2 of 3");
		expect(pressed()).toEqual(["true", "false"]);
		await click("ask-dock-back");
		expect(pressed()).toEqual(["false", "true"]);
	});

	it("reads Skip all when every question may be left, and declines the request", async () => {
		await dock(
			several({
				questions: several().questions?.map((x) => ({
					...x,
					required: false,
				})),
			}),
		);
		expect(q("ask-dock-decline").textContent).toBe("Skip all");
		await click("ask-dock-decline");
		expect(sent().map((a) => a.answer)).toEqual([{ kind: "decline" }]);
	});

	it("offers Skip all when an agent needs an answer too", async () => {
		await dock(several());
		expect(q("ask-dock-decline").textContent).toBe("Skip all");
		await click("ask-dock-decline");
		expect(sent().map((a) => a.answer)).toEqual([{ kind: "decline" }]);
	});
});

describe("with the preview off", () => {
	beforeEach(() => {
		h.sideways = false;
		localStorage.clear();
	});

	it("stacks the questions, each with its own field, and keeps nothing in the browser", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<AskDock
						asks={[
							{
								askId: "stacked",
								threadId: THREAD,
								kind: "question",
								requiresHost: false,
								source: { kind: "agent" },
								title: "Before the deploy",
								openedAt: "2026-11-11T10:00:00.000Z",
								questions: ["Env", "When"].map((prompt) => ({
									id: prompt.toLowerCase(),
									prompt,
									multiSelect: false,
									allowOther: true,
									options: [{ id: `${prompt}-a`, label: "A" }],
								})),
							},
						]}
						threadId={THREAD}
						agent="Claude Code"
					/>
				</TooltipProvider>,
			),
		);
		expect(q("ask-dock-track")).toBeNull();
		expect(q("ask-dock-step")).toBeNull();
		expect(
			container.querySelectorAll('[data-testid="ask-dock-other"]').length,
		).toBe(2);
		for (const option of container.querySelectorAll<HTMLElement>(
			'[data-testid="ask-dock-option"]',
		))
			await act(async () => option.click());
		await act(async () => q("ask-dock-submit").click());
		expect(mockAnswerMutate.mock.calls.map(([sent]) => sent.answer)).toEqual([
			{
				kind: "question",
				answers: { env: { options: ["Env-a"] }, when: { options: ["When-a"] } },
			},
		]);
		expect(localStorage.length).toBe(0);
	});
});
