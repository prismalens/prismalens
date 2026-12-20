// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useReferenceSearch } from "./use-references-orpc";

/** Each poll flushes inside act, so a query that settles meanwhile is not an update outside it. */
const settle = (check: () => void) =>
	vi.waitFor(async () => {
		await act(async () => {});
		check();
	});

const hit = (kind: string, id: string) => ({
	ref: { kind, id, label: id },
	why: "match",
	score: 1,
});

describe("useReferenceSearch (#1024)", () => {
	it("leaves out service hits and keeps the others in the server's order", async () => {
		const { result } = await renderHookWithApp(
			() => useReferenceSearch({ q: "a", trigger: "@" }),
			{
				api: {
					"references.search": {
						hits: [
							hit("thread", "t1"),
							hit("service", "s1"),
							hit("project", "p1"),
						],
						truncated: false,
						unavailable: [],
					},
				},
			},
		);
		await settle(() => {
			expect(result.current.data).toBeDefined();
		});
		expect(result.current.data?.hits.map((h) => h.ref.id)).toEqual([
			"t1",
			"p1",
		]);
	});
});
