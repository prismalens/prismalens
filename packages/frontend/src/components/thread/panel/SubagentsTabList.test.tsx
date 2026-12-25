// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentsTabList } from "./SubagentsTabList";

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
	vi.useRealTimers();
});

const agent = (
	sessionId: string,
	state: SubagentSummary["state"],
	startedAt: string,
	endedAt: string | null,
): SubagentSummary => ({
	sessionId,
	parentSessionId: null,
	title: `Title of ${sessionId}`,
	state,
	startedAt,
	endedAt,
});

const AGENTS = [
	agent("done", "completed", "2026-11-18T00:00:00Z", "2026-11-18T00:02:30Z"),
	agent("run-late", "running", "2026-11-18T00:06:00Z", null),
	agent("stopped", "cancelled", "2026-11-18T00:01:00Z", "2026-11-18T00:02:00Z"),
	agent("run-early", "running", "2026-11-18T00:05:00Z", null),
	agent("failed", "failed", "2026-11-18T00:07:00Z", "2026-11-18T00:08:00Z"),
];

const onOpen = vi.fn();
async function show() {
	onOpen.mockReset();
	await act(async () =>
		root.render(
			<SubagentsTabList
				subagents={AGENTS}
				harness="claude-code"
				onOpenSubagent={onOpen}
			/>,
		),
	);
}
const rows = () => [
	...container.querySelectorAll<HTMLElement>('[data-testid="subagent-item"]'),
];
const fold = () =>
	container.querySelector<HTMLElement>(
		'[data-testid="subagents-finished-toggle"]',
	);

it("lists failed first, then running oldest first, and folds the finished", async () => {
	await show();
	expect(rows().map((r) => [r.dataset.id, r.dataset.state])).toEqual([
		["failed", "failed"],
		["run-early", "running"],
		["run-late", "running"],
	]);
	expect(fold()?.textContent).toBe("Finished 2");
	expect(fold()?.getAttribute("aria-expanded")).toBe("false");
	await act(async () => fold()?.click());
	expect(
		rows()
			.slice(3)
			.map((r) => [r.dataset.id, r.dataset.state]),
	).toEqual([
		["done", "finished"],
		["stopped", "finished"],
	]);
});

it("says how long a running one has run and how long a finished one took", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-11-18T00:10:00Z"));
	await show();
	await act(async () => fold()?.click());
	const time = (id: string) =>
		rows().find((r) => r.dataset.id === id)?.lastElementChild?.textContent;
	expect(time("run-late")).toBe("4m 00s");
	expect(time("done")).toBe("2m 30s");
});

it("opens the pressed one", async () => {
	await show();
	await act(async () => rows()[1]?.click());
	expect(onOpen.mock.calls).toEqual([["run-early"]]);
});
