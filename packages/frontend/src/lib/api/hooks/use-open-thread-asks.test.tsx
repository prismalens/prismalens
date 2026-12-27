// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { orpc } from "../orpc-client";
import { useOpenThreadAsks } from "./use-open-thread-asks";

const listed = vi.hoisted(() => ({ asks: new Map<string, unknown[]>() }));
vi.mock("./use-threads-orpc", () => ({
	useThreadAskState: () => ({ asks: listed.asks }),
}));

const ask = (askId: string) =>
	({ askId, threadId: "t", kind: "permission" }) as unknown as PendingAsk;

it("has the lists read their asks again once for an ask only the open thread knows, and not for one they hold", async () => {
	const client = new QueryClient();
	const read = vi.spyOn(client, "invalidateQueries");
	listed.asks = new Map([["t", [{ ask: ask("known"), ended: false }]]]);
	function Page({ asks }: { asks: PendingAsk[] }) {
		useOpenThreadAsks("t", [], asks);
		return null;
	}
	const root = createRoot(document.createElement("div"));
	const show = (asks: PendingAsk[]) =>
		act(async () =>
			root.render(
				createElement(
					QueryClientProvider,
					{ client },
					createElement(Page, { asks }),
				),
			),
		);
	await show([ask("known")]);
	expect(read).not.toHaveBeenCalled();
	await show([ask("known"), ask("new")]);
	await show([ask("known"), ask("new")]);
	expect(read.mock.calls).toEqual([[{ queryKey: orpc.threads.key() }]]);
	await act(async () => root.unmount());
});
