// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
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
		await waitForUi(() => expect(stored()).toEqual([["a", "b"]]));
		await act(async () => {
			await result.current.remove.mutateAsync({ id: "a" });
		});
		await waitForUi(() => expect(reads).toBe(2));
		expect(stored()).toEqual([["b"]]);
	});

	it("stops calling a host ambiguous once the delete leaves it one token", async () => {
		let reads = 0;
		const { result } = await renderHookWithApp(
			() => ({ hosts: useGitHosts(), remove: useDeleteConnection() }),
			{
				api: {
					"sources.gitHosts": () => {
						reads += 1;
						const stored = [token("a"), token("b"), token("c")];
						return reads === 1
							? [{ host: "github.com", ambiguous: true, stored }]
							: new Promise(() => {});
					},
					"integrations.deleteConnection": {},
				},
			},
		);
		const ambiguous = () => result.current.hosts.data?.[0]?.ambiguous;
		await waitForUi(() => expect(ambiguous()).toBe(true));
		await act(async () => {
			await result.current.remove.mutateAsync({ id: "a" });
		});
		expect(ambiguous()).toBe(true);
		await act(async () => {
			await result.current.remove.mutateAsync({ id: "b" });
		});
		expect(ambiguous()).toBe(false);
	});
});
