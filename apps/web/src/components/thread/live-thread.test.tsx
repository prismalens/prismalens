// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const said = (seq: number, text: string): CanonicalEvent =>
	({
		kind: "operator_message",
		branchId: "main",
		seq,
		ts: "2026-01-01T00:00:00.000Z",
		text,
	}) as unknown as CanonicalEvent;
const spoke = (seq: number, text: string): CanonicalEvent =>
	({
		kind: "agent_step",
		branchId: "main",
		seq,
		ts: "2026-01-01T00:00:00.000Z",
		text,
		toolCalls: [],
	}) as unknown as CanonicalEvent;

const live = vi.hoisted(() => ({ run: {} as Record<string, unknown> }));
vi.mock("@/components/thread/useThreadRun", () => ({
	useThreadRun: () => live.run,
}));
vi.mock("@/components/agent/agent-choice", () => {
	const choice = { harnesses: [] };
	return { modelNamer: () => (id: string) => id, useAgentChoice: () => choice };
});
vi.mock("@/lib/api/hooks/use-open-thread-asks", () => {
	const none = { openAsks: [], answeredHere: new Map() };
	return { useOpenThreadAsks: () => none };
});
vi.mock("@/lib/api/hooks/use-threads-orpc", () => {
	const none = { data: undefined };
	return { useThreadStatuses: () => none };
});

import { LiveThreadProvider, useLiveThread, usePageRun } from "./live-thread";

const FIXED = {
	thread: {
		id: "x",
		status: "running",
		error: null,
		startedAt: "2026-01-01T00:00:00.000Z",
		completedAt: null,
	},
	isActive: true,
	pending: [],
	queued: [],
	asks: [],
	openAsks: null,
	window: null,
};

let root: Root;
const drawn = { page: 0, live: [] as number[] };
function Page() {
	const run = usePageRun();
	drawn.page++;
	return <p>{run.recallable.join("|")}</p>;
}
function Transcript() {
	drawn.live.push(useLiveThread().run.events.length);
	return null;
}
const PAGE = (
	<>
		<Page />
		<Transcript />
	</>
);
const box = document.createElement("div");
const stream = (events: CanonicalEvent[]) =>
	act(() => {
		live.run = { ...FIXED, events };
		// The provider redraws as its stream moves; the page it was given stays the same element.
		root.render(<LiveThreadProvider id="x">{PAGE}</LiveThreadProvider>);
	});

beforeEach(() => {
	root = createRoot(box);
	drawn.page = 0;
	drawn.live = [];
});
afterEach(() => act(() => root.unmount()));

describe("LiveThreadProvider", () => {
	it("redraws the transcript for an agent's event and leaves the page as it was", () => {
		const events = [said(1, "first"), spoke(2, "a")];
		stream(events);
		expect(drawn).toEqual({ page: 1, live: [2] });

		stream([...events, spoke(3, "b")]);
		stream([...events, spoke(3, "b"), spoke(4, "c")]);

		expect(drawn).toEqual({ page: 1, live: [2, 3, 4] });
		expect(box.textContent).toBe("first");
	});

	it("redraws the page once for an event that changes what it shows", () => {
		stream([said(1, "first")]);
		stream([said(1, "first"), said(2, "second")]);

		expect(drawn).toEqual({ page: 2, live: [1, 2] });
		expect(box.textContent).toBe("second|first");
	});
});

describe("a message joining the line", () => {
	const waiting = (ids: string[]) =>
		act(() => {
			live.run = {
				...FIXED,
				events: EVENTS,
				queued: ids.map((id) => ({ key: id, messageId: id, text: id })),
			};
			root.render(<LiveThreadProvider id="x">{PAGE}</LiveThreadProvider>);
		});
	const EVENTS = [said(1, "go")];

	it("redraws the transcript, and the page only when the line stops being empty", () => {
		waiting([]);
		const empty = drawn.page;
		waiting(["m-1"]);
		const one = drawn.page;
		waiting(["m-1", "m-2"]);

		expect([one - empty, drawn.page - one, drawn.live.length]).toEqual([
			1, 0, 3,
		]);
	});
});

describe("a thread part outside LiveThreadProvider", () => {
	it("throws and names the provider it needs", () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() =>
			act(() =>
				root.render(
					<StrictMode>
						<Page />
					</StrictMode>,
				),
			),
		).toThrow("A thread's part draws inside LiveThreadProvider");
		quiet.mockRestore();
	});
});
