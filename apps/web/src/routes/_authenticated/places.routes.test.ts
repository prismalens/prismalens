// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { routerAt } from "@/test/router";

/** Where the router lands for `url`: its path, and the deepest route it matched with that route's validated search. */
async function landed(url: string) {
	const router = await routerAt(url);
	const last = router.state.matches.at(-1);
	return {
		pathname: router.state.location.pathname,
		search: last?.search,
		route: last?.routeId,
	};
}

describe("Projects and Schedules are Settings pages (alpha: the old addresses are gone)", () => {
	it("sends /schedules to Settings → Schedules", async () => {
		expect(await landed("/schedules")).toMatchObject({
			pathname: "/settings",
			search: { tab: "triggers" },
		});
	});

	it("sends the old ?tab=schedules to Settings → Schedules", async () => {
		expect(await landed("/settings?tab=schedules")).toMatchObject({
			pathname: "/settings",
			search: { tab: "triggers" },
		});
	});

	it("keeps ?tab=projects&add=1 on Settings, asking to open Add project", async () => {
		expect(await landed("/settings?tab=projects&add=1")).toMatchObject({
			pathname: "/settings",
			search: { tab: "projects", add: true },
		});
	});

	it("has no /automation route and answers it not found, with no redirect", async () => {
		expect(await landed("/automation")).toMatchObject({
			pathname: "/automation",
			route: "__root__",
		});
	});

	it("has no /projects index and answers it not found, with no redirect", async () => {
		expect(await landed("/projects")).toMatchObject({
			pathname: "/projects",
			route: "__root__",
		});
	});

	it("still draws a project's own page at /projects/<id>", async () => {
		expect(await landed("/projects/p1")).toMatchObject({
			pathname: "/projects/p1",
			route: "/_authenticated/projects/$id",
		});
	});
});
