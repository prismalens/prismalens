// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { deriveSteps } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deriveTranscript } from "@/lib/investigation-events";
import { deriveAsks } from "@/lib/run-asks";
import { Transcript } from "./Transcript";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const ASK = "00000000-0000-4000-8000-0000000000a1";
const base = (seq: number) => ({
	runId: "run-1",
	branchId: "main",
	path: [] as string[],
	seq,
	label: null,
	ts: new Date(1700000000000 + seq * 1000).toISOString(),
});
const result = (seq: number, id: string, ok: boolean): CanonicalEvent => ({
	...base(seq),
	kind: "tool_result",
	result: {
		toolCallId: id,
		name: "bash",
		ok,
		source: `make ${id}`,
		preview: ok ? "done" : "exit 1",
	},
});

/** Two commands; you were asked about the second, and it failed. */
const events = (outcome: "allowed" | "denied"): CanonicalEvent[] => [
	{
		...base(1),
		kind: "operator_message",
		text: "Release it",
		mode: "queue",
		delivered: true,
	},
	{
		...base(2),
		kind: "agent_step",
		text: "",
		toolCalls: ["one", "two"].map((id) => ({
			toolCallId: id,
			name: "bash",
			args: { command: `make ${id}` },
		})),
	},
	result(3, "one", true),
	{
		...base(4),
		kind: "permission_ask",
		askId: ASK,
		title: "Run make two",
		detail: "make two",
		toolKind: "execute",
		toolCallId: "two",
		expiresAt: new Date(1700000600000).toISOString(),
	},
	{ ...base(5), kind: "permission_answer", askId: ASK, outcome },
	result(6, "two", false),
	{ ...base(7), kind: "agent_step", text: "Finished.", toolCalls: [] },
];

it.each([
	["allowed", ["1 failed"], ["1 failed: exit 1. Show it"], "ran 2 commands"],
	["denied", [], [], "ran 1 command"],
] as const)(
	"a call you %s that failed is marked on its turn and on its line as %j",
	async (outcome, onTurn, onLine, words) => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const all = events(outcome);
		const steps = deriveSteps(all, { ended: true });
		await act(async () =>
			root.render(
				<TooltipProvider>
					<Transcript
						runId={`asked-${outcome}`}
						items={deriveTranscript(all, {
							run: { id: "run-1", status: "completed", live: false },
						})}
						agent="Agent"
						foldTurns={{ live: false }}
						steps={{
							all: steps,
							open: new Set(),
							onToggle: () => {},
							highlight: null,
							flagged: new Set(),
							asks: deriveAsks(all, steps, { live: false }),
						}}
					/>
				</TooltipProvider>,
			),
		);
		const marks = () =>
			Array.from(host.querySelectorAll('[data-testid="tools-failed"]'), (m) =>
				m.getAttribute("aria-label"),
			);
		const turn = host.querySelector<HTMLElement>('[data-testid="turn-fold"]');
		expect(turn?.textContent).toContain(words);
		expect(marks().map((m) => m?.split(":")[0])).toEqual(onTurn);
		await act(async () => turn?.click());
		expect(marks().slice(onTurn.length)).toEqual(onLine);
		act(() => root.unmount());
		host.remove();
	},
);
