// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	notifyManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { HostRepoPicker } from "./HostRepoPicker";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		sources: {
			hostRepositories: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["hostRepositories", input],
					queryFn: list,
				}),
			},
		},
	},
}));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));

let signInAs: (account: string) => void = () => {};
/** The picker under an account the test can change in place. */
function Picker() {
	const [account, setAccount] = useState("alice");
	signInAs = setAccount;
	return (
		<HostRepoPicker
			choice={{
				host: "github.com",
				label: "GitHub",
				kindId: "github",
				connected: true,
				access: { state: "ready", account, via: "gh" },
			}}
			picked=""
			onPick={() => {}}
			onToken={() => {}}
			projects={[]}
		/>
	);
}

it("hides the previous account's cached repositories while the next account loads", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	notifyManager.setNotifyFunction((notify) => act(notify));
	const client = new QueryClient();
	const container = document.createElement("div");
	const root = createRoot(container);
	const router = createRouter({
		routeTree: createRootRoute({ component: Picker }),
		history: createMemoryHistory(),
	});
	await router.load();
	const page = (account: string) => ({
		credential: "resolved",
		repositories: [
			{
				fullName: account + "/private",
				url: "https://github.com/" + account + "/private.git",
				private: true,
			},
		],
		hasMore: false,
	});
	const next = Promise.withResolvers<ReturnType<typeof page>>();
	list.mockResolvedValueOnce(page("alice")).mockReturnValueOnce(next.promise);
	try {
		await act(async () => {
			root.render(
				<QueryClientProvider client={client}>
					<RouterProvider router={router} />
				</QueryClientProvider>,
			);
		});
		await vi.waitFor(() =>
			expect(container.textContent).toContain("alice/private"),
		);
		await act(async () => signInAs("bob"));
		expect(container.textContent).not.toContain("alice/private");
		await act(async () => next.resolve(page("bob")));
		await vi.waitFor(() =>
			expect(container.textContent).toContain("bob/private"),
		);
		expect(list).toHaveBeenCalledTimes(2);
	} finally {
		notifyManager.setNotifyFunction((notify) => notify());
		await act(async () => root.unmount());
		client.clear();
		vi.unstubAllGlobals();
	}
});
