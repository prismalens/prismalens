// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Issues linked to a thread, through the app's own routes; only the git hosts are faked. */
import type { IssueLink, LiveChange, ThreadIssues } from "@prismalens/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { GitCredentialService } from "../integrations/git-credential.service.js";
import { type FakeRoute, fakeHost } from "./__fixtures__/fake-host.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();
const realFetch = globalThis.fetch;
const HOSTS = ["api.github.com", "gitlab.com"];
const GH = "/repos/acme/shop/issues/12";
const GL = "/api/v4/projects/acme%2Fweb%2Fapi/issues/7";
const GH_URL = "https://github.com/acme/shop/issues/12";
const GL_URL = "https://gitlab.com/acme/web/api/-/issues/7";

let routes: Record<string, FakeRoute> = {};
let down = false;
let calls: { path: string; authorization?: string; etag?: string }[] = [];
let signedIn = true;
let thread = "";

const open = (over: object = {}): FakeRoute => ({ body: { title: "Pool leaks", state: "open", ...over } });

beforeAll(async () => {
	vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (!HOSTS.includes(url.host)) return realFetch(input, init);
		const headers = new Headers(init?.headers);
		calls.push({
			path: url.pathname,
			authorization: headers.get("authorization") ?? undefined,
			etag: headers.get("if-none-match") ?? undefined,
		});
		if (down) throw new TypeError("fetch failed");
		return fakeHost(routes).impl(url, init);
	}) as typeof fetch);
	await pl.boot();
	const prisma = await pl.prisma();
	for (const [id, url] of [
		["repo-shop", "https://github.com/acme/shop.git"],
		["repo-api", "https://gitlab.com/acme/web/api.git"],
	] as const)
		await prisma.repository.create({ data: { id, fullName: id, sourceKind: "url", url } });
	const credentials = pl.resolve<GitCredentialService>(GitCredentialService);
	if (!credentials) throw new Error("no credential service");
	vi.spyOn(credentials, "remoteCredential").mockImplementation(
		async () =>
			({
				effectiveUrl: "",
				authorization: () => (signedIn ? "Bearer tok-123" : undefined),
			}) as never,
	);
}, 90_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

beforeEach(async () => {
	routes = { [GH]: open(), [GL]: { body: { title: "Slow api", state: "opened" } } };
	calls = [];
	down = false;
	signedIn = true;
	const prisma = await pl.prisma();
	thread = (await prisma.investigation.create({ data: { kind: "chat", status: "completed", title: "t" } })).id;
});

afterEach(() => vi.useRealTimers());

const link = (url: string) => pl.api<IssueLink>(`/threads/${thread}/issues`, { method: "POST", body: { url } });
const list = () => pl.api<ThreadIssues>(`/threads/${thread}/issues`);
const refresh = () => pl.api<ThreadIssues>(`/threads/${thread}/issues/refresh`, { method: "POST" });
const later = (ms: number) => vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });

describe("Linking an issue", () => {
	it("a GitHub issue is stored with the title and state its host gives, read with the repository's sign-in", async () => {
		expect(await link(GH_URL)).toMatchObject({
			url: GH_URL, host: "github", repositoryId: "repo-shop", repo: "acme/shop", number: 12,
			title: "Pool leaks", state: "open", stateReason: null, problem: null, stale: false, source: "user",
		});
		expect(calls).toEqual([{ path: GH, authorization: "Bearer tok-123" }]);
	});

	it("a GitLab work item address links the issue of that number, open while GitLab says opened", async () => {
		expect(await link("https://gitlab.com/acme/web/api/-/work_items/7")).toMatchObject({
			url: GL_URL, host: "gitlab", repositoryId: "repo-api", repo: "acme/web/api", number: 7, title: "Slow api", state: "open",
		});
	});

	it("the same issue twice is one row, and issues list in the order they were linked", async () => {
		const first = await link(GH_URL);
		await link(GL_URL);
		expect((await link(`${GH_URL}#issuecomment-1`)).id).toBe(first.id);
		expect((await list()).issues.map((i) => i.url)).toEqual([GH_URL, GL_URL]);
	});

	it("a pull request's number, a repository the app does not know and another address are refused, and nothing is stored", async () => {
		routes[GH] = open({ pull_request: { url: "x" } });
		await expect(link(GH_URL)).rejects.toThrow(/400.*#12 is a pull request/);
		calls = [];
		await expect(link("https://github.com/evil/repo/issues/1")).rejects.toThrow(/400.*not on a repository PrismaLens knows/);
		await expect(link("https://github.com/acme/shop/pull/12")).rejects.toThrow(/400.*not a GitHub or GitLab issue URL/);
		expect(calls).toEqual([]);
		expect((await list()).issues).toEqual([]);
	});

	it("a thread that does not exist answers 404", async () => {
		thread = "11111111-1111-4111-8111-111111111111";
		await expect(link(GH_URL)).rejects.toThrow(/404/);
		await expect(list()).rejects.toThrow(/404/);
	});

	it("with Follow pull requests off, the link is kept and no host is called", async () => {
		await pl.api("/settings/thread-context", { method: "PUT", body: { prStatus: false, editor: "system" } });
		try {
			expect(await link(GH_URL)).toMatchObject({ title: null, state: "unknown", fetchedAt: null });
			expect(await refresh()).toMatchObject({ statusEnabled: false, issues: [{ url: GH_URL }] });
			expect(calls).toEqual([]);
		} finally {
			await pl.api("/settings/thread-context", { method: "PUT", body: { prStatus: true, editor: "system" } });
		}
	});
});

describe("Reading linked issues", () => {
	it("a read lasts a minute, then the host is asked with the last ETag and a 304 keeps what it said", async () => {
		routes[GH] = { ...open(), etag: '"v1"' };
		await link(GH_URL);
		await list();
		expect(calls).toHaveLength(1);
		later(61_000);
		expect((await list()).issues[0]).toMatchObject({ title: "Pool leaks", state: "open", stale: false });
		expect(calls.map((c) => c.etag)).toEqual([undefined, '"v1"']);
	});

	it("refresh asks at once and shows the issue closed, with why", async () => {
		await link(GH_URL);
		routes[GH] = open({ state: "closed", state_reason: "not_planned" });
		expect((await refresh()).issues[0]).toMatchObject({ state: "closed", stateReason: "not_planned" });
		expect(calls).toHaveLength(2);
	});

	it.each([
		["a 404 with a sign-in", { status: 404 }, true, "gone"],
		["a 404 without one", { status: 404 }, false, "signin"],
		["a 401", { status: 401 }, true, "signin"],
		["a 403", { status: 403 }, true, "signin"],
		["a 410", { status: 410 }, true, "gone"],
		["a move to another repository", { status: 301, headers: { location: "https://api.github.com/repositories/1/issues/3" } }, true, "moved"],
	] as const)("%s says so and keeps the title last read", async (_name, answer, withSignIn, problem) => {
		await link(GH_URL);
		signedIn = withSignIn;
		routes[GH] = answer;
		expect((await refresh()).issues[0]).toMatchObject({ title: "Pool leaks", problem, stale: false });
		routes[GH] = open();
		expect((await refresh()).issues[0]).toMatchObject({ title: "Pool leaks", problem: null });
	});

	it.each([
		["no answer", () => { down = true; }],
		["a 500", () => { routes[GH] = { status: 500 }; }],
		["a rate limit", () => { routes[GH] = { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" } }; }],
	])("%s keeps the last read, marks it old, and rests a minute", async (_name, fail) => {
		await link(GH_URL);
		fail();
		expect((await refresh()).issues[0]).toMatchObject({ title: "Pool leaks", state: "open", problem: null, stale: true });
		const asked = calls.length;
		later(30_000);
		await list();
		expect(calls).toHaveLength(asked);
		down = false;
		routes[GH] = open();
		later(61_000);
		expect((await list()).issues[0]).toMatchObject({ stale: false });
	});

	it("one repository's failure leaves the other's issue read", async () => {
		await link(GH_URL);
		await link(GL_URL);
		routes[GH] = { status: 500 };
		routes[GL] = { body: { title: "Slow api", state: "closed" } };
		expect((await refresh()).issues.map((i) => [i.number, i.state, i.stale])).toEqual([[12, "open", true], [7, "closed", false]]);
	});
});

describe("Unlinking", () => {
	it("removes the issue from this thread only, once", async () => {
		const here = await link(GH_URL);
		const first = thread;
		const prisma = await pl.prisma();
		thread = (await prisma.investigation.create({ data: { kind: "chat", status: "completed", title: "other" } })).id;
		await link(GH_URL);
		const remove = (id: string) => pl.api<{ removed: boolean }>(`/threads/${id}/issues/${here.id}`, { method: "DELETE" });
		expect(await remove(thread)).toEqual({ removed: false });
		expect(await remove(first)).toEqual({ removed: true });
		expect(await remove(first)).toEqual({ removed: false });
		expect((await list()).issues.map((i) => i.url)).toEqual([GH_URL]);
		thread = first;
		expect((await list()).issues).toEqual([]);
	});

	it("deleting the thread deletes its links", async () => {
		await link(GH_URL);
		const prisma = await pl.prisma();
		await prisma.investigation.delete({ where: { id: thread } });
		expect(await prisma.issueLink.count({ where: { investigationId: thread } })).toBe(0);
	});
});

it("another open window hears that threads changed when an issue is linked", async () => {
	const heard: LiveChange[] = [];
	const abort = new AbortController();
	void (async () => {
		for await (const change of liveChanges.subscribe(abort.signal))
			if (!("reset" in change) && change.topics.includes("threads")) heard.push(change);
	})();
	// Closes the window that holds any earlier write, so what follows is the link's own.
	liveChanges.noteTopic("threads", thread);
	await eventually(async () => heard, (h) => h.length > 0, "the setup's change", 5_000);
	heard.length = 0;
	await link(GH_URL);
	await eventually(async () => heard, (h) => h.length > 0, "the link's change", 5_000);
	abort.abort();
	// No scope: every open thread page reads again, as for a pull request.
	expect(heard.map((c) => [c.topics, c.scope])).toEqual([[["threads"], undefined]]);
});
