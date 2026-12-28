// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useSettled } from "@/components/thread/use-settled";
import { useKeptRow } from "./open-row";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SETTLED = "2026-11-12T12:00:00.000Z";
const rowOn = (host: string, settled: boolean) =>
	({
		id: "x",
		title: `x on ${host}`,
		pinnedAt: null,
		settledAt: settled ? SETTLED : null,
		section: settled ? "settled" : "active",
	}) as ThreadRow;

function ThreadOpen({ row }: { row: ThreadRow }) {
	useSettled("x", { info: undefined, readAt: 0 }, row, false);
	return null;
}
const List = () => <p>{useKeptRow()?.title ?? "none"}</p>;

/** One host's page: its list, with thread x open beside it or not. */
function onHost() {
	const client = new QueryClient();
	const box = document.createElement("div");
	const root = createRoot(box);
	return {
		draw: (row: ThreadRow | null) =>
			act(async () =>
				root.render(
					<QueryClientProvider client={client}>
						<List />
						{row && <ThreadOpen row={row} />}
					</QueryClientProvider>,
				),
			),
		kept: () => box.textContent,
		close: () => act(async () => root.unmount()),
	};
}

it("a thread settled on one host keeps its row in that host's list only, though another host has the same id", async () => {
	const a = onHost();
	const b = onHost();
	const kept = () => [a.kept(), b.kept()];
	await a.draw(rowOn("A", false));
	await b.draw(rowOn("B", false));
	expect(kept()).toEqual(["none", "none"]);

	await a.draw(rowOn("A", true));
	expect(kept()).toEqual(["x on A", "none"]);

	await b.draw(rowOn("B", true));
	expect(kept()).toEqual(["x on A", "x on B"]);

	await b.draw(null);
	expect(kept()).toEqual(["x on A", "none"]);
	await a.close();
	await b.close();
});
