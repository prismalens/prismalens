// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CommandPane } from "./CommandPane";

const mockAnswer = vi.fn();
let mockPhone = false;

vi.mock("@pierre/diffs/react", () => ({
	File: ({ file }: { file: { contents: string } }) => (
		<pre data-testid="whole">{file.contents}</pre>
	),
	WorkerPoolContextProvider: ({ children }: { children: React.ReactNode }) =>
		children,
}));
vi.mock("@/components/run/EvidenceFileView", () => ({
	CODE_STYLE: {},
	POOL: {},
}));
vi.mock("@/lib/providers/theme-provider", () => ({
	useTheme: () => ({ theme: "dark" }),
}));
vi.mock("@/hooks/use-media-query", async (actual) => ({
	...(await actual<object>()),
	useMediaQuery: () => mockPhone,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: mockAnswer, isPending: false }),
	useAnsweredHere: () => [],
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SCRIPT = Array.from({ length: 106 }, (_, i) => `echo step ${i}`).join(
	"\n",
);
const ASK = {
	askId: "a1",
	threadId: "t1",
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: SCRIPT,
	openedAt: "2026-11-11T10:00:00.000Z",
	permission: {
		toolKind: "execute",
		command: SCRIPT,
		says: "Seed the shop",
		options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
	},
} as PendingAsk;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	mockAnswer.mockReset();
	mockPhone = false;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

const q = (id: string) =>
	host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const onClose = vi.fn();
const draw = async (asks: PendingAsk[], events: object[] = []) => {
	onClose.mockReset();
	await act(async () =>
		root.render(
			<TooltipProvider>
				<CommandPane
					threadId="t1"
					askId="a1"
					asks={asks}
					events={events as never}
					agent="claude"
					onClose={onClose}
				/>
			</TooltipProvider>,
		),
	);
};

it("shows the whole command with the agent's words, and approves it from there", async () => {
	await draw([ASK]);
	expect(q("whole")?.textContent).toBe(SCRIPT);
	expect(q("command-reason")?.textContent).toBe("Seed the shop");
	expect(
		["command-decline", "command-approve"].map((id) => q(id)?.textContent),
	).toEqual(["Decline", "Approve"]);
	expect(
		q("command-decline")?.compareDocumentPosition(
			q("command-approve") as HTMLElement,
		),
	).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	await act(async () => q("command-approve")?.click());
	expect(mockAnswer.mock.calls).toEqual([
		[
			{
				id: "t1",
				askId: "a1",
				answer: { kind: "permission", decision: "approve", scope: "once" },
			},
		],
	]);
	expect(onClose).not.toHaveBeenCalled();
});

it("on a phone, where the panel covers the thread, an answer goes back to it", async () => {
	mockPhone = true;
	await draw([ASK]);
	await act(async () => q("command-decline")?.click());
	expect(mockAnswer.mock.calls[0]?.[0].answer).toEqual({
		kind: "permission",
		decision: "deny",
	});
	expect(onClose).toHaveBeenCalledTimes(1);
});

it("offers no answer once the ask is no longer open", async () => {
	await draw(
		[],
		[
			{ kind: "ask_opened", runId: "t1", ts: ASK.openedAt, ask: ASK },
			{
				kind: "permission_answer",
				runId: "t1",
				ts: ASK.openedAt,
				askId: "a1",
				outcome: "approved",
			},
		],
	);
	expect(q("whole")?.textContent).toBe(SCRIPT);
	expect(q("command-approve")).toBeNull();
	expect(q("command-decline")).toBeNull();
});
