// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useHarnesses } from "./use-settings-orpc";

it("reads again while an isolated instance is being checked, and stops once it is done", async () => {
	const read = vi
		.fn()
		.mockReturnValueOnce({ harnesses: [], instances: [{ checking: true }] })
		.mockReturnValue({ harnesses: [], instances: [{}] });
	const hook = await renderHookWithApp(() => useHarnesses(), {
		api: { "settings.harnesses.getHarnesses": read },
	});
	await act(async () => {
		await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2), {
			timeout: 4_000,
		});
	});
	await act(() => new Promise((resolve) => setTimeout(resolve, 2_300)));
	expect(read).toHaveBeenCalledTimes(2);
	await hook.unmount();
}, 10_000);
