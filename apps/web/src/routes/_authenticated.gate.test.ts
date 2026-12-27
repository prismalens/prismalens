// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import type { ProjectImportAvailability, Whoami } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { orpc } from "@/lib/api/orpc-client";
import { routeTree } from "@/routeTree.gen";

const AVAIL_KEY = orpc.projectImport.importAvailable.queryKey({ input: {} });
const avail = (
	available: boolean,
	dismissed: boolean,
): ProjectImportAvailability => ({ available, dismissed, agents: [] });

/** The route tree at `url`, loaded, with the operator and the import check as given. */
async function landAt(
	url: string,
	whoami: Whoami,
	importAvailable?: ProjectImportAvailability,
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	queryClient.setQueryData(operatorQueryOptions(queryClient).queryKey, whoami);
	if (importAvailable) queryClient.setQueryData(AVAIL_KEY, importAvailable);
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [url] }),
		context: { queryClient },
	});
	await router.load();
	return router.state.location.pathname;
}

/** Every request the app made, as method and path. */
const requests: string[] = [];
/** The instance id /api/instance answers with; null fails it like the rest. */
let instanceId: string | null = null;
/** The import check never answers, as on a stalled server. */
let stallImport = false;
/** The import check answers owed first run after this long; null leaves it unanswered. */
let importAnswersAfter: number | null = null;
/** /api/instance never answers, as on a stalled server. */
let stallInstance = false;

/** The router after loading `url`, for its full address. */
async function routerAt(url: string, importAvailable: ProjectImportAvailability) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	queryClient.setQueryData(operatorQueryOptions(queryClient).queryKey, PAIRED_DEVICE);
	queryClient.setQueryData(AVAIL_KEY, importAvailable);
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [url] }),
		context: { queryClient },
	});
	await router.load();
	return router;
}
const PAIRED_DEVICE: Whoami = { via: "device", scopes: [] };

const PAIRED: Whoami = { via: "device", scopes: [] };

beforeEach(() => {
	// Any request that is not seeded fails, the way a dropped link does.
	requests.length = 0;
	instanceId = null;
	stallImport = false;
	importAnswersAfter = null;
	stallInstance = false;
	localStorage.clear();
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const req = input instanceof Request ? input : null;
			const url = new URL(req ? req.url : String(input), "http://localhost");
			requests.push(`${req?.method ?? init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname === "/api/projects/import/available" && stallImport)
				return new Promise<Response>(() => {});
			if (
				url.pathname === "/api/projects/import/available" &&
				importAnswersAfter !== null
			)
				return new Promise<Response>((ok) =>
					setTimeout(
						() =>
							ok(
								new Response(JSON.stringify(avail(true, false)), {
									status: 200,
									headers: { "content-type": "application/json" },
								}),
							),
						importAnswersAfter ?? 0,
					),
				);
			if (url.pathname === "/api/instance" && stallInstance)
				return new Promise<Response>(() => {});
			if (url.pathname === "/api/instance" && instanceId)
				return new Response(JSON.stringify({ instanceId }), { status: 200 });
			throw new TypeError("network down");
		}),
	);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("first-run gate on the authenticated layout (#1239 (e))", () => {
	it("sends a paired device to /welcome while import is available and not dismissed", async () => {
		expect(await landAt("/new", PAIRED, avail(true, false))).toBe("/welcome");
	});

	it("opens /new once import is dismissed", async () => {
		expect(await landAt("/new", PAIRED, avail(true, true))).toBe("/new");
	});

	it("opens /new on a device that cannot import", async () => {
		expect(await landAt("/new", PAIRED, avail(false, false))).toBe("/new");
	});

	it("opens /new when the import check fails", async () => {
		expect(await landAt("/new", PAIRED)).toBe("/new");
	});

	it("opens the requested page after 3 s when the import check never answers, not /welcome", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		stallImport = true;
		const landed = vi.fn();
		void landAt("/threads/t1", PAIRED).then(landed);
		await vi.advanceTimersByTimeAsync(2_999);
		const early = landed.mock.calls.length;
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => {
			if (!landed.mock.calls.length) throw new Error("the route has not loaded yet");
		});
		expect([
			requests.includes("POST /api/projects/import/available"),
			early,
			landed.mock.calls,
		]).toEqual([true, 0, [["/threads/t1"]]]);
	});
});

describe("first-run gate: one deadline for the whole decision (#1239 (e))", () => {
	/** Lands at `/threads/t1`, reporting the path at `ms` after a start that has loaded nothing yet. */
	const landedAfter = async (ms: number) => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const landed = vi.fn();
		void landAt("/threads/t1", PAIRED).then(landed);
		await vi.advanceTimersByTimeAsync(ms - 1);
		const early = landed.mock.calls.length;
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => {
			if (!landed.mock.calls.length) throw new Error("the route has not loaded yet");
		});
		return { early, landed: landed.mock.calls };
	};

	it("opens the requested page at 3 s, not /welcome, when the import check answers owed at 2.9 s and /api/instance stalls", async () => {
		importAnswersAfter = 2_900;
		stallInstance = true;
		expect(await landedAfter(3_000)).toEqual({
			early: 0,
			landed: [["/threads/t1"]],
		});
	});

	it("still sends to /welcome when the decision finishes inside the 3 s: owed, and /api/instance answers a workspace that has not left", async () => {
		importAnswersAfter = 2_000;
		instanceId = "inst-c";
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const landed = vi.fn();
		void landAt("/threads/t1", PAIRED).then(landed);
		await vi.advanceTimersByTimeAsync(2_000);
		await vi.waitFor(() => {
			if (!landed.mock.calls.length) throw new Error("the route has not loaded yet");
		});
		expect(landed.mock.calls).toEqual([["/welcome"]]);
	});
});

describe("first-run gate: where it returns, and a device that already left (#1239 (e))", () => {
	it("carries the address it was going to as next, encoded", async () => {
		const router = await routerAt(
			"/threads/t1?tab=files&panel=changes#L10",
			avail(true, false),
		);
		expect([
			router.state.location.pathname,
			router.state.location.search,
		]).toEqual([
			"/welcome",
			{ next: "/threads/t1?tab=files&panel=changes#L10" },
		]);
	});

	it("opens the address on a device whose record says it left, and saves the dismiss again", async () => {
		instanceId = "inst-a";
		localStorage.setItem("prismalens.firstRun.left.inst-a", "1");
		const router = await routerAt("/new", avail(true, false));
		await vi.waitFor(() => {
			if (!requests.some((r) => r.startsWith("POST")))
				throw new Error("the dismiss is not sent yet");
		});
		expect([
			router.state.location.pathname,
			requests.filter((r) => r.startsWith("POST")),
		]).toEqual(["/new", ["POST /api/projects/import/dismiss"]]);
	});

	it("still shows first run when another workspace's record says it left", async () => {
		instanceId = "inst-b";
		localStorage.setItem("prismalens.firstRun.left.inst-a", "1");
		const router = await routerAt("/new", avail(true, false));
		expect([
			router.state.location.pathname,
			requests.filter((r) => r.startsWith("POST")),
		]).toEqual(["/welcome", []]);
	});
});

describe("/welcome", () => {
	it("sends a device that is not paired to /pair", async () => {
		expect(
			await landAt("/welcome", { via: null, scopes: [] }),
		).toBe("/pair");
	});
});

describe("first-run gate: Settings, which Welcome links to", () => {
	it.each([
		"/settings",
		"/settings?tab=gitHosts",
		"/settings?tab=projects",
		"/settings/",
	])("opens %s while first run is owed", async (url) => {
		const router = await routerAt(url, avail(true, false));
		expect(router.state.location.pathname.replace(/\/$/, "")).toBe(
			"/settings",
		);
		expect(router.state.location.search).toEqual(
			Object.fromEntries(new URL(url, "http://x").searchParams),
		);
	});

	it.each(["/", "/new", "/threads/t1"])(
		"still sends %s to /welcome, carrying it as next",
		async (url) => {
			const router = await routerAt(url, avail(true, false));
			expect([
				router.state.location.pathname,
				router.state.location.search,
			]).toEqual(["/welcome", { next: url }]);
		},
	);

	it("lands on Git hosts from Welcome, as Change account's link asks", async () => {
		const router = await routerAt("/welcome", avail(true, false));
		expect(router.state.location.pathname).toBe("/welcome");

		await router.navigate({ to: "/settings", search: { tab: "gitHosts" } });

		expect([
			router.state.location.pathname,
			router.state.location.search,
		]).toEqual(["/settings", { tab: "gitHosts" }]);
	});

	it("still sends a device that is not paired from Settings to /pair", async () => {
		expect(
			await landAt("/settings", { via: null, scopes: [] }, avail(true, false)),
		).toBe("/pair");
	});
});
