// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useComposerSlots } from "./slots.composer";
import type { LaneSlots, SlotContext } from "./types";

const h = vi.hoisted(() => ({
	answer: vi.fn(async (_: unknown) => undefined),
	show: (_: string | null) => {},
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => () => Promise.resolve(),
	useRouterState: () => undefined,
}));
vi.mock("@/components/agent/agent-choice", () => ({
	useAgentChoice: () => ({ harnesses: [] }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useInvestigation: () => ({ data: { harness: "opencode" } }),
	useAnswerAsk: () => ({ mutateAsync: h.answer }),
	useAnsweredHere: () => [],
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useRepository: () => ({ data: undefined }),
}));
vi.mock("@/components/thread/composer/QuotePopover", () => ({
	QuotePopover: () => null,
}));
vi.mock("@/components/thread/composer/QuoteIn", () => ({
	QuoteIn: () => null,
}));
// The pager's card on screen is the dock's own; the test names it.
vi.mock("@/components/thread/composer/AskDock", () => ({
	AskDock: ({ onShown }: { onShown: (id: string | null) => void }) => {
		h.show = onShown;
		return <span data-testid="dock" />;
	},
	DecidedList: () => null,
}));

const question = (askId: string, allowOther: boolean): PendingAsk => ({
	askId,
	threadId: "t1",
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
			allowOther,
			required: false,
			options: [{ id: "Brief", label: "Brief" }],
		},
	],
});

let host: HTMLDivElement;
let root: Root;
let slots: LaneSlots;
/** What the box asks before it sends: the lane's own say over these words. */
const sent = (env: never) =>
	slots.interceptor?.(env, ...([] as unknown as [never, never]));

function Probe({ asks }: { asks: PendingAsk[] }) {
	slots = useComposerSlots({
		threadId: "t1",
		asks,
		live: true,
	} as unknown as SlotContext);
	return <>{slots.dock?.map((d) => d && <div key={d.id}>{d.node}</div>)}</>;
}

const envelope = (over: object = {}) =>
	({
		text: " Keep a Changelog ",
		attachments: [],
		quotes: [],
		references: [],
		...over,
	}) as never;

beforeEach(async () => {
	h.answer.mockClear();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () =>
		root.render(<Probe asks={[question("a", true), question("b", false)]} />),
	);
	await vi.waitFor(() =>
		expect(host.querySelector('[data-testid="dock"]')).not.toBeNull(),
	);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

it("sends typed words as the answer to the question on screen", async () => {
	await act(async () => h.show("a"));
	expect(slots.typing).toEqual({
		hint: "Type your own answer",
		sendLabel: "Send answer",
	});
	expect(await sent(envelope())).toEqual({ result: "sent" });
	expect(h.answer.mock.calls).toEqual([
		[
			{
				id: "t1",
				askId: "a",
				answer: {
					kind: "question",
					answers: { q0: { options: [], other: "Keep a Changelog" } },
				},
			},
		],
	]);
});

it("leaves words sent with a file to be a message", async () => {
	await act(async () => h.show("a"));
	expect(await sent(envelope({ attachments: [{ id: "f" }] }))).toBeNull();
	expect(h.answer).not.toHaveBeenCalled();
});

it.each([
	["a question that takes no words of your own", "b"],
	["a folded dock", null],
])("answers nothing from the box over %s", async (_case, shown) => {
	await act(async () => h.show(shown));
	expect(slots.typing).toBeNull();
	expect(slots.interceptor).toBeNull();
});
