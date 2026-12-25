// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { FoldProvider, useFoldState } from "./fold-state";
import { WorkRow } from "./WorkRow";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const step = (n: number): RunStep => ({
	n,
	callId: `c${n}`,
	title: `make ${n}`,
	command: `make ${n}`,
	kind: "command",
	shell: true,
	verb: "Ran",
	ok: true,
	unfinished: false,
	output: "done",
	at: "2026-01-05T10:00:00.000Z",
	took: null,
	input: null,
});
const tools = (from: number, to: number): TranscriptItem => ({
	kind: "tools",
	key: `tools-main-${from}`,
	count: to - from + 1,
	summary: "Ran commands",
	failed: 0,
	running: 0,
	rows: [],
	callIds: Array.from({ length: to - from + 1 }, (_, i) => `c${from + i}`),
});
const thought = (at: number, seconds: number): TranscriptItem => ({
	kind: "thought",
	key: `thought-main-${at}`,
	seconds,
});

function Line(p: ComponentProps<typeof WorkRow>) {
	return (
		<FoldProvider value={useFoldState("standard")}>
			<WorkRow {...p} />
		</FoldProvider>
	);
}

it("leaves out only the thoughts inside the steps it folds away", () => {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<TooltipProvider>
				<Line
					foldKey="work-long"
					hasSteps
					items={[
						thought(0, 1),
						tools(1, 15),
						thought(16, 2),
						tools(17, 40),
						thought(41, 3),
					]}
					agent="Agent"
					live={false}
					group={{
						own: Array.from({ length: 40 }, (_, i) => step(i + 1)).filter(
							(s) => s.n !== 16,
						),
						asks: [],
					}}
					open={new Set()}
					flagged={new Set()}
					highlight={null}
				/>
			</TooltipProvider>,
		),
	);
	act(() =>
		host.querySelector<HTMLElement>('[data-testid="tools-expand"]')?.click(),
	);
	expect(host.querySelector('[data-testid="steps-unfold"]')?.textContent).toBe(
		"19 more",
	);
	expect(
		Array.from(
			host.querySelectorAll('[data-testid="transcript-thought"]'),
			(t) => t.textContent,
		),
	).toEqual(["Thought for 1s", "Thought for 3s"]);
	act(() => root.unmount());
	host.remove();
});
