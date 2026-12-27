// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useHarnesses } from "./use-settings-orpc";

afterEach(() => {
	vi.useRealTimers();
});

it("reads again while an isolated instance is being checked, and stops once it is done", async () => {
	vi.useFakeTimers();
	const read = vi
		.fn()
		.mockReturnValueOnce({ harnesses: [], instances: [{ checking: true }] })
		.mockReturnValue({ harnesses: [], instances: [{}] });
	const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
	const hook = await renderHookWithApp(() => useHarnesses(), {
		api: { "settings.harnesses.getHarnesses": read },
	});
	await advance(100);
	expect(read).toHaveBeenCalledTimes(1);
	await advance(2_000);
	expect(read).toHaveBeenCalledTimes(2);
	await advance(10_000);
	expect(read).toHaveBeenCalledTimes(2);
	await hook.unmount();
});
