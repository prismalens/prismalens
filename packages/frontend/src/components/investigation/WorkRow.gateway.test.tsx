// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { FoldProvider, useFoldState } from "./fold-state";
import { WorkRow } from "./WorkRow";

const call = (key: string, failed: boolean): TranscriptItem => ({
	kind: "gateway",
	key,
	node: failed ? "failed" : "knowledge",
	name: "pl_run_status",
	outcome: failed ? "No run with that id" : "Running, 3 steps",
	failed,
	at: "2026-01-05T10:00:00.000Z",
});

function Line(p: ComponentProps<typeof WorkRow>) {
	return (
		<FoldProvider value={useFoldState("standard")}>
			<WorkRow {...p} />
		</FoldProvider>
	);
}

it("names a line of PrismaLens calls by what they were, and its failed mark opens it", () => {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<TooltipProvider>
				<Line
					foldKey="work-start"
					hasSteps
					items={[call("a", false), call("b", true)]}
					agent="Agent"
					live={false}
					open={new Set()}
					flagged={new Set()}
					highlight={null}
				/>
			</TooltipProvider>,
		),
	);
	expect(
		host.querySelector('[data-testid="tools-expand"]')?.textContent,
	).toContain("PrismaLens: 2 lookups");
	const mark = host.querySelector<HTMLElement>('[data-testid="tools-failed"]');
	expect(mark?.getAttribute("aria-label")).toBe(
		"1 failed: No run with that id. Show it",
	);
	act(() => mark?.click());
	expect(
		Array.from(
			host.querySelectorAll('[data-testid="transcript-gateway"]'),
			(r) => r.textContent,
		),
	).toEqual([
		"Checked the runRunning, 3 steps",
		"Checked the runNo run with that id",
	]);
	act(() => root.unmount());
	host.remove();
});
