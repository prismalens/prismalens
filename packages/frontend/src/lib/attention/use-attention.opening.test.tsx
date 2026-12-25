// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import { type RenderedApp, renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useOpeningRead } from "./use-attention";

const ID = "6f1c2b9a-3d4e-4f5a-8b6c-7d8e9f0a1b2c";
const FIRST = {
	readAt: "2026-03-04T14:02:00.000Z",
	firstUnseen: "run:7",
	newCount: 3,
};
const LATER = {
	readAt: "2026-03-04T14:05:00.000Z",
	firstUnseen: null,
	newCount: 0,
};

/** The first request answers FIRST, every later one LATER. */
function server() {
	const request = vi.fn(() =>
		request.mock.calls.length === 1 ? FIRST : LATER,
	);
	return { request, api: { "attention.threadRead": request } };
}

/** Waits for every fetch to end and the hook to render what it returned. */
async function settle(app: Pick<RenderedApp, "queryClient">) {
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

describe("useOpeningRead", () => {
	it("holds the first response while mounted through an attention refresh, asking once", async () => {
		const { request, api } = server();
		const app = await renderHookWithApp(() => useOpeningRead(ID), { api });
		await settle(app);
		expect(app.result.current.data).toEqual(FIRST);

		await act(() =>
			app.queryClient.invalidateQueries({ queryKey: orpc.attention.key() }),
		);
		await settle(app);

		expect(app.result.current.data).toEqual(FIRST);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("reads afresh when mounted again", async () => {
		const { request, api } = server();
		const first = await renderHookWithApp(() => useOpeningRead(ID), { api });
		await settle(first);
		expect(first.result.current.data).toEqual(FIRST);
		await first.unmount();
		await settle(first);

		const second = await renderHookWithApp(() => useOpeningRead(ID), {
			api,
			queryClient: first.queryClient,
		});
		await settle(second);

		expect(second.result.current.data).toEqual(LATER);
		expect(request).toHaveBeenCalledTimes(2);
	});
});
