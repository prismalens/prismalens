// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useSettleThread, useThreads } from "./use-threads-orpc";

it("a Settle hands back the states for Undo while the thread list is still reloading", async () => {
	const lists = vi.fn();
	const previous = [{ id: "t1", settledAt: null }];
	const { result } = await renderHookWithApp(
		() => ({
			list: useThreads({ repositoryId: "r1" }),
			settle: useSettleThread(),
		}),
		{
			api: {
				"threads.list": () => {
					lists();
					// The first load answers; the reload after Settle never does.
					return lists.mock.calls.length === 1
						? { items: [], total: 0 }
						: new Promise(() => {});
				},
				"threads.settle": () => ({ ids: ["t1"], previous }),
			},
		},
	);
	await waitForUi(() => expect(result.current.list.isSuccess).toBe(true));
	const onSuccess = vi.fn();

	await act(async () =>
		result.current.settle.mutate({ id: "t1", settled: true }, { onSuccess }),
	);

	await waitForUi(() => expect(onSuccess).toHaveBeenCalledTimes(1));
	expect(onSuccess.mock.calls[0]?.[0]).toEqual({ ids: ["t1"], previous });
	expect(lists).toHaveBeenCalledTimes(2);
});
