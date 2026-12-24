// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The owner's answer to a waiting sign-in, over the app's routes. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	allowOwn,
	allowRoute,
	api,
	app,
	ask,
	bootOwnerApp,
	clean,
	closeOwnerApp,
	codeOfRequest,
	continueTo,
	exchangeCode,
	goOn,
	grants,
	here,
	list,
	owner,
	refuseRoute,
	there,
	view,
} from "./__fixtures__/owner.js";
import {
	advance,
	Browser,
	LIMITS,
	mcp,
	prisma,
	REDIRECT,
} from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 30_000 });

beforeAll(bootOwnerApp, 60_000);
afterAll(closeOwnerApp);
beforeEach(clean);

const ENDED = { view: "ended" };
const rows = () => prisma.toolClient.count();

const answers = async (id: string) => {
	const a = await allowRoute(id);
	const r = await refuseRoute(id);
	return [a.status, a.body.code, r.status, r.body.code];
};
const GONE = [404, "NOT_FOUND", 404, "NOT_FOUND"];

/** A request opened in a browser that isn't the owner's, and the code it shows. */
async function stranger() {
	const r = await ask(here);
	const page = await view(here, r.id, r.browser);
	if (page.view !== "wait") throw new Error(`the page shows ${page.view}`);
	const wrong = page.code === "000000" ? "000001" : "000000";
	return { ...r, code: page.code, wrong };
}

const refusedCode = async (id: string, code?: string) => {
	const r = await allowRoute(id, LIMITS, code);
	return [r.status, r.body.code, r.body.data ?? null];
};

describe("a request that has ended", () => {
	it("answers NOT_FOUND to allow and refuse once it lapsed, and makes no app or grant", async () => {
		const r = await ask(here);
		advance(5 * 60_000 + 1000);
		expect(await answers(r.id)).toEqual(GONE);
		expect([await rows(), await grants()]).toEqual([0, 0]);
	});

	it("answers NOT_FOUND to allow and refuse once it was refused, and makes no app or grant", async () => {
		const r = await ask(here);
		await view(here, r.id, r.browser, owner);
		expect((await refuseRoute(r.id)).status).toBe(200);
		expect(await answers(r.id)).toEqual(GONE);
		expect([await rows(), await grants()]).toEqual([0, 0]);
	});

	it("answers NOT_FOUND to allow and refuse once it was allowed, and adds no grant", async () => {
		const r = await ask(here);
		await allowOwn(r);
		expect(await grants()).toBe(1);
		expect(await answers(r.id)).toEqual(GONE);
		expect([await rows(), await grants()]).toEqual([0, 1]);
		expect(await goOn(r).then((u) => u?.searchParams.has("code"))).toBe(true);
	});
});

describe("two answers at the same moment", () => {
	it("lets one of two allows win, with one grant and one app", async () => {
		const r = await ask(here);
		await view(here, r.id, r.browser, owner);
		const both = await Promise.all([allowRoute(r.id), allowRoute(r.id)]);
		expect(both.map((a) => a.status).sort()).toEqual([200, 404]);
		expect(await grants()).toBe(1);
		expect((await exchangeCode(r, await codeOfRequest(r))).status).toBe(200);
		expect(await rows()).toBe(1);
	});

	it("lets one of an allow and a refuse win, and the page follows the winner, five times over", async () => {
		const seen: unknown[] = [];
		for (let i = 0; i < 5; i++) {
			await clean();
			const r = await ask(here);
			await view(here, r.id, r.browser, owner);
			const [a, no] =
				i % 2 === 0
					? await Promise.all([allowRoute(r.id), refuseRoute(r.id)])
					: (await Promise.all([refuseRoute(r.id), allowRoute(r.id)])).reverse();
			const page = await view(here, r.id, r.browser, owner);
			const allowed = page.view === "continue" ? page.allowed : page.view;
			seen.push({
				statuses: [a?.status, no?.status].sort(),
				pageFollows: allowed === (a?.status === 200),
			});
			expect(await rows()).toBe(0);
		}
		expect(seen).toEqual(Array(5).fill({ statuses: [200, 404], pageFollows: true }));
	});
});

describe("the code", () => {
	it("is asked for when missing, with 5 tries left", async () => {
		const r = await stranger();
		expect(await refusedCode(r.id)).toEqual([
			412,
			"PRECONDITION_FAILED",
			{ reason: "code_needed", triesLeft: 5 },
		]);
		expect((await list()).requests.map((q) => [q.id, q.state, q.needsCode])).toEqual([
			[r.id, "asking", true],
		]);
	});

	it("counts wrong tries 4 to 1, ends the request at the fifth, and then refuses the right one", async () => {
		const r = await stranger();
		const seen: unknown[] = [];
		for (let i = 0; i < 4; i++) seen.push(await refusedCode(r.id, r.wrong));
		expect(seen).toEqual(
			[4, 3, 2, 1].map((triesLeft) => [412, "PRECONDITION_FAILED", { reason: "code_wrong", triesLeft }]),
		);
		expect((await refusedCode(r.id, r.wrong)).slice(0, 2)).toEqual([404, "NOT_FOUND"]);
		expect((await refusedCode(r.id, r.code)).slice(0, 2)).toEqual([404, "NOT_FOUND"]);
		expect([await grants(), (await list()).requests]).toEqual([0, []]);
		expect((await view(here, r.id, r.browser)).view).not.toBe("wait");
	});

	it("allows a browser that isn't the owner's with the right code, after a wrong one", async () => {
		const r = await stranger();
		await refusedCode(r.id, r.wrong);
		const done = await allowRoute(r.id, LIMITS, r.code);
		expect([done.status, done.body.state]).toEqual([200, "allowed"]);
		const page = await view(here, r.id, r.browser);
		expect(page.view === "continue" && page.allowed).toBe(true);
	});

	it("is not needed once the owner's own browser opened the page, and is needed until then", async () => {
		const r = await ask(here);
		expect((await list()).requests.map((q) => q.needsCode)).toEqual([true]);
		const page = await view(here, r.id, r.browser, owner);
		expect(page.view === "answer" && [page.request.id, page.request.needsCode]).toEqual([r.id, false]);
		expect((await list()).requests.map((q) => q.needsCode)).toEqual([false]);
		expect((await allowRoute(r.id)).status).toBe(200);
	});
});

describe("only the browser that opened it", () => {
	const name = (address: string) => `pl_connect_${address}_view`;

	it("shows ended to another browser, to no cookie, and to another request's or address's cookie", async () => {
		const mine = await ask(here);
		const other = await ask(here);
		const https = await ask(there);
		const cookies = [...other.browser.seen, ...https.browser.seen];
		expect(cookies.length).toBeGreaterThan(0);
		const tried = [
			await view(here, mine.id, new Browser()),
			await view(here, mine.id, new Browser(), owner),
			await view(here, mine.id, other.browser, owner),
		];
		for (const value of cookies)
			tried.push(await view(here, mine.id, new Browser(), null, `${name("local")}=${value}`));
		expect(tried).toEqual(tried.map(() => ENDED));
		expect((await view(here, mine.id, mine.browser)).view).toBe("wait");
	});

	it("gives no code to another browser that has the continue address", async () => {
		const r = await ask(here);
		const other = await ask(here);
		await allowOwn(r);
		const next = await continueTo(r);
		const tries = [await new Browser().get(here, next), await other.browser.get(here, next)];
		expect(tries.map((t) => new URL(t.headers.location ?? "http://none").searchParams.get("code"))).toEqual([
			null,
			null,
		]);
		const own = await r.browser.get(here, next);
		expect(own.headers.location?.startsWith(`${REDIRECT}?code=`)).toBe(true);
	});

	it("lets the continue address work once", async () => {
		const r = await ask(here);
		await allowOwn(r);
		const next = await continueTo(r);
		const code = async () => {
			const reply = await r.browser.get(here, next);
			return reply.headers.location ? new URL(reply.headers.location).searchParams.has("code") : false;
		};
		expect([await code(), await code()]).toEqual([true, false]);
	});
});

describe("the two addresses", () => {
	it("each finish a request of their own, open at once, and each token works on its own only", async () => {
		const l = await ask(here);
		const h = await ask(there);
		await allowOwn(l);
		await allowOwn(h);
		const a = await exchangeCode(l, await codeOfRequest(l));
		const b = await exchangeCode(h, await codeOfRequest(h));
		expect([a.status, b.status]).toEqual([200, 200]);
		expect([
			(await mcp(here, a.json.access_token)).status,
			(await mcp(there, a.json.access_token)).status,
			(await mcp(there, b.json.access_token)).status,
			(await mcp(here, b.json.access_token)).status,
		]).toEqual([200, 401, 200, 401]);
		expect(await rows()).toBe(2);
	});
});

describe("refusing", () => {
	it("sends the browser back to the app with access_denied and leaves no app", async () => {
		const r = await ask(here);
		await view(here, r.id, r.browser, owner);
		const no = await refuseRoute(r.id);
		expect([no.status, no.body]).toEqual([200, { refused: true }]);
		const page = await view(here, r.id, r.browser, owner);
		expect(page.view === "continue" && page.allowed).toBe(false);
		const to = await goOn(r);
		expect([`${to?.origin}${to?.pathname}`, to?.searchParams.get("error"), to?.searchParams.get("code")]).toEqual([
			REDIRECT,
			"access_denied",
			null,
		]);
		expect([await rows(), (await list()).clients]).toEqual([0, []]);
		expect(app.service.state).toBe("open");
		expect((await api("GET", "/tool-clients")).status).toBe(200);
	});
});
