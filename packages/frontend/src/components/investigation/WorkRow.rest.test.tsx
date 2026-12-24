// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { ThemeProvider } from "@/lib/providers/theme-provider";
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

it("loads the rest of the cut call only, never of the whole one beside it", async () => {
	const load = vi.fn(() => new Promise<void>(() => {}));
	const asked: string[][] = [];
	const fullOf = (item: TranscriptItem) => {
		if (item.kind !== "tools") return null;
		asked.push(item.callIds);
		return item.callIds.includes("c1") ? load : null;
	};
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () =>
		root.render(
			<ThemeProvider>
				<TooltipProvider>
					<WorkRow
						foldKey="work-rest"
						hasSteps
						items={items}
						agent="Agent"
						live={false}
						group={{ own: [step(1), step(2)], asks: [] }}
						open={new Set([1, 2])}
						flagged={new Set()}
						highlight={null}
						fullOf={fullOf}
					/>
				</TooltipProvider>
			</ThemeProvider>,
		),
	);
	const loading = Array.from(
		host.querySelectorAll('[data-testid="step"]'),
		(s) => s.textContent?.includes("Loading the rest…"),
	);
	expect(loading).toEqual([true, false]);
	expect(load).toHaveBeenCalledTimes(1);
	expect(asked.filter((ids) => ids.length !== 1)).toEqual([]);
	act(() => root.unmount());
	host.remove();
});
