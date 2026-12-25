// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";
import { renderHookWithApp } from "@/test/render";
import { useTranscriptJumps } from "./use-transcript-jumps";

const KEY = "run:7";

const items = [
	{
		key: KEY,
		event: {
			kind: "tool_result",
			seq: 7,
			result: { toolCallId: "call-4" },
		},
	},
];

const win = {
	source: "server",
	items,
	jumpTo: async () => {},
} as unknown as ThreadWindow;

const steps = [{ n: 4, callId: "call-4" }] as unknown as RunStep[];

async function open(holdLanding: boolean) {
	const { result } = await renderHookWithApp(() => {
		const [opened, setOpened] = useState<ReadonlySet<number>>(new Set([2]));
		return {
			...useTranscriptJumps(win, steps, KEY, setOpened, holdLanding),
			opened,
		};
	});
	return result;
}

describe("useTranscriptJumps on a tool result", () => {
	it("opening at the first unseen event targets it without opening or highlighting its step", async () => {
		const result = await open(false);

		expect(result.current.target?.key).toBe(KEY);
		expect([...result.current.opened]).toEqual([2]);
		expect(result.current.highlight).toBeNull();
	});

	it("opening from a link targets it, opens its step and highlights it", async () => {
		const result = await open(true);

		expect(result.current.target?.key).toBe(KEY);
		expect([...result.current.opened]).toEqual([2, 4]);
		expect(result.current.highlight).toBe(4);
	});
});
