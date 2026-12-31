// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { Read as ReadView } from "@/components/kit/Read";
import { renderHookWithApp, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { all, type Read, useRead } from "./read";

describe("read adapter", () => {
	it("renders the disabled slot for a disabled query @behaviour:read#disabled", async () => {
		const app = await renderHookWithApp(() =>
			useRead(
				"item",
				useQuery({
					queryKey: ["disabled"],
					queryFn: async () => [],
					enabled: false,
				}),
			),
		);
		expect(app.result.current).toEqual({ status: "disabled" });
		const view = await renderWithApp(
			<ReadView
				read={app.result.current}
				failed="Problem"
				empty="No items"
				disabled="Unavailable"
			>
				{() => "Items"}
			</ReadView>,
		);
		const wrapper = view.container.querySelector('[data-behaviour="read"]');
		expect(wrapper?.getAttribute("data-state")).toBe("disabled");
		expect(wrapper?.textContent).toBe("Unavailable");
	});

	it("keeps a first failure visible while retry is in flight @behaviour:read#first-failure", async () => {
		let release: () => void = () => {};
		const held = new Promise<string>((resolve) => {
			release = () => resolve("ok");
		});
		const queryFn = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockReturnValueOnce(held);
		const app = await renderHookWithApp(() =>
			useRead("item", useQuery({ queryKey: ["retry"], queryFn, retry: false })),
		);
		await waitForUi(() => expect(app.result.current.status).toBe("failed"));
		const failed = app.result.current;
		if (failed.status !== "failed") throw new Error("expected failed");
		expect(failed.failed).toEqual(["item"]);
		await act(() => failed.retry());
		expect(app.result.current.status).toBe("failed");
		expect(queryFn).toHaveBeenCalledTimes(2);
		await act(async () => {
			release();
			await held;
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		await waitForUi(() => expect(app.result.current.status).toBe("ready"));
	});

	it("gives failures precedence and retries only failures in declaration order @behaviour:read#precedence @behaviour:read#retry", () => {
		const order: string[] = [];
		const first = vi.fn(() => {
			order.push("first");
		});
		const second = vi.fn(() => {
			order.push("second");
		});
		const ready = vi.fn();
		const combined = all({
			first: { status: "failed", failed: ["first"], retry: first },
			pending: { status: "loading", failed: [], retry: vi.fn() },
			second: { status: "failed", failed: ["second"], retry: second },
			ready: {
				status: "ready",
				data: 1,
				empty: false,
				refetch: "ok",
				failed: [],
				retry: ready,
			},
		});
		expect(combined.status).toBe("failed");
		if (combined.status !== "failed") throw new Error("expected failed");
		expect(combined.failed).toEqual(["first", "second"]);
		combined.retry();
		expect(order).toEqual(["first", "second"]);
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenCalledTimes(1);
		expect(ready).toHaveBeenCalledTimes(0);
	});

	it("keeps cached refetch failures retryable while another read is loading", () => {
		const stale = vi.fn();
		const fresh = vi.fn();
		const pending = vi.fn();
		const combined = all({
			cached: {
				status: "ready",
				data: 1,
				empty: false,
				refetch: "failed",
				failed: ["cached"],
				retry: stale,
			},
			fresh: {
				status: "ready",
				data: 2,
				empty: false,
				refetch: "ok",
				failed: [],
				retry: fresh,
			},
			pending: { status: "loading", failed: [], retry: pending },
		});
		expect(combined.status).toBe("loading");
		if (combined.status !== "loading") throw new Error("expected loading");
		expect(combined.failed).toEqual(["cached"]);
		combined.retry();
		expect(stale).toHaveBeenCalledTimes(1);
		expect(fresh).toHaveBeenCalledTimes(0);
		expect(pending).toHaveBeenCalledTimes(0);
	});

	it("gives loading precedence over disabled", () => {
		const combined = all({
			off: { status: "disabled" },
			pending: { status: "loading", failed: [], retry: vi.fn() },
		});
		expect(combined.status).toBe("loading");
		if (combined.status !== "loading") throw new Error("expected loading");
		expect(combined.failed).toEqual([]);
	});

	it("reports keyed data, cached failures and retries only failed refetches", () => {
		const stale = vi.fn();
		const fresh = vi.fn();
		const combined = all({
			a: {
				status: "ready",
				data: [],
				empty: true,
				refetch: "failed",
				failed: ["a"],
				retry: stale,
			},
			b: {
				status: "ready",
				data: [1],
				empty: false,
				refetch: "ok",
				failed: [],
				retry: fresh,
			},
		});
		expect(combined.status).toBe("ready");
		if (combined.status !== "ready") throw new Error("expected ready");
		expect(combined.data).toEqual({ a: [], b: [1] });
		expect(combined.empty).toBe(false);
		expect(combined.refetch).toBe("failed");
		expect(combined.failed).toEqual(["a"]);
		combined.retry();
		expect(stale).toHaveBeenCalledTimes(1);
		expect(fresh).toHaveBeenCalledTimes(0);
	});
});

describe("Read view", () => {
	it("shows the loading node and retryable problem for a cached failure while loading @behaviour:read#loading", async () => {
		const retry = vi.fn();
		const read = all({
			cached: {
				status: "ready",
				data: 1,
				empty: false,
				refetch: "failed",
				failed: ["cached"],
				retry,
			},
			pending: { status: "loading", failed: [], retry: vi.fn() },
		});
		const app = await renderWithApp(
			<ReadView
				read={read}
				failed="Problem"
				loading={<span>Waiting</span>}
				empty="empty"
			>
				{() => "content"}
			</ReadView>,
		);
		const wrapper = app.container.querySelector('[data-behaviour="read"]');
		expect(wrapper?.getAttribute("data-state")).toBe("loading");
		expect(wrapper?.getAttribute("data-failed")).toBe("cached");
		expect(wrapper?.textContent).toContain("Waiting");
		const problem = wrapper?.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toContain("Problem");
		const button = problem?.querySelector("button");
		expect(button?.textContent).toBe("Retry");
		await act(() => button?.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});
	async function expectRead(read: Read<string>, state: string, text: string) {
		const app = await renderWithApp(
			<ReadView
				read={read}
				failed="Problem"
				loading="waiting"
				disabled="off"
				empty={(data) => `empty ${data}`}
			>
				{(data) => `content ${data}`}
			</ReadView>,
		);
		const wrapper = app.container.querySelector('[data-behaviour="read"]');
		expect(wrapper?.getAttribute("data-state")).toBe(state);
		expect(wrapper?.textContent?.replace("Retry", "")).toBe(text);
		expect(wrapper?.getAttribute("data-failed")).toBe(
			"failed" in read && read.failed.length ? read.failed.join(" ") : null,
		);
	}

	it("renders loading while the read is pending", async () => {
		await expectRead(
			{ status: "loading", failed: [], retry: vi.fn() },
			"loading",
			"waiting",
		);
	});

	it("renders a problem on first failure", async () => {
		await expectRead(
			{ status: "failed", failed: ["a"], retry: vi.fn() },
			"failed",
			"Problem",
		);
	});

	const ready = {
		status: "ready",
		data: "value",
		refetch: "ok",
		failed: [],
		retry: vi.fn(),
	} as const;
	it("renders the result when ready", async () => {
		await expectRead(
			{ ...ready, empty: false, failed: [] },
			"ready",
			"content value",
		);
	});

	it("shows the empty slot on success @behaviour:read#true-empty", async () => {
		await expectRead(
			{ ...ready, empty: true, failed: [] },
			"empty",
			"empty value",
		);
	});

	it("replaces an empty claim on refetch failure @behaviour:read#cached-empty-refetch-failed", async () => {
		await expectRead(
			{ ...ready, empty: true, refetch: "failed", failed: ["a"] },
			"failed",
			"Problem",
		);
	});

	it("keeps cached content beside the problem @behaviour:read#cached-data-refetch-failed", async () => {
		await expectRead(
			{ ...ready, empty: false, refetch: "failed", failed: ["a"] },
			"ready",
			"content valueProblem",
		);
	});

	it("retries a failed read through its Retry button", async () => {
		const retry = vi.fn();
		const app = await renderWithApp(
			<ReadView
				read={{ status: "failed", failed: ["a"], retry }}
				failed="Problem"
				empty="empty"
			>
				{() => "content"}
			</ReadView>,
		);
		const button = app.container.querySelector("button");
		expect(button?.textContent).toBe("Retry");
		await act(() => button?.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});
});
