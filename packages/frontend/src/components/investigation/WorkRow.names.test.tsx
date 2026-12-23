// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { WorkRow } from "./WorkRow";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const files = ["a", "b", "c", "d", "e", "f", "g", "h"];
const own: RunStep[] = files.map((f, i) => ({
	n: i + 1,
	callId: `c${i}`,
	title: `edit src/${f}.ts`,
	command: `edit src/${f}.ts`,
	path: `src/${f}.ts`,
	node: "edit",
	kind: "file",
	shell: false,
	verb: "Edited",
	ok: true,
	unfinished: false,
	output: "done",
	at: "2026-01-05T10:00:00.000Z",
	took: null,
	input: null,
}));
const items: TranscriptItem[] = [
	{
		kind: "tools",
		key: "tools-main-1",
		count: 8,
		summary: "Edited 8 files",
		failed: 0,
		running: 0,
		rows: [],
		callIds: own.map((s) => s.callId),
	},
];

it("names the first two of eight edited files on a work line and counts the rest", () => {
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
					live={false}
					group={{ own, asks: [] }}
					open={new Set()}
					flagged={new Set()}
					highlight={null}
				/>
			</TooltipProvider>,
		),
	);
	const words = Array.from(host.querySelectorAll("span"), (s) => s.textContent);
	expect(words).toContain("Edited a.ts, b.ts and 6 more");
	act(() => root.unmount());
	host.remove();
});
