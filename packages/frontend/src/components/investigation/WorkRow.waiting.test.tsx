// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import type { AskRecord } from "@/lib/run-asks";
import { WorkRow } from "./WorkRow";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const step = (n: number, ok: boolean | null): RunStep => ({
	n,
	callId: `c${n}`,
	title: `make ${n}`,
	command: `make ${n}`,
	kind: "command",
	shell: true,
	verb: "Ran",
	ok,
	unfinished: false,
	output: "",
	at: "2026-01-05T10:00:00.000Z",
	took: null,
	input: null,
});
const ask: AskRecord = {
	askId: "ask-1",
	title: "make 2",
	detail: "make 2",
	input: null,
	server: null,
	at: "2026-01-05T10:00:01.000Z",
	clamped: false,
	state: "waiting",
};
const tools = (callIds: string[], running: number): TranscriptItem => ({
	kind: "tools",
	key: "tools-main-1",
	count: callIds.length,
	summary: "ran 1 command",
	failed: 0,
	running,
	rows: [],
	callIds,
});

const drawn = async (
	items: TranscriptItem[],
	own: RunStep[],
	asks: (AskRecord | undefined)[],
) => {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	await act(async () =>
		root.render(
			<ThemeProvider>
				<TooltipProvider>
					<WorkRow
						foldKey="work-waits"
						hasSteps
						items={items}
						agent="Agent"
						live
						group={{ own, asks }}
						open={new Set()}
						flagged={new Set()}
						highlight={null}
					/>
				</TooltipProvider>
			</ThemeProvider>,
		),
	);
	return host.textContent;
};

it("says once that it waits: a command held for approval is not counted as running", async () => {
	expect(await drawn([tools(["c2"], 1)], [step(2, null)], [ask])).toBe(
		"Asked for approvalAnswer",
	);
});

it("keeps what was done before it waited", async () => {
	expect(
		await drawn(
			[tools(["c1", "c2"], 1)],
			[step(1, true), step(2, null)],
			[undefined, ask],
		),
	).toBe("Ran 1 commandAsked for approvalAnswer");
});
