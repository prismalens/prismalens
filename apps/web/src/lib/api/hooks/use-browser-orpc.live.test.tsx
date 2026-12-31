// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBrowserStatus } from "./use-browser-orpc";

const h = vi.hoisted(() => ({ status: vi.fn(async () => ({ tabs: [] })) }));
vi.mock("../live-refresh", () => ({
	useLiveRefreshInterval: () => 10_000,
}));
vi.mock("../orpc-client", () => ({
	client: {},
	orpc: {
		browser: {
			status: {
				queryOptions: () => ({ queryKey: ["status"], queryFn: h.status }),
			},
		},
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
	vi.useRealTimers();
});

function Probe() {
	useBrowserStatus("th-1", { live: true });
	return null;
}

it("polls a live status every 10 s while the change stream is down", async () => {
	vi.useFakeTimers();
	const root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<Probe />
			</QueryClientProvider>,
		),
	);
	expect(h.status).toHaveBeenCalledTimes(1);
	await act(async () => vi.advanceTimersByTimeAsync(10_000));
	expect(h.status).toHaveBeenCalledTimes(2);
	await act(async () => root.unmount());
});
