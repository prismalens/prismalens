// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useProjectSettings } from "./hooks/use-project-settings-orpc";
import { invalidateTopics } from "./live-refresh";

const ID = "00000000-0000-4000-8000-000000000001";

/** Its own loop: `vi.waitFor` giving up mid-`act` leaves React unable to draw in later tests. */
async function until(check: () => void) {
	const deadline = performance.now() + 4000;
	for (;;) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 5));
		});
		try {
			return check();
		} catch (error) {
			if (performance.now() > deadline) throw error;
		}
	}
}

describe("a projects change on the live stream", () => {
	it("re-reads the project settings query", async () => {
		let revision = 0;
		const values = {
			location: null,
			setup: {},
			teardown: {},
			copyIn: [],
			submodules: "skip",
			branchPrefix: "",
			workIn: "worktree",
		};
		const app = await renderHookWithApp(() => useProjectSettings(ID), {
			api: {
				"projectSettings.get": () => ({
					id: ID,
					revision: ++revision,
					override: {},
					app: values,
					effective: values,
					defaultLocation: "/d",
					missing: false,
					members: [],
					partial: false,
					canEdit: true,
				}),
			},
		});
		await until(() => expect(app.result.current.data?.revision).toBe(1));
		await act(async () => invalidateTopics(app.queryClient, ["projects"]));
		await until(() => expect(app.result.current.data?.revision).toBe(2));
		expect(app.calls).toEqual(["projectSettings.get", "projectSettings.get"]);
	});
});
