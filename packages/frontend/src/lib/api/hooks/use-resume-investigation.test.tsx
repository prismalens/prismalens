// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { expect, it, vi } from "vitest";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import { renderHookWithApp } from "@/test/render";
import { orpc } from "../orpc-client";
import {
	investigationKeys,
	useResumeInvestigation,
} from "./use-investigations-orpc";

it("a refused Resume re-reads the run, so a stale tab's button goes once the turn has moved on (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const queryClient = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	const invalidate = vi.spyOn(queryClient, "invalidateQueries");
	const { result } = await renderHookWithApp(() => useResumeInvestigation(), {
		queryClient,
		api: {
			"investigations.resume": () => {
				throw new Error(
					"That turn is no longer the one to resume. Reload the thread.",
				);
			},
		},
	});

	await act(async () => {
		await result.current
			.mutateAsync({ id: "run-1", turnId: "turn-1" })
			.catch(() => undefined);
	});

	const keys = invalidate.mock.calls.map(([filters]) =>
		JSON.stringify(filters?.queryKey),
	);
	expect(keys).toContain(JSON.stringify(investigationKeys.detail("run-1")));
	expect(keys).toContain(JSON.stringify(investigationKeys.lists()));
	expect(keys).toContain(JSON.stringify(orpc.threads.feed.key()));
});

it("a refused Resume says why in a toast even when the button that fired it is gone (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	toast.mockClear();
	const queryClient = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	const reason = "That turn is no longer the one to resume. Reload the thread.";
	const { result, unmount } = await renderHookWithApp(
		() => useResumeInvestigation(),
		{
			queryClient,
			api: {
				"investigations.resume": async () => {
					await new Promise((r) => setTimeout(r, 20));
					throw new Error(reason);
				},
			},
		},
	);

	result.current.mutate({ id: "run-1", turnId: "turn-1" });
	unmount();
	await vi.waitFor(() =>
		expect(toast).toHaveBeenCalledWith({
			title: "Run not resumed",
			description: reason,
			variant: "destructive",
		}),
	);
});
