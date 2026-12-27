// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Calls at /mcp: what is answered, how many, and from whom. */
import { type ChildProcess, spawn } from "node:child_process";
import { AGENT_MARK } from "@prismalens/agent-host";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	advance,
	allow,
	cleanUp,
	connectDatabase,
	exchange,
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
	type Side,
	signIn,
	start,
	storeSwitch,
	tokenRequest,
} from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 60_000 });

let ports: { local: number; https: number };
const children: ChildProcess[] = [];

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	ports = await fresh();
});
afterEach(async () => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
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

	it("is taken 600 times a minute for one sign-in, then answered 429 until the minute is over", async () => {
		freeze();
		const s = await side();
		const one = await signIn(s);
		const two = await signIn(s);
		const seen = await inBatches(600, 20, async () => (await mcp(s, one.access)).status);
		expect(seen.filter((status) => status === 200).length).toBe(600);
		expect((await mcp(s, one.access)).status).toBe(429);
		expect((await mcp(s, two.access)).status).toBe(200);
		advance(61_000);
		expect((await mcp(s, one.access)).status).toBe(200);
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

/** One HTTP request made by a child process, so the connection's owner is that process. */
const CHILD = `const r=JSON.parse(process.env.PL_TEST_REQUEST);fetch(r.url,r.init).then(async(x)=>process.stdout.write(JSON.stringify({status:x.status,text:await x.text()})))`;

function fromChild(marked: boolean, url: string, init: object): Promise<{ status: number; text: string }> {
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().endsWith(AGENT_MARK)));
	const child = spawn(process.execPath, ["-e", CHILD], {
		env: { ...env, PL_TEST_REQUEST: JSON.stringify({ url, init }), ...(marked ? { [AGENT_MARK]: "1" } : {}) },
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	children.push(child);
	return new Promise((resolve, reject) => {
		let out = "";
		let err = "";
		child.stdout?.on("data", (d) => {
			out += d;
		});
		child.stderr?.on("data", (d) => {
			err += d;
		});
		child.on("close", () => {
			try {
				resolve(JSON.parse(out));
			} catch {
				reject(new Error(`the child's request failed: ${err}`));
			}
		});
	});
}

const post = (s: Side, path: string, headers: Record<string, string>, body: string) =>
	[`${s.origin}${path}`, { method: "POST", headers, body }] as const;

describe("a program inside an agent PrismaLens runs", () => {
	it("is refused 403 inside_agent at /mcp with a valid token, where the same program without the mark gets 200", async () => {
		const s = await side();
		const { access } = await signIn(s);
		const request = post(s, "/mcp", { ...MCP_HEADERS, authorization: `Bearer ${access}` }, INITIALIZE);
		const inside = await fromChild(true, ...request);
		const outside = await fromChild(false, ...request);
		expect(inside.status).toBe(403);
		expect(inside.text).toContain("inside_agent");
		expect(outside.status).toBe(200);
	});

	it("is refused 403 at /register, where the same program without the mark registers", async () => {
		const s = await side();
		const request = post(
			s,
			"/register",
			{ "content-type": "application/json" },
			JSON.stringify({ client_name: "x", redirect_uris: [REDIRECT] }),
		);
		const inside = await fromChild(true, ...request);
		expect(inside.status).toBe(403);
		expect(inside.text).toContain("inside_agent");
		expect((await fromChild(false, ...request)).status).toBe(201);
	});

	it("is refused 403 when it exchanges a code, and nothing gets connected", async () => {
		const s = await side();
		const a = await allow(s);
		const form = new URLSearchParams({
			grant_type: "authorization_code",
			code: a.code,
			client_id: a.clientId,
			code_verifier: a.verifier,
			redirect_uri: REDIRECT,
		}).toString();
		const inside = await fromChild(
			true,
			...post(s, "/token", { "content-type": "application/x-www-form-urlencoded" }, form),
		);
		expect(inside.status).toBe(403);
		expect(inside.text).toContain("inside_agent");
		expect(await prisma.toolClient.count()).toBe(0);
		const unmarked = await allow(s);
		expect((await exchange(s, unmarked)).status).toBe(200);
	});

	it("is let through when it refreshes", async () => {
		const s = await side();
		const a = await signIn(s);
		const form = new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: a.refresh,
			client_id: a.clientId,
		}).toString();
		const reply = await fromChild(
			true,
			...post(s, "/token", { "content-type": "application/x-www-form-urlencoded" }, form),
		);
		expect(reply.status).toBe(200);
		expect(JSON.parse(reply.text).access_token).toEqual(expect.any(String));
	});
});
