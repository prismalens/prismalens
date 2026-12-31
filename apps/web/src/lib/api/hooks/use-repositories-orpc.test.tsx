// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useAllRepositories } from "./use-repositories-orpc";

const makeRow = (i: number) => ({
	id: `r${i}`,
	fullName: `acme/repo-${i}`,
	url: `C:/work/repo-${i}`,
	subPath: null,
	iconUrl: null,
	syncBranch: null,
	sourceKind: "folder",
	plain: false,
	services: [],
});

describe("useAllRepositories failure handling (COMP1)", () => {
	it("sets partial false and settled true when the first page rejects, and recovers on failure.retry()", async () => {
		let fail = true;
		const { result } = await renderHookWithApp(() => useAllRepositories(), {
			api: {
				"repositories.list": () => {
					if (fail) throw new Error("server down");
					return { data: [makeRow(0)], total: 1 };
				},
			},
		});

		await vi.waitFor(() => {
			expect(result.current.failure).not.toBeNull();
		});
		expect(result.current.failure?.partial).toBe(false);
		expect(result.current.settled).toBe(true);
		expect(result.current.data).toBeUndefined();

		fail = false;
		act(() => result.current.failure?.retry());

		await vi.waitFor(() => {
			expect(result.current.data?.data.length).toBe(1);
		});
		expect(result.current.data?.data.map((r) => r.id)).toEqual(["r0"]);
		expect(result.current.data?.total).toBe(1);
		expect(result.current.failure).toBeNull();
		expect(result.current.settled).toBe(true);
	});

	it("keeps page 1 rows and sets partial true and settled true when the second page rejects", async () => {
		const page1 = Array.from({ length: 100 }, (_, i) => makeRow(i));
		const { result } = await renderHookWithApp(() => useAllRepositories(), {
			api: {
				"repositories.list": ({ query }) => {
					if (Number(query.offset ?? 0) === 0) {
						return { data: page1, total: 150 };
					}
					throw new Error("page 2 failed");
				},
			},
		});

		await vi.waitFor(() => {
			expect(result.current.failure).not.toBeNull();
		});
		expect(result.current.data?.data.map((r) => r.id)).toEqual(
			page1.map((r) => r.id),
		);
		expect(result.current.data?.total).toBe(150);
		expect(result.current.failure?.partial).toBe(true);
		expect(result.current.settled).toBe(true);
	});
});
