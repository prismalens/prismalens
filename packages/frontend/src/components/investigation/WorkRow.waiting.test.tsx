// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import type { AskRecord } from "@/lib/run-asks";
import { FoldProvider, useFoldState } from "./fold-state";
import { WorkRow } from "./WorkRow";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const COMMAND = `${"make part\n".repeat(3_600)}make last`;
const step: RunStep = {
	n: 1,
	callId: "c1",
	title: "Make every part",
	command: COMMAND,
	kind: "command",
	shell: true,
	verb: "Ran",
	ok: null,
	unfinished: false,
	output: null,
	at: "2026-01-05T10:00:00.000Z",
	took: null,
	input: null,
};
const items: TranscriptItem[] = [
	{
		kind: "tools",
		key: "tools-main-1",
		count: 1,
		summary: "Ran 1 command",
		failed: 0,
		running: 1,
		rows: [],
		callIds: ["c1"],
	},
];
const ask: AskRecord = {
	askId: "a1",
	title: "Make every part",
	detail: COMMAND.slice(0, 32_768),
	input: null,
	server: null,
	at: "2026-01-05T10:00:01.000Z",
	clamped: false,
	state: "waiting",
	step: 1,
};

function Row({ ask }: { ask: AskRecord }) {
	const [open, setOpen] = useState(new Set<number>());
	return (
		<FoldProvider value={useFoldState("standard")}>
			<WorkRow
				foldKey="work-wait"
				hasSteps
				items={items}
				agent="Agent"
				live
				group={{ own: [step], asks: [ask] }}
				open={open}
				onToggle={(n) => setOpen(new Set(open.has(n) ? [] : [n]))}
				flagged={new Set()}
				highlight={null}
			/>
		</FoldProvider>
	);
}

let end = () => {};
afterEach(() => end());
function draw(ask: AskRecord) {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<ThemeProvider>
				<TooltipProvider>
					<Row ask={ask} />
				</TooltipProvider>
			</ThemeProvider>,
		),
	);
	end = () => {
		act(() => root.unmount());
		host.remove();
	};
	return (id: string) => host.querySelectorAll(`[data-testid="${id}"]`);
}

it("a request the card could not hold whole keeps its step in the thread, and the step opens to its last line", () => {
	const all = draw({ ...ask, leftOut: { chars: 3_241, inStep: true } });
	expect(all("step")).toHaveLength(1);
	expect(all("transcript-ask-ref")).toHaveLength(1);
	expect(all("step-body")).toHaveLength(0);
	act(() => (all("step-toggle")[0] as HTMLElement).click());
	expect(all("step")).toHaveLength(1);
	expect(all("step-body")[0]?.textContent).toContain("make last");
	expect(all("tools-collapse")).toHaveLength(0);
	expect(all("transcript-ask-ref")).toHaveLength(1);
});

it.each([
	["is whole in the card", ask],
	[
		"is not in its step either",
		{ ...ask, leftOut: { chars: 3_241, inStep: false } },
	],
])("a request that %s is one line in the thread", (_, given) => {
	const all = draw(given);
	expect(all("step")).toHaveLength(0);
	expect(all("transcript-ask-ref")).toHaveLength(1);
});
