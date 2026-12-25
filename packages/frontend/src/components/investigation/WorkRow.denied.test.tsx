// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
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
	output: ok ? "done" : null,
	at: "2026-01-05T10:00:00.000Z",
	took: null,
	input: null,
});
const denied: AskRecord = {
	askId: "a2",
	title: "Run make 2",
	detail: "make 2",
	input: null,
	server: null,
	at: "2026-01-05T10:00:00.000Z",
	clamped: false,
	state: "denied",
};
const items: TranscriptItem[] = [
	{
		kind: "tools",
		key: "tools-main-1",
		count: 2,
		summary: "Ran 2 commands",
		failed: 0,
		running: 0,
		rows: [],
		callIds: ["c1", "c2"],
	},
];

it("counts one step done in a live turn and leaves the one you declined to its own line", () => {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<TooltipProvider>
				<WorkRow
					foldKey="work-start"
					hasSteps
					items={items}
					agent="Agent"
					live
					group={{
						own: [step(1, true), step(2, null)],
						asks: [undefined, denied],
					}}
					open={new Set()}
					flagged={new Set()}
					highlight={null}
				/>
			</TooltipProvider>,
		),
	);
	const words = Array.from(host.querySelectorAll("span"), (s) => s.textContent);
	expect(words).toContain("1 step done");
	expect(words.join(" ")).not.toContain("declined");
	act(() => root.unmount());
	host.remove();
});
