// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useUpdateThreadContextSettings } from "./use-app-settings-orpc";

const { updateThreadContextSpy } = vi.hoisted(() => ({
	updateThreadContextSpy: vi
		.fn()
		.mockImplementation((input) => Promise.resolve(input)),
}));

vi.mock("../orpc-client", () => ({
	orpc: {
		settings: {
			threadContext: {
				get: {
					queryKey: () => ["settings", "threadContext"],
				},
				update: {
					call: updateThreadContextSpy,
				},
			},
		},
	},
}));

beforeEach(() => {
	updateThreadContextSpy.mockClear();
});

describe("use-app-settings-orpc", () => {
	it("sends merged cached editor on thread context update and defaults to system when uncached", async () => {
		const cachedHook = await renderHookWithApp(() =>
			useUpdateThreadContextSettings(),
		);
		cachedHook.queryClient.setQueryData(["settings", "threadContext"], {
			prStatus: true,
			editor: "vscode",
		});
		await act(async () => {
			cachedHook.result.current.mutate({ prStatus: false });
		});
		expect(updateThreadContextSpy).toHaveBeenCalledWith({
			prStatus: false,
			editor: "vscode",
			rerunChecks: false,
			prDraft: false,
			prSettle: true,
			prLinks: "panel",
			prProjects: {},
		});
		await cachedHook.unmount();

		const emptyHook = await renderHookWithApp(() =>
			useUpdateThreadContextSettings(),
		);
		await act(async () => {
			emptyHook.result.current.mutate({ prStatus: false });
		});
		expect(updateThreadContextSpy).toHaveBeenCalledWith({
			prStatus: false,
			editor: "system",
			rerunChecks: false,
			prDraft: false,
			prSettle: true,
			prLinks: "panel",
			prProjects: {},
		});
		await emptyHook.unmount();
	});
});
