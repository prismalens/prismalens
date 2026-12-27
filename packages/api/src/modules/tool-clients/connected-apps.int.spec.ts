// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The list of connected apps and waiting sign-ins, their activity, limits and change hints. */
import type { LiveChange, LiveReset } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import {
	allowOwn,
	allowRoute,
	api,
	ask,
	bootOwnerApp,
	clean,
	closeOwnerApp,
	codeOfRequest,
	connected,
	disconnect,
	exchangeCode,
	here,
	list,
	owner,
	pl,
	there,
	turn,
	view,
} from "./__fixtures__/owner.js";
import { accepts, advance, HTTPS_ORIGIN, LIMITS, mcp, prisma } from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 40_000 });

beforeAll(bootOwnerApp, 60_000);
afterAll(closeOwnerApp);
beforeEach(clean);

const remove = (id: string, removed: boolean) => api("POST", `/tool-clients/apps/${id}/removed`, { removed });
const names = async () => (await list()).clients.map((c) => c.id);

describe("list", () => {
	it("Given a connected app, When the preview is turned off, Then its port shuts and no route is there, and on again the app calls with the sign-in it had", async () => {
		const one = await connected(here);
		const waiting = await ask(here);
		const port = Number(new URL(here.origin).port);
		expect((await mcp(here, one.access)).status).toBe(200);

		expect((await turn(false)).body).toContainEqual(expect.objectContaining({ id: "connected-apps", on: false, problem: null }));
		expect(await accepts(port)).toBe(false);
		const routes = [
			["GET", "/tool-clients"],
			["GET", `/tool-clients/apps/${one.rowId}`],
			["POST", `/tool-clients/requests/${waiting.id}/refuse`],
			["GET", `/tool-clients/sign-in/local/${waiting.id}`],
		] as const;
		for (const [method, path] of routes) {
			const { status, body } = await api(method, path, method === "POST" ? {} : undefined);
			expect([path, status, body.code]).toEqual([path, 404, "NOT_FOUND"]);
		}

		expect((await turn(true)).body).toContainEqual(expect.objectContaining({ id: "connected-apps", on: true, problem: null }));
		expect((await mcp(here, one.access)).status).toBe(200);
		const after = await list();
		expect([after.clients.map((c) => [c.id, c.state]), after.requests]).toEqual([[[one.rowId, "connected"]], []]);
		await here.app.service.open(HTTPS_ORIGIN);
	});

	it("moves a request from asking to allowed to gone", async () => {
		const r = await ask(here);
		const states = async () => (await list()).requests.map((q) => [q.id, q.state, q.clientId]);
		expect(await states()).toEqual([[r.id, "asking", null]]);
		await allowOwn(r);
		expect(await states()).toEqual([[r.id, "allowed", null]]);
		expect((await exchangeCode(r, await codeOfRequest(r))).status).toBe(200);
		expect(await states()).toEqual([]);
		expect((await list()).clients.map((c) => [c.name, c.state])).toEqual([["Claude Code", "connected"]]);
	});

	it("marks nameInUse only when another connected app has the name", async () => {
		const first = await ask(here, { name: "Codex" });
		expect((await list()).requests.map((q) => q.nameInUse)).toEqual([false]);
		await allowOwn(first);
		await exchangeCode(first, await codeOfRequest(first));
		await ask(here, { name: "Codex" });
		expect((await list()).requests.map((q) => q.nameInUse)).toEqual([true]);
		await clean();
		await ask(here, { clientId: (await connected(here, { name: "Codex" })).clientId });
		expect((await list()).requests.map((q) => q.nameInUse)).toEqual([false]);
	});

	it("gives a returning app its row id and old limits", async () => {
		const limits = { scope: "view", level: "supervised", projects: [] as string[] } as const;
		const a = await connected(here, { limits: { ...limits } });
		await disconnect(a.rowId);
		await ask(here, { clientId: a.clientId });
		expect((await list()).requests.map((q) => [q.clientId, q.limits])).toEqual([[a.rowId, limits]]);
	});

	it("leaves a removed app out until it is brought back, and refuses to remove a connected one", async () => {
		const a = await connected(here);
		const live = await remove(a.rowId, true);
		expect([live.status, live.body.code]).toEqual([409, "CONFLICT"]);
		expect(await names()).toEqual([a.rowId]);
		await disconnect(a.rowId);
		expect((await remove(a.rowId, true)).body).toEqual({ removed: true });
		expect(await names()).toEqual([]);
		expect((await remove(a.rowId, false)).body).toEqual({ removed: false });
		expect(await names()).toEqual([a.rowId]);
		await remove(a.rowId, true);
		const again = await ask(here, { clientId: a.clientId });
		await allowOwn(again);
		await exchangeCode(again, await codeOfRequest(again));
		expect(await names()).toEqual([a.rowId]);
	});
});

describe("the address", () => {
	it("is the one each app signed in through", async () => {
		const near = await connected(here);
		const far = await connected(there);
		const got = (await list()).clients.map((c) => [c.id, c.address, c.through]);
		expect(new Map(got.map(([id, ...rest]) => [id, rest]))).toEqual(
			new Map([
				[near.rowId, ["local", `localhost:${here.port}`]],
				[far.rowId, ["https", new URL(HTTPS_ORIGIN).host]],
			]),
		);
	});
});

describe("activity", () => {
	type Page = { events: { id: string; at: string }[]; next: string | null };
	const page = (id: string, query: string) => api<Page>("GET", `/tool-clients/apps/${id}/activity?${query}`);

	it("pages newest first with equal times, no row twice or lost", async () => {
		const a = await connected(here);
		await prisma.toolClientEvent.deleteMany({});
		const at = [5, 4, 4, 4, 4, 3, 1].map((s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)));
		for (const when of [...at].reverse())
			await prisma.toolClientEvent.create({
				data: { toolClientId: a.rowId, at: when, by: "app", what: "sent" },
			});
		const seen: Page["events"] = [];
		let cursor: string | null = null;
		for (let i = 0; i < 7; i++) {
			const got: Page = (await page(a.rowId, `limit=2${cursor ? `&cursor=${cursor}` : ""}`)).body;
			seen.push(...got.events);
			cursor = got.next;
			if (!cursor) break;
		}
		expect(cursor).toBeNull();
		expect(seen.map((e) => e.at)).toEqual(at.map((d) => d.toISOString()));
		const stored = await prisma.toolClientEvent.findMany({ select: { id: true } });
		expect(seen.map((e) => e.id).sort()).toEqual(stored.map((e) => e.id).sort());
	});

	it("gives an empty page for another app's cursor", async () => {
		const b = await connected(here);
		advance(1000);
		// Newer than all of b's, so read as a place in time it would give b's own rows.
		const a = await connected(here);
		await disconnect(a.rowId);
		const first = (await page(a.rowId, "limit=1")).body;
		expect(first.next).toEqual(expect.any(String));
		const got = await page(b.rowId, `limit=10&cursor=${first.next}`);
		expect([got.status, got.body]).toEqual([200, { events: [], next: null }]);
	});
});

describe("projects", () => {
	const project = async (name: string) => (await pl.projectWithRepo(name)).id;
	const removeProject = async (id: string) => {
		const res = await api("DELETE", `/repositories/${id}`);
		expect(res.status).toBe(200);
	};
	const changes = () => prisma.toolClientEvent.count({ where: { what: "limits_changed" } });

	it("refuses allow and update that name a removed project, changing nothing", async () => {
		const gone = await project("gone-one");
		await removeProject(gone);
		const r = await ask(here);
		await view(here, r.id, r.browser, owner);
		const no = await allowRoute(r.id, { ...LIMITS, projects: [gone] });
		expect([no.status, no.body.code]).toEqual([422, "UNPROCESSABLE_CONTENT"]);
		expect((await list()).requests.map((q) => [q.id, q.state])).toEqual([[r.id, "asking"]]);

		await allowOwn(r);
		await exchangeCode(r, await codeOfRequest(r));
		const [before] = (await list()).clients;
		const patched = await api("PATCH", `/tool-clients/apps/${before?.id}`, {
			name: "New name",
			limits: { ...LIMITS, scope: "view", projects: [gone] },
		});
		expect([patched.status, patched.body.code]).toEqual([422, "UNPROCESSABLE_CONTENT"]);
		const [after] = (await list()).clients;
		expect([after?.name, after?.limits]).toEqual(["Claude Code", LIMITS]);
		expect(await changes()).toBe(0);
	});

	it("shows projects as an empty list, not null, once the app's only project is removed", async () => {
		const only = await project("only-one");
		const a = await connected(here, { limits: { ...LIMITS, projects: [only] } });
		expect((await list()).clients[0]?.limits.projects).toEqual([only]);
		await removeProject(only);
		expect((await list()).clients[0]?.limits.projects).toEqual([]);
		const one = await api<{ limits: { projects: string[] | null } }>("GET", `/tool-clients/apps/${a.rowId}`);
		expect(one.body.limits.projects).toEqual([]);
	});
});

describe("the change stream", () => {
	const pause = () => new Promise((r) => setTimeout(r, 1_200));

	/** Whether an `apps` change arrives for what `act` does, after earlier hints went out. */
	async function hints(act: () => Promise<unknown>): Promise<boolean> {
		await pause();
		const from = liveChanges.cursor();
		await act();
		const stop = new AbortController();
		const late = setTimeout(() => stop.abort(), 3_000);
		try {
			for await (const change of liveChanges.subscribe(stop.signal, from)) {
				const got = change as LiveChange & LiveReset;
				if (got.topics?.includes("apps")) return true;
			}
			return false;
		} finally {
			clearTimeout(late);
			stop.abort();
		}
	}

	it("gets an apps change when a request appears, is answered and is collected", async () => {
		let r!: Awaited<ReturnType<typeof ask>>;
		const appeared = await hints(async () => {
			r = await ask(here);
		});
		await view(here, r.id, r.browser, owner);
		const answered = await hints(async () => expect((await allowRoute(r.id)).status).toBe(200));
		const code = await codeOfRequest(r);
		const collected = await hints(async () => expect((await exchangeCode(r, code)).status).toBe(200));
		expect([appeared, answered, collected]).toEqual([true, true, true]);
	});
});
