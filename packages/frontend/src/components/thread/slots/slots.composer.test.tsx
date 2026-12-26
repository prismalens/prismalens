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
	useAnswerAsk: () => ({ mutateAsync: vi.fn() }),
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
function Probe({ asks }: { asks: PendingAsk[] }) {
	slots = useComposerSlots({
		threadId: "t1",
		asks,
		live: true,
	} as unknown as SlotContext);
	return <>{slots.dock?.map((d) => d && <div key={d.id}>{d.node}</div>)}</>;
}

beforeEach(async () => {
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

it("says the box takes your own answer while the question on screen does", async () => {
	await act(async () => h.show("a"));
	expect(slots.typing).toEqual({ hint: "Type your own answer" });
});

it.each([
	["a question that takes no words of your own", "b"],
	["a folded dock", null],
])("says nothing of the box over %s", async (_case, shown) => {
	await act(async () => h.show("a"));
	await act(async () => h.show(shown));
	expect(slots.typing).toBeNull();
});
