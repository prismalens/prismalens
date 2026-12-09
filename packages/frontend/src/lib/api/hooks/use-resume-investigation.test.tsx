// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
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
});
