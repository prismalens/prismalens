// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Calls at /mcp: what is answered, how many, and from whom. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	advance,
	cleanUp,
	connectDatabase,
	freeze,
	fresh,
	INITIALIZE,
	local,
	mcp,
	MCP_HEADERS,
	onlyClient,
	prisma,
	REDIRECT,
	refresh,
	registerRaw,
	signIn,
	start,
	storeSwitch,
	tokenRequest,
} from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 60_000 });

let ports: { local: number; https: number };

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	ports = await fresh();
});
afterEach(async () => {
	await cleanUp();
});

const side = async () => local(await start(), ports);

const made = (i: number) => `made-up-token-${String(i).padStart(30, "0")}`;

async function inBatches<T>(count: number, size: number, one: (i: number) => Promise<T>): Promise<T[]> {
	const out: T[] = [];
	for (let i = 0; i < count; i += size)
		out.push(...(await Promise.all(Array.from({ length: Math.min(size, count - i) }, (_, j) => one(i + j)))));
	return out;
}

describe("a call", () => {
	it("is answered by an MCP server named prismalens, and noted as use at most once a minute", async () => {
		freeze();
		const s = await side();
		const { access } = await signIn(s);
		advance(1000);
		const first = await mcp(s, access);
		expect(first.status).toBe(200);
		expect(first.json?.result?.serverInfo?.name).toBe("prismalens");
		const at = new Date(Date.now());
		expect((await onlyClient()).lastUsedAt).toEqual(at);
		advance(30_000);
		expect((await mcp(s, access)).status).toBe(200);
		expect((await onlyClient()).lastUsedAt).toEqual(at);
		advance(31_000);
		expect((await mcp(s, access)).status).toBe(200);
		expect((await onlyClient()).lastUsedAt).toEqual(new Date(Date.now()));
	});

	it.each([
		["off", false],
		["unreadable", "maybe"],
	])("is answered 503 while the port is open and the switch is %s, and 200 with the same token once it is on", async (_, stored) => {
		const s = await side();
		const { access } = await signIn(s);
		await storeSwitch(stored);
		const refused = await mcp(s, access);
		expect([refused.status, refused.json?.error, refused.headers["www-authenticate"]]).toEqual([503, "off", undefined]);
		await storeSwitch(true);
		expect((await mcp(s, access)).status).toBe(200);
	});

	it("without a token is answered 401 pointing at the resource's description and scope", async () => {
		const s = await side();
		const reply = await mcp(s, null);
		const header = String(reply.headers["www-authenticate"]);
		expect(reply.status).toBe(401);
		expect(header).toContain(`resource_metadata="${s.origin}/.well-known/oauth-protected-resource/mcp"`);
		expect(header).toContain('scope="threads"');
		expect(header).not.toContain("invalid_token");
	});

	it("with a made-up token is answered 401 invalid_token", async () => {
		const s = await side();
		const reply = await mcp(s, made(1));
		const header = String(reply.headers["www-authenticate"]);
		expect(reply.status).toBe(401);
		expect(header).toContain(`resource_metadata="${s.origin}/.well-known/oauth-protected-resource/mcp"`);
		expect(header).toContain('scope="threads"');
		expect(header).toContain('error="invalid_token"');
	});

	it("with a body over 1 MiB is answered 413", async () => {
		const s = await side();
		const { access } = await signIn(s);
		const body = (pad: number) =>
			JSON.stringify({ ...JSON.parse(INITIALIZE), params: { ...JSON.parse(INITIALIZE).params, pad: "a".repeat(pad) } });
		expect((await mcp(s, access, {}, body(1024 * 1024 + 1))).status).toBe(413);
		expect((await mcp(s, access, {}, body(900 * 1024))).status).toBe(200);
	});

	it("looks up 300 made-up tokens a minute, then answers 429 to unknown ones while a real app's call still works", async () => {
		freeze();
		const s = await side();
		const { access } = await signIn(s);
		const seen = await inBatches(300, 25, async (i) => (await mcp(s, made(i))).status);
		expect(seen).toEqual(Array(300).fill(401));
		expect((await mcp(s, made(300))).status).toBe(429);
		expect((await mcp(s, access)).status).toBe(200);
		advance(61_000);
		expect((await mcp(s, made(301))).status).toBe(401);
	});

	it("keeps each real call and a refresh within five seconds during a flood of 2,000 junk requests", async () => {
		const s = await side();
		const app = await signIn(s);
		type Timed = { status: number; ms: number };
		const calls: Promise<Timed>[] = [];
		const refreshes: Promise<Timed>[] = [];
		const measure = async (send: () => Promise<{ status: number }>): Promise<Timed> => {
			const from = performance.now();
			const { status } = await send();
			return { status, ms: performance.now() - from };
		};
		let done = 0;
		const junk = async (i: number) => {
			if (i % 3 === 0) await registerRaw(s, { client_name: `junk ${i}`, redirect_uris: [REDIRECT] });
			else if (i % 3 === 1)
				await tokenRequest(s, { grant_type: "refresh_token", refresh_token: made(i), client_id: "nobody" });
			else await mcp(s, made(i));
			done++;
			if (done % 90 === 0 && calls.length < 20) calls.push(measure(() => mcp(s, app.access)));
			if (done === 1000) refreshes.push(measure(() => refresh(s, app)));
		};
		let next = 0;
		const worker = async () => {
			while (next < 2000) {
				await junk(next++);
			}
		};
		await Promise.all(Array.from({ length: 50 }, worker));
		const called = await Promise.all(calls);
		const refreshed = await Promise.all(refreshes);
		expect(done).toBe(2000);
		expect(called.map((t) => t.status)).toEqual(Array(20).fill(200));
		expect(refreshed.map((t) => t.status)).toEqual([200]);
		expect([...called, ...refreshed].filter((t) => t.ms >= 5000)).toEqual([]);
	});
});

