// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Registering an app and signing it in: OAuth code with PKCE, and the person's answer. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	advance,
	allow,
	Browser,
	cleanUp,
	connectDatabase,
	decide,
	events,
	exchange,
	freeze,
	fresh,
	HTTPS_ORIGIN,
	https,
	LIMITS,
	local,
	mcp,
	onlyClient,
	openSignIn,
	prisma,
	REDIRECT,
	refresh,
	register,
	registerRaw,
	signIn,
	start,
	tokenRequest,
} from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 30_000 });

const MINUTE = 60_000;
let ports: { local: number; https: number };

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	ports = await fresh();
});
afterEach(cleanUp);

const side = async () => local(await start(), ports);

const answer = (location: string | undefined) => {
	const url = location ? new URL(location) : null;
	return {
		to: url ? `${url.origin}${url.pathname}` : null,
		code: url?.searchParams.get("code") ?? null,
		error: url?.searchParams.get("error") ?? null,
		state: url?.searchParams.get("state") ?? null,
		iss: url?.searchParams.get("iss") ?? null,
	};
};

describe("registering", () => {
	it("answers 201 with the cleaned name and only the loopback return addresses, and no secret", async () => {
		const s = await side();
		const kept = ["http://localhost:1/a", "http://127.0.0.1/b", "http://[::1]:65000/c"];
		const reply = await registerRaw(s, {
			client_name: "\u202eClaude\nCode\u200b",
			redirect_uris: [
				...kept,
				"https://localhost/d",
				"http://example.com/e",
				"http://user@localhost/f",
				"http://localhost/g#h",
				"http://localhost\\@example.com/i",
				"app://callback",
			],
			token_endpoint_auth_method: "client_secret_basic",
		});
		expect(reply.status).toBe(201);
		expect(reply.json).toMatchObject({
			client_name: "Claude Code",
			redirect_uris: kept,
			token_endpoint_auth_method: "none",
		});
		expect(reply.text).not.toContain("client_secret");
		const rows = await prisma.toolClientRecord.findMany({});
		expect(rows.length).toBe(1);
		expect(rows[0]?.payload).not.toContain("client_secret");
		expect(rows[0]?.payload).toContain("Claude Code");
	});

	it("answers 400 invalid_redirect_uri when no return address is on this computer", async () => {
		const s = await side();
		const reply = await registerRaw(s, {
			client_name: "x",
			redirect_uris: ["https://example.com/cb", "http://example.com/cb"],
		});
		expect([reply.status, reply.json?.error]).toEqual([400, "invalid_redirect_uri"]);
		expect(await prisma.toolClientRecord.count()).toBe(0);
	});

	it("answers 415 to a body that is not JSON", async () => {
		const s = await side();
		const reply = await registerRaw(s, "client_name=x", { "content-type": "application/x-www-form-urlencoded" });
		expect(reply.status).toBe(415);
	});

	it("answers 413 over 16 KiB and takes a body under it", async () => {
		const s = await side();
		const body = (pad: number) => ({ client_name: "x", redirect_uris: [REDIRECT], software_id: "a".repeat(pad) });
		expect((await registerRaw(s, body(17 * 1024))).status).toBe(413);
		expect((await registerRaw(s, body(15 * 1024))).status).toBe(201);
	});

	it("takes 20 in a minute, then answers 429 with Retry-After until the minute is over", async () => {
		freeze();
		const s = await side();
		const body = { client_name: "x", redirect_uris: [REDIRECT] };
		const first: number[] = [];
		for (let i = 0; i < 20; i++) first.push((await registerRaw(s, body)).status);
		expect(first).toEqual(Array(20).fill(201));
		const over = await registerRaw(s, body);
		expect(over.status).toBe(429);
		expect(over.headers["retry-after"]).toBe("60");
		advance(MINUTE + 1000);
		expect((await registerRaw(s, body)).status).toBe(201);
	});

	it("keeps at most 100 registrations nobody allowed, dropping the oldest", async () => {
		freeze();
		const s = await side();
		const ids: string[] = [];
		for (let i = 0; i < 101; i++) {
			if (i % 20 === 0) advance(MINUTE + 1000);
			else advance(1000);
			ids.push(await register(s));
		}
		const oldest = await openSignIn(s, new Browser(), ids[0] as string);
		const next = await openSignIn(s, new Browser(), ids[1] as string);
		expect([oldest.uid === null, next.uid === null]).toEqual([true, false]);
		expect(oldest.location).toBeUndefined();
	});

	it("never drops the oldest registration while its approval waits to be collected", async () => {
		freeze();
		const s = await side();
		const oldest = await register(s);
		for (let i = 1; i < 100; i++) {
			advance(i % 19 === 0 ? MINUTE + 1000 : 1000);
			await register(s);
		}
		await allow(s, { clientId: oldest });
		advance(MINUTE + 1000);
		await register(s);
		expect((await openSignIn(s, new Browser(), oldest)).uid).toEqual(expect.any(String));
	});

	it("keeps a registration nobody allowed for one hour", async () => {
		freeze();
		const s = await side();
		const id = await register(s);
		advance(59 * MINUTE);
		expect((await openSignIn(s, new Browser(), id)).uid).toEqual(expect.any(String));
		advance(2 * MINUTE);
		const late = await openSignIn(s, new Browser(), id);
		expect([late.uid, late.location]).toEqual([null, undefined]);
	});
});

describe("signing in", () => {
	it("goes from the request to the app's return address with a code, the state and the issuer", async () => {
		const s = await side();
		const clientId = await register(s);
		const browser = new Browser();
		const opened = await openSignIn(s, browser, clientId, { scope: "threads", resource: `${s.origin}/mcp` });
		expect(opened.status).toBe(303);
		expect(opened.uid).toEqual(expect.any(String));
		const next = await decide(s, opened.uid, LIMITS);
		const done = await browser.get(s, next as string);
		expect(done.status).toBe(303);
		expect(answer(done.headers.location)).toEqual({
			to: REDIRECT,
			code: expect.any(String),
			error: null,
			state: opened.state,
			iss: s.origin,
		});
	});

	it("goes back with access_denied when the person refuses, and connects nothing", async () => {
		const s = await side();
		const browser = new Browser();
		const opened = await openSignIn(s, browser, await register(s));
		const next = await decide(s, opened.uid, null);
		const done = await browser.get(s, next as string);
		expect(done.status).toBe(303);
		expect(answer(done.headers.location)).toEqual({
			to: REDIRECT,
			code: null,
			error: "access_denied",
			state: opened.state,
			iss: s.origin,
		});
		expect(await prisma.toolClient.count()).toBe(0);
	});

	it("takes one answer to a request", async () => {
		const s = await side();
		const opened = await openSignIn(s, new Browser(), await register(s));
		expect(await decide(s, opened.uid, LIMITS)).toEqual(expect.any(String));
		expect(await decide(s, opened.uid, LIMITS)).toBeNull();
		expect(await decide(s, opened.uid, null)).toBeNull();
	});

	it("gives no code to a browser other than the one that opened the request", async () => {
		const s = await side();
		const browser = new Browser();
		const opened = await openSignIn(s, browser, await register(s));
		const next = (await decide(s, opened.uid, LIMITS)) as string;
		const stranger = await new Browser().get(s, next);
		expect(answer(stranger.headers.location).code).toBeNull();
		const own = await browser.get(s, next);
		expect(answer(own.headers.location).code).toEqual(expect.any(String));
	});

	it("asks the person again when the same browser and app sign in once more", async () => {
		const s = await side();
		const first = await signIn(s);
		const again = await openSignIn(s, first.browser, first.clientId);
		expect([again.status, again.uid === null]).toEqual([303, false]);
	});

	it("lets a request be answered for 5 minutes and no longer", async () => {
		freeze();
		const s = await side();
		const clientId = await register(s);
		const early = await openSignIn(s, new Browser(), clientId);
		const late = await openSignIn(s, new Browser(), clientId);
		advance(5 * MINUTE - 1000);
		expect(await decide(s, early.uid, LIMITS)).toEqual(expect.any(String));
		advance(2000);
		expect(await decide(s, late.uid, LIMITS)).toBeNull();
	});

	it("holds at most 10 requests at once, and takes another after they expire", async () => {
		freeze();
		const s = await side();
		const clientId = await register(s);
		const reached: boolean[] = [];
		for (let i = 0; i < 11; i++) reached.push((await openSignIn(s, new Browser(), clientId)).uid !== null);
		expect(reached).toEqual([...Array(10).fill(true), false]);
		advance(5 * MINUTE + 1000);
		expect((await openSignIn(s, new Browser(), clientId)).uid).toEqual(expect.any(String));
	});

	it("takes any port on the registered loopback return address", async () => {
		const s = await side();
		const clientId = await register(s);
		const browser = new Browser();
		const other = "http://127.0.0.1:50222/callback";
		const opened = await openSignIn(s, browser, clientId, { redirect_uri: other });
		const next = (await decide(s, opened.uid, LIMITS)) as string;
		const done = await browser.get(s, next);
		expect(answer(done.headers.location).to).toBe(other);
	});

	it.each([
		"http://127.0.0.1:43111/other",
		"http://localhost:43111/callback",
		"http://example.com:43111/callback",
		"https://127.0.0.1:43111/callback",
	])("refuses the return address %s without sending the browser anywhere", async (redirect_uri) => {
		const s = await side();
		const clientId = await register(s);
		expect((await openSignIn(s, new Browser(), clientId)).uid).toEqual(expect.any(String));
		const bad = await openSignIn(s, new Browser(), clientId, { redirect_uri });
		expect([bad.status, bad.location]).toEqual([400, undefined]);
	});

	it.each([
		["a missing challenge", { code_challenge: null, code_challenge_method: null }],
		["a plain challenge", { code_challenge_method: "plain" }],
	])("refuses %s with invalid_request", async (_what, over) => {
		const s = await side();
		const opened = await openSignIn(s, new Browser(), await register(s), over);
		expect([opened.uid, opened.error]).toEqual([null, "invalid_request"]);
	});

	it("connects nothing until the app collects the code, then records the app as allowed", async () => {
		freeze();
		const s = await side();
		const allowed = await allow(s, { limits: { scope: "view", level: "supervised", projects: [] } });
		expect(await prisma.toolClient.count()).toBe(0);
		expect(await events()).toEqual([]);
		const reply = await exchange(s, allowed);
		expect(reply.status).toBe(200);
		expect(reply.json).toMatchObject({
			access_token: expect.any(String),
			refresh_token: expect.any(String),
			expires_in: 3600,
		});
		expect(await onlyClient()).toMatchObject({
			name: "Claude Code",
			kind: "claude-code",
			address: "local",
			scope: "view",
			level: "supervised",
			projects: "[]",
			offAt: null,
			offReason: null,
			lastUsedAt: null,
			signInId: expect.any(String),
		});
		expect(await events()).toEqual([{ by: "person", what: "connected", reason: null }]);
		expect((await mcp(s, reply.json.access_token)).status).toBe(200);
	});

	it("refuses a code with the wrong verifier or return address", async () => {
		const s = await side();
		const a = await allow(s);
		const b = await allow(s);
		const wrongVerifier = await exchange(s, a, { code_verifier: "x".repeat(43) });
		const wrongReturn = await exchange(s, b, { redirect_uri: "http://127.0.0.1:43111/other" });
		expect([wrongVerifier.status, wrongVerifier.json?.error]).toEqual([400, "invalid_grant"]);
		expect([wrongReturn.status, wrongReturn.json?.error]).toEqual([400, "invalid_grant"]);
		expect(await prisma.toolClient.count()).toBe(0);
	});

	it("reuses the app's row, with a new sign-in, when it is allowed again after being turned off", async () => {
		freeze();
		const s = await side();
		const first = await signIn(s);
		const before = await onlyClient();
		await s.app.clients.turnOff(before.id, "disconnected", "person");
		advance(2 * 60 * MINUTE);
		const again = await signIn(s, { clientId: first.clientId });
		const after = await prisma.toolClient.findMany({});
		expect(after.map((c) => [c.id, c.offAt, c.offReason])).toEqual([[before.id, null, null]]);
		expect(after[0]?.signInId).toEqual(expect.any(String));
		expect(after[0]?.signInId).not.toBe(before.signInId);
		expect([(await mcp(s, first.access)).status, (await mcp(s, again.access)).status]).toEqual([401, 200]);
	});

	it("gives a new pair of tokens at each refresh, and notes the use", async () => {
		freeze();
		const s = await side();
		const first = await signIn(s);
		expect((await onlyClient()).lastUsedAt).toBeNull();
		advance(5 * MINUTE);
		const second = await refresh(s, first);
		expect([second.status, second.json?.expires_in]).toEqual([200, 3600]);
		expect((await onlyClient()).lastUsedAt).toEqual(new Date(Date.now()));
		const third = await refresh(s, { clientId: first.clientId, refresh: second.json.refresh_token });
		expect(third.status).toBe(200);
		expect(new Set([first.access, second.json.access_token, third.json.access_token]).size).toBe(3);
		expect(new Set([first.refresh, second.json.refresh_token, third.json.refresh_token]).size).toBe(3);
		expect((await mcp(s, third.json.access_token)).status).toBe(200);
	});
});

describe("the two addresses on one database", () => {
	const two = async () => {
		const app = await start();
		await app.service.open(HTTPS_ORIGIN);
		return { l: local(app, ports), h: https(app, ports) };
	};

	it("refuses each address's token on the other's port", async () => {
		const { l, h } = await two();
		const a = await signIn(l);
		const b = await signIn(h);
		expect([
			(await mcp(l, a.access)).status,
			(await mcp(h, a.access)).status,
			(await mcp(h, b.access)).status,
			(await mcp(l, b.access)).status,
		]).toEqual([200, 401, 200, 401]);
	});

	it("does not know on one address a client registered on the other", async () => {
		const { l, h } = await two();
		const localId = await register(l);
		const httpsId = await register(h);
		const onHttps = await openSignIn(h, new Browser(), localId);
		const onLocal = await openSignIn(l, new Browser(), httpsId);
		expect([onHttps.uid, onHttps.location, onLocal.uid, onLocal.location]).toEqual([
			null,
			undefined,
			null,
			undefined,
		]);
		expect((await openSignIn(l, new Browser(), localId)).uid).toEqual(expect.any(String));
		expect((await openSignIn(h, new Browser(), httpsId)).uid).toEqual(expect.any(String));
	});

	it("refuses a code and a refresh token of one address at the other", async () => {
		const { l, h } = await two();
		const allowed = await allow(l);
		const httpsId = await register(h);
		const crossed = await exchange(h, { ...allowed, clientId: httpsId });
		expect([crossed.status, crossed.json?.error]).toEqual([400, "invalid_grant"]);
		const own = await exchange(l, allowed);
		expect(own.status).toBe(200);
		const moved = await tokenRequest(h, {
			grant_type: "refresh_token",
			refresh_token: own.json.refresh_token,
			client_id: httpsId,
		});
		expect([moved.status, moved.json?.error]).toEqual([400, "invalid_grant"]);
		expect((await mcp(l, own.json.access_token)).status).toBe(200);
	});
});
