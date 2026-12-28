// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import type { ThreadStatusInfo } from "@prismalens/wire";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettleDialog } from "@/components/shell/SettleDialog";
import { renderWithApp } from "@/test/render";
import { SettledLine } from "./SettledLine";
import { useSettled } from "./use-settled";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/hooks/use-threads-orpc", async (original) => ({
	...(await original<typeof import("@/lib/api/hooks/use-threads-orpc")>()),
	useSettleThread: () => ({
		mutateAsync: send,
		isError: false,
		isPending: false,
		error: null,
	}),
}));

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
const previous = [{ id: "t-1", settledAt: null, settleActionId: "act-1" }];
const NONE = { info: { status: "done" } as ThreadStatusInfo, readAt: 0 };

/** The page's part: Settle's dialog, and the line while the thread is settled. */
function Page() {
	const settle = useSettled("t-1", NONE, undefined, false);
	return (
		<>
			<SettleDialog
				thread={{ id: "t-1", title: "T" }}
				onClose={() => {}}
				onSettled={settle.onSettled}
			/>
			{settle.settled && (
				<SettledLine
					threadId="t-1"
					settled={settle.settled}
					undo={settle.undo}
					onReopened={settle.onReopened}
					onFocusLost={() => {}}
				/>
			)}
		</>
	);
}
const line = () => document.querySelector('[data-testid="settled-line"]');
const button = () =>
	document.querySelector<HTMLButtonElement>(
		'[data-testid="settled-line-reopen"]',
	);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setSystemTime(T0);
	send.mockReset().mockResolvedValueOnce({
		ids: ["t-1"],
		previous,
		undoUntil: new Date(T0 + 8000).toISOString(),
		ended: { wakes: 0, watches: 1, running: 0, commands: 0, worktrees: [] },
	});
	await renderWithApp(<Page />, {
		api: {
			"threads.settlePreview": {
				wakes: 0,
				watches: 1,
				running: 0,
				commands: 0,
				worktrees: [],
			},
		},
	});
	await act(async () => vi.advanceTimersByTimeAsync(50));
	send.mockResolvedValue({});
});
afterEach(() => vi.useRealTimers());

it("settles at once, with no dialog, when no live work stops", () => {
	expect(document.querySelector('[data-testid="settle-dialog"]')).toBeNull();
	expect(send.mock.calls).toEqual([[{ id: "t-1", settled: true }]]);
});

it("offers Undo with what will end, and sends back the state Settle answered", async () => {
	expect(line()?.textContent).toMatch(
		/^Settledby you at .*Will end 1 pull request watchUndo$/,
	);
	await act(async () => button()?.click());
	expect(send.mock.lastCall).toEqual([
		{ id: "t-1", settled: false, restore: previous },
	]);
	expect(line()).toBeNull();
});

it("turns Undo into Reopen when the server's deadline passes, and still says what will end until the server has ended it", async () => {
	await act(async () => vi.advanceTimersByTimeAsync(8100));
	expect(line()?.textContent).toMatch(/Will end 1 pull request watchReopen$/);
	await act(async () => button()?.click());
	expect(send.mock.lastCall).toEqual([
		{ id: "t-1", settled: false, onlyIf: "act-1" },
	]);
});

it("reopens the thread when Undo reaches the server too late", async () => {
	send.mockReset();
	send
		.mockRejectedValueOnce(
			new ORPCError("CONFLICT", { data: { reason: "ended" } }),
		)
		.mockResolvedValueOnce({});
	await act(async () => button()?.click());
	expect(send.mock.calls.map(([sent]) => sent)).toEqual([
		{ id: "t-1", settled: false, restore: previous },
		{ id: "t-1", settled: false, onlyIf: "act-1" },
	]);
	expect(line()).toBeNull();
});

it("leaves a newer settle alone: the line stays and says so", async () => {
	send.mockReset();
	send.mockRejectedValue(
		new ORPCError("CONFLICT", { data: { reason: "changed" } }),
	);
	await act(async () => button()?.click());
	expect(line()?.querySelector('[role="alert"]')?.textContent).toBe(
		"Settled again since. Try again.",
	);
	expect(send).toHaveBeenCalledTimes(1);
});
