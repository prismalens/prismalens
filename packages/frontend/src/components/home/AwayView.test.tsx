// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AttentionEvent,
	AwayView as AwayData,
} from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { eventWords } from "@/lib/attention/notify-rules";
import { AwayFold, currentEvent, digestLines, kindStatus } from "./AwayView";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const thread = (id: string) => ({ thread: { id }, events: [] });
const data = (since: string | null) =>
	({
		since,
		long: false,
		groups: [
			{ root: { id: "a" }, threads: [thread("a"), thread("a1")] },
			{ root: { id: "b" }, threads: [thread("b")] },
		],
	}) as unknown as AwayData;

describe("Home's folded away view (sheet §1, #1101 category 3)", () => {
	it("is one closed mark with the count, naming what changed in its label", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<AwayFold data={data(null)} now={0} onOpen={() => {}} />
				</TooltipProvider>,
			),
		);
		const line = container.querySelector('[data-testid="away-fold"]');
		// The fold is a mark and its count, its words in the label (the commit making it a mark).
		expect(line?.textContent).toBe("3");
		expect(line?.getAttribute("aria-label")).toBe("3 threads changed");
		expect(line?.getAttribute("aria-expanded")).toBe("false");
	});

	it("opens the list only when clicked", async () => {
		const onOpen = vi.fn();
		await act(async () =>
			root.render(
				<TooltipProvider>
					<AwayFold data={data(null)} now={0} onOpen={onOpen} />
				</TooltipProvider>,
			),
		);
		expect(onOpen).toHaveBeenCalledTimes(0);
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="away-fold"]')
				?.click(),
		);
		expect(onOpen).toHaveBeenCalledTimes(1);
	});
});

describe("Home's what changed", () => {
	const event = (threadId: string, kind: string, at: string) => ({
		id: `${threadId}-${kind}`,
		threadId,
		kind,
		detail: null,
		resetsAt: null,
		at,
		readAt: null,
		thread: {
			id: threadId,
			incident: null,
			cause: null,
			answer: null,
			error: null,
		},
	});
	const entry = (
		id: string,
		title: string,
		status: string,
		events: ReturnType<typeof event>[],
	) => ({
		thread: { id, title, status, incident: null },
		events,
	});
	const away = (threads: ReturnType<typeof entry>[]) =>
		({
			since: null,
			long: false,
			groups: [{ root: { id: "r" }, threads }],
		}) as unknown as AwayData;

	it("shows each changed thread once, newest first", () => {
		const lines = digestLines(
			away([
				entry("a", "A", "done", [
					event("a", "finished", "2026-11-24T10:00:00.000Z"),
				]),
				entry("b", "B", "done", [
					event("b", "finished", "2026-11-24T10:01:00.000Z"),
				]),
				entry("c", "C", "done", [
					event("c", "finished", "2026-11-24T10:02:00.000Z"),
				]),
				entry("d", "D", "done", [
					event("d", "finished", "2026-11-24T10:03:00.000Z"),
				]),
			]),
		);
		expect(lines.map((l) => l.id)).toEqual(["d", "c", "b", "a"]);
	});

	describe("a pl_tell_user note on Home", () => {
		const ev = (kind: AttentionEvent["kind"], detail: string | null) =>
			({
				id: kind,
				threadId: "t",
				kind,
				detail,
				readAt: null,
				thread: { id: "t", answer: "Merged the fix.", cause: null },
			}) as unknown as AttentionEvent;

		it("leads a finished thread's card with the note's own words, and keeps the thread's status", () => {
			const events = [
				ev("finished", null),
				ev("note", "Kept the old API; see the PR."),
			];
			const lead = currentEvent(events, "done");
			expect(lead?.kind).toBe("note");
			expect(eventWords(lead as AttentionEvent)).toEqual({
				word: "Note",
				detail: "Kept the old API; see the PR.",
			});
			expect(kindStatus("note", "done")).toBe("done");
		});

		it("never outranks a thread that needs you", () => {
			const events = [ev("note", "FYI"), ev("needs_you", "Which branch?")];
			expect(currentEvent(events, "question")?.kind).toBe("needs_you");
		});
	});
});
