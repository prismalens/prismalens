// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveSteps } from "@/components/run/run-steps";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	deriveTranscript,
	type TranscriptItem,
} from "@/lib/investigation-events";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import { Transcript } from "./Transcript";
import { WorkRow } from "./WorkRow";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: ReactNode; to: string }) => (
		<a href={to}>{children}</a>
	),
}));
// The turn's file totals come from the API, which these tests leave alone.
vi.mock("@/components/thread/diff/use-scoped-changes", () => ({
	useScopedChanges: () => ({ data: undefined }),
	useTurnChanges: () => ({ data: undefined }),
}));
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

const all = (id: string) =>
	Array.from(host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
const press = (id: string) =>
	act(async () => {
		const el = all(id)[0];
		if (!el) throw new Error(`No ${id} to press`);
		el.click();
	});
const draw = (ui: ReactNode) =>
	act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<ThemeProvider>
					<TooltipProvider>{ui}</TooltipProvider>
				</ThemeProvider>
			</QueryClientProvider>,
		),
	);

const at = (seq: number) => ({
	runId: "run-1",
	branchId: "main",
	path: [] as string[],
	seq,
	ts: new Date(1700000000000 + seq * 1000).toISOString(),
});

/** A finished turn: one command, then two more, each stretch after the agent's words. */
function record(): CanonicalEvent[] {
	let seq = 0;
	const said = (text: string, ids: string[] = []): CanonicalEvent => ({
		...at(++seq),
		kind: "agent_step",
		label: null,
		text,
		toolCalls: ids.map((id) => ({
			toolCallId: id,
			name: "bash",
			args: { command: `make ${id}` },
		})),
	});
	const done = (id: string): CanonicalEvent => ({
		...at(++seq),
		kind: "tool_result",
		label: null,
		result: {
			toolCallId: id,
			name: "bash",
			ok: true,
			source: `make ${id}`,
			preview: `out ${id}`,
		},
	});
	return [
		{
			...at(++seq),
			kind: "operator_message",
			label: null,
			text: "Check it",
			mode: "queue",
			delivered: true,
		},
		said("Looking first.", ["one"]),
		done("one"),
		said("Now two more.", ["two", "three"]),
		done("two"),
		done("three"),
		said("All fine."),
	];
}

function Finished({ runId }: { runId: string }) {
	const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
	const events = record();
	return (
		<Transcript
			runId={runId}
			items={deriveTranscript(events, {
				run: { id: runId, status: "completed", live: false },
			})}
			agent="Agent"
			foldTurns={{ live: false }}
			steps={{
				all: deriveSteps(events, { ended: true }),
				open,
				onToggle: (n) => setOpen((s) => new Set(s).add(n)),
				highlight: null,
				flagged: new Set<number>(),
			}}
		/>
	);
}

describe("an opened finished turn", () => {
	it("shows the agent's words and one closed line per stretch of work, a lone step as itself, in no scroll box", async () => {
		await draw(<Finished runId="opened-a" />);
		await press("turn-fold");
		expect(host.textContent).toContain("Looking first.");
		expect(host.textContent).toContain("Now two more.");
		expect(all("tools-expand")).toHaveLength(1);
		expect(all("step-title").map((e) => e.textContent)).toEqual(["make one"]);
		expect(all("fold-area")).toHaveLength(0);
	});

	it("shows a line's steps once it is opened, and a step's body only once pressed", async () => {
		await draw(<Finished runId="opened-b" />);
		await press("turn-fold");
		await press("tools-expand");
		expect(all("step-title").map((e) => e.textContent)).toEqual([
			"make one",
			"make two",
			"make three",
		]);
		expect(all("step-body")).toHaveLength(0);
		await press("step-toggle");
		expect(all("step-body")).toHaveLength(1);
		expect(all("step-output").map((e) => e.textContent)).toEqual(["out one"]);
	});

	it("shows a stretch of one thought as that thought's own row", async () => {
		await draw(
			<ul>
				<WorkRow
					hasSteps
					foldKey="work-start"
					items={[
						{ kind: "thought", key: "thought-1", seconds: 4, text: "Hmm." },
					]}
					agent="Agent"
					live={false}
					open={new Set()}
					flagged={new Set()}
					highlight={null}
				/>
			</ul>,
		);
		expect(all("transcript-thought")).toHaveLength(1);
		expect(all("tools-expand")).toHaveLength(0);
	});
});

describe("an opened long run of work", () => {
	const size = (name: "scrollHeight" | "clientHeight", px: number) =>
		vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(px);
	afterEach(() => vi.restoreAllMocks());

	it.each([
		[
			"taller than half the view scrolls in one box of that height",
			900,
			"400px",
			"true",
		],
		["that fits half the view has no box of its own", 300, "", undefined],
	])("%s", async (_case, height, cap, capped) => {
		size("clientHeight", 800);
		size("scrollHeight", height);
		const items: TranscriptItem[] = Array.from({ length: 12 }, (_, i) => [
			{ kind: "prose" as const, key: `main-${i * 2 + 1}`, text: `Said ${i}` },
			{
				kind: "thought" as const,
				key: `thought-main-${i * 2 + 2}`,
				seconds: 3,
				text: "Hmm.",
			},
		]).flat();
		await draw(
			<Transcript items={items} agent="Agent" runId={`long-run-${height}`} />,
		);
		expect(all("fold-area")).toHaveLength(0);
		await press("run-fold");
		expect(all("fold-area")).toHaveLength(1);
		const box = all("fold-area")[0]?.querySelector("section");
		expect(box?.style.maxHeight).toBe(cap);
		expect(box?.dataset.capped).toBe(capped);
		expect(box?.classList.contains("overflow-y-auto")).toBe(capped === "true");
	});
});
