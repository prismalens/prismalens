// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { pickerList } from "@/components/kit/Picker";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { NewThreadIn } from "./NewThreadIn";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-current-thread", () => ({ useCurrentThread: () => null }));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadListModel: () => ({
		model: { needs: [], pinned: [], active: [], settled: [] },
	}),
}));
vi.mock("@/lib/lazy", async (real) => ({
	...(await real<typeof import("@/lib/lazy")>()),
	useAfterFirstContent: () => true,
}));

// Alone in its file: once the list's code has loaded, it is kept for every later test.
it("says the list did not load when its code can't, and Retry loads it", async () => {
	const load = vi
		.spyOn(pickerList, "load")
		.mockRejectedValueOnce(new Error("offline"));
	await renderWithApp(
		<NewThreadIn trigger={<button type="button">New</button>} />,
		{
			api: {
				"repositories.list": {
					data: [{ id: "r1", fullName: "acme/api" }],
					total: 1,
				},
				"sources.hostImages": { enabled: false },
			},
		},
	);
	await act(async () => {
		await new Promise((r) => setTimeout(r, 50));
	});
	await act(async () => document.querySelector("button")?.click());
	await waitForUi(() =>
		expect(document.querySelector("[role=alert]")?.textContent).toContain(
			"The list did not load.",
		),
	);
	const retry = Array.from(document.querySelectorAll("button")).find(
		(b) => b.textContent === "Retry",
	);
	await act(async () => retry?.click());
	await waitForUi(() =>
		expect(
			document.querySelector("[data-testid=new-in-r1] span.truncate")
				?.textContent,
		).toBe("acme/api"),
	);
	expect(load).toHaveBeenCalledTimes(2);
	expect(document.querySelector("[role=alert]")).toBeNull();
});
