// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	deriveTranscript,
	type TranscriptItem,
} from "@/lib/investigation-events";
import type { ReadingPlace } from "@/lib/reading-place";
import { Transcript } from "./Transcript";
import type { TranscriptWindow } from "./WindowedTranscript";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));
const scrolled = vi.hoisted(() => vi.fn());
// A probe list that draws every row and records where it was asked to scroll.
vi.mock("virtua", async () => {
	const { forwardRef, useImperativeHandle } = await import("react");
	return {
		Virtualizer: forwardRef(function VirtualizerProbe(
			{ children }: { children: ReactNode },
			ref,
		) {
			useImperativeHandle(ref, () => ({
				scrollToIndex: scrolled,
				findItemIndex: () => 0,
				getItemOffset: () => 0,
				getItemSize: () => 40,
				scrollOffset: 0,
				viewportSize: 800,
			}));
			return <ol>{children}</ol>;
		}),
	};
});

let host: HTMLDivElement;
let root: Root;
const mount = () => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
};
const unmount = () => {
	act(() => root.unmount());
	host.remove();
};
beforeEach(() => {
	scrolled.mockClear();
	mount();
});
afterEach(() => {
	unmount();
	vi.restoreAllMocks();
});

const frames = () =>
	act(async () => {
		for (let i = 0; i < 4; i++)
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
	});
const one = (id: string) => {
	const el = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	if (!el) throw new Error(`No ${id}`);
	return el;
};
const rowKeys = () =>
	Array.from(
		host.querySelectorAll<HTMLElement>("[data-row]"),
		(r) => r.dataset.row,
	);

async function draw(
	runId: string,
	items: TranscriptItem[],
	place: Pick<TranscriptWindow, "left" | "onPlace">,
) {
	await act(async () =>
		root.render(
			<TooltipProvider>
				<Transcript
					items={items}
					agent="Agent"
					runId={runId}
					foldTurns={{ live: false }}
					window={{
						hasBefore: false,
						hasAfter: false,
						edges: { before: "idle", after: "idle" },
						onBefore: () => {},
						onAfter: () => {},
						folded: new Map(),
						onUnfold: async () => {},
						target: null,
						messages: 1,
						onToTail: () => {},
						connection: "idle",
						unsaved: 0,
						lost: 0,
						...place,
					}}
				/>
			</TooltipProvider>,
		),
	);
	await frames();
}

const base = (seq: number) => ({
	runId: "run-1",
	branchId: "main",
	path: [] as string[],
	seq,
	label: null,
	ts: new Date(1700000000000 + seq * 1000).toISOString(),
});
const say = (seq: number, text: string, tool?: string): CanonicalEvent => ({
	...base(seq),
	kind: "agent_step",
	text,
	toolCalls: tool
		? [{ toolCallId: tool, name: "bash", args: { command: tool } }]
		: [],
});
const turn = () =>
	deriveTranscript(
		[
			{
				...base(1),
				kind: "operator_message",
				text: "Check it",
				mode: "queue",
				delivered: true,
			},
			say(2, "Looking first.", "make one"),
			{
				...base(3),
				kind: "tool_result",
				result: {
					toolCallId: "make one",
					name: "bash",
					ok: true,
					source: "make one",
					preview: "done",
				},
			},
			say(4, "All fine."),
		],
		{ run: { id: "run-1", status: "completed", live: false } },
	);

it("opens the turn that closed over the row the reader left, and lands on that row", async () => {
	await draw("place-closed", turn(), {
		left: { key: "main:2", row: "main-2", top: 33 },
	});
	expect(one("turn-fold").getAttribute("aria-expanded")).toBe("true");
	const at = rowKeys().indexOf("main-2");
	expect(host.querySelectorAll("[data-row]")[at]?.textContent).toContain(
		"Looking first.",
	);
	expect(scrolled.mock.lastCall).toEqual([at, { align: "start", offset: -33 }]);
});

it("leaves a turn closed when the reader left at its own line", async () => {
	await draw("place-line", turn(), {
		left: { key: "main:2", row: "fold-main-1:turn", top: 33 },
	});
	expect(rowKeys()).toContain("fold-main-1:turn");
	expect(one("turn-fold").getAttribute("aria-expanded")).toBe("false");
});

it.each([
	["away from the end", true],
	["at the end", false],
])(
	"keeps how far a long run's own box was scrolled with the thread %s, and puts it back on return",
	async (at, away) => {
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
			1900,
		);
		const items: TranscriptItem[] = Array.from({ length: 12 }, (_, i) => [
			{ kind: "prose" as const, key: `main-${i * 2 + 1}`, text: `Said ${i}` },
			{
				kind: "thought" as const,
				key: `thought-main-${i * 2 + 2}`,
				seconds: 3,
				text: "Hmm.",
			},
		]).flat();
		const places: (ReadingPlace | null)[] = [];
		await draw(`place-box-${at}`, items, { onPlace: (p) => places.push(p) });
		await act(async () => one("run-fold").click());
		await frames();
		const box = () => {
			const el = one("fold-area").querySelector("section");
			if (!el) throw new Error("The box did not render");
			return el;
		};
		await act(async () => {
			const scroller = one("transcript-scroller");
			if (away)
				scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -900 }));
			scroller.scrollTop = away ? 200 : 1100;
			scroller.dispatchEvent(new Event("scroll"));
		});
		const row =
			one("fold-area").closest<HTMLElement>("[data-row]")?.dataset.row;
		await act(async () => {
			box().scrollTop = 250;
			box().dispatchEvent(new Event("scroll"));
		});
		const left = places.at(-1);
		expect(left?.inside).toEqual({ [row as string]: 250 });

		unmount();
		mount();
		await draw(`place-box-${at}`, items, { left });
		expect(box().scrollTop).toBe(250);
	},
);
