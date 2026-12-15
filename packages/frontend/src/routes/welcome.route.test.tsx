// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectImportAvailability, Whoami } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { orpc } from "@/lib/api/orpc-client";
import { queryClient } from "@/router";
import { routeTree } from "@/routeTree.gen";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/Sidebar", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/Sidebar")>()),
	Sidebar: () => null,
}));
vi.mock("@/components/welcome/Welcome", () => ({
	Welcome: () => <h1>Welcome stub</h1>,
}));
// happy-dom throws NotSupportedError when <HeadContent> adds the stylesheet link; no head tag matters here.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	HeadContent: () => null,
}));
// The change stream is unrelated to route events; its lazy import outlives the test and tears down the environment.
vi.mock("@/lib/api/live-stream", () => ({ startLiveStream: () => () => {} }));

const PAIRED: Whoami = { via: "device", scopes: [] };
const OWED: ProjectImportAvailability = {
	available: true,
	dismissed: false,
	agents: [],
};

let root: Root;
let routeListener: ((path: string) => void) | undefined;
let unsubscribed = 0;

beforeEach(() => {
	queryClient.clear();
	localStorage.clear();
	routeListener = undefined;
	unsubscribed = 0;
	// The desktop bridge as the preload exposes it, without a browser pane.
	window.prismalensDesktop = {
		platform: "linux",
		setTheme: () => {},
		onRoute: (listener) => {
			routeListener = listener;
			return () => {
				unsubscribed += 1;
			};
		},
	};
	// The backend's answer after first run was skipped there: dismissed.
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(
				input instanceof Request ? input.url : String(input),
				"http://localhost",
			);
			if (url.pathname === "/api/projects/import/available")
				return new Response(JSON.stringify({ ...OWED, dismissed: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			// This device has not left first run, so a stale "owed" answer would send it back.
			if (url.pathname === "/api/instance")
				return new Response(JSON.stringify({ instanceId: "inst-1" }), {
					status: 200,
				});
			throw new TypeError("network down");
		}),
	);
	// The root route renders <html>, so the document itself is the container.
	root = createRoot(document);
});

afterEach(async () => {
	await act(async () => root.unmount());
	delete window.prismalensDesktop;
	vi.unstubAllGlobals();
});

describe("desktop route events on /welcome (#1520)", () => {
	it("opens Settings > Appearance when main sends the route after first run was skipped there", async () => {
		queryClient.setQueryData(operatorQueryOptions().queryKey, PAIRED);
		// What the renderer read before the skip: first run owed.
		queryClient.setQueryData(
			orpc.projectImport.importAvailable.queryKey({ input: {} }),
			OWED,
		);
		const router = createRouter({
			routeTree,
			history: createMemoryHistory({ initialEntries: ["/welcome"] }),
			context: { queryClient },
		});
		await router.load();
		await act(async () => {
			root.render(<RouterProvider router={router} />);
		});
		expect(router.state.location.pathname).toBe("/welcome");

		await act(async () => {
			routeListener?.("/settings?tab=appearance");
		});
		// resolvedLocation moves only once the layout gate has let the page load.
		// Inside act: the query and router state updates it waits for land here.
		await act(async () => {
			await vi.waitFor(() =>
				expect([
					routeListener !== undefined,
					router.state.resolvedLocation?.pathname,
					router.state.resolvedLocation?.search,
				]).toEqual([true, "/settings", { tab: "appearance" }]),
			);
		});
		expect(unsubscribed).toBe(0);
	});
});
