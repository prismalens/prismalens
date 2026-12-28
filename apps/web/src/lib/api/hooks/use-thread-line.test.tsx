// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useThreadLine } from "./use-thread-line";

const row = (id: string) => ({ id });

it("reads every page of the line, asking again with `after` until none is left", async () => {
	const asked: (string | undefined)[] = [];
	const { result } = await renderHookWithApp(() => useThreadLine("t1"), {
		api: {
			"threadRuns.line": ({ query }) => {
				asked.push(query.after);
				return query.after
					? { paused: null, messages: [row("m3")] }
					: {
							paused: null,
							messages: [row("m1"), row("m2")],
							after: "00000000-0000-4000-8000-000000000002",
						};
			},
		},
	});
	await waitForUi(() =>
		expect(result.current.data?.messages).toEqual([
			row("m1"),
			row("m2"),
			row("m3"),
		]),
	);
	expect(asked).toEqual([undefined, "00000000-0000-4000-8000-000000000002"]);
});
