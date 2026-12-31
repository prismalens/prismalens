// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ rev: 2 }));
vi.mock("../orpc-client", () => ({
	orpc: {
		drafts: {
			get: {
				queryOptions: ({ input }: { input: { scope: string } }) => ({
					queryKey: ["drafts", input.scope],
					queryFn: async () => ({ scope: input.scope, rev: held.rev }),
				}),
			},
		},
	},
}));

import { fetchServerDraft } from "./use-drafts-orpc";

it("the read after a send is not kept, so a box opened later starts from the draft the server holds then", async () => {
	const client = new QueryClient();
	const scope = "new:project:p1";
	expect(await fetchServerDraft(client, scope)).toEqual({ scope, rev: 2 });
	// The next box saved, then closed: the server moved on.
	held.rev = 3;
	await new Promise((r) => setTimeout(r, 5));

	const box = new QueryObserver(client, {
		queryKey: ["drafts", scope],
		queryFn: async () => ({ scope, rev: held.rev }),
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
	});
	const seen: unknown[] = [];
	const stop = box.subscribe((r) => {
		if (r.data) seen.push(r.data);
	});
	await vi.waitFor(() =>
		expect(box.getCurrentResult().data).toEqual({ scope, rev: 3 }),
	);
	expect(seen).toEqual([{ scope, rev: 3 }]);
	stop();
});
