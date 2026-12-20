// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useGitHosts } from "./use-app-settings-orpc";
import { useDeleteConnection } from "./use-integrations-orpc";

const token = (connectionId: string) => ({ connectionId, label: connectionId });

describe("useDeleteConnection", () => {
	it("drops only the deleted token from the host list while the host check is still running", async () => {
		let reads = 0;
		const { result } = await renderHookWithApp(
			() => ({ hosts: useGitHosts(), remove: useDeleteConnection() }),
			{
				api: {
					"sources.gitHosts": () => {
						reads += 1;
						return reads === 1
							? [{ host: "github.com", stored: [token("a"), token("b")] }]
							: new Promise(() => {});
					},
					"integrations.deleteConnection": {},
				},
			},
		);
		const stored = () =>
			result.current.hosts.data?.map((h) =>
				h.stored.map((t) => t.connectionId),
			);
		await act(() => vi.waitFor(() => expect(stored()).toEqual([["a", "b"]])));
		await act(async () => {
			await result.current.remove.mutateAsync({ id: "a" });
		});
		await act(() => vi.waitFor(() => expect(reads).toBe(2)));
		expect(stored()).toEqual([["b"]]);
	});
});
