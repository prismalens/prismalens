// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One press of Sign in against a made-up server and sign-in service on this computer; the test plays the browser. */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbound } from "./outbound.js";
import { SignInFlow, type SignInServer } from "./sign-in-flow.js";
import { type SettingRows, SignIns } from "./sign-ins.js";

vi.setConfig({ testTimeout: 30_000 });

const HOME = "http://localhost:6474";

let service: Server;
let base: string;
let port: number;
let posts: { path: string; body: string; authorization?: string }[];
/** Changes to what the sign-in service says of itself, and its answers. */
let says: Record<string, unknown>;
let answers: Record<string, { status: number; body: unknown }>;
let names: Record<string, string[]>;
let dir: string;
let signIns: SignIns;
let outbound: Outbound;
let flow: SignInFlow;
let server: SignInServer;
let issued: number;
/** What happens while the service makes the tokens. */
let during: () => Promise<unknown>;

beforeAll(async () => {
	service = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => {
			body += c;
		});
		req.on("end", () => {
			const path = (req.url ?? "").split("?")[0] as string;
			const json = (status: number, value: unknown, headers = {}) =>
				res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
			if (req.method === "POST") posts.push({ path, body, authorization: req.headers.authorization });
			const set = answers[path];
			if (set) return json(set.status, set.body);
			if (path === "/mcp") return res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="read"` }).end();
			if (path === "/.well-known/oauth-protected-resource") return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
			if (path === "/.well-known/oauth-authorization-server")
				return json(200, {
					issuer: base,
					authorization_endpoint: `${base}/authorize`,
					token_endpoint: `${base}/token`,
					registration_endpoint: `${base}/register`,
					revocation_endpoint: `${base}/revoke`,
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
					...says,
				});
			if (path === "/register") return json(201, { ...JSON.parse(body), client_id: "made-here" });
			if (path === "/token") {
				issued += 1;
				const n = issued;
				return void during().then(() => json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, token_type: "Bearer", expires_in: 3600 }));
			}
			if (path === "/revoke") return res.writeHead(200).end();
			return res.writeHead(404).end();
		});
	});
	await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
	port = (service.address() as AddressInfo).port;
	base = `http://localhost:${port}`;
});
afterAll(() => {
	service.closeAllConnections();
	service.close();
});

beforeEach(() => {
	posts = [];
	says = {};
	answers = {};
	issued = 0;
	during = async () => undefined;
	names = {};
	dir = mkdtempSync(join(tmpdir(), "pl-flow-"));
	const rows = new Map<string, { key: string; value: string }>();
	const setting: SettingRows = {
		findUnique: async ({ where }) => rows.get(where.key) ?? null,
		findMany: async () => [...rows.values()],
		upsert: async ({ where, create }) => rows.set(where.key, { key: where.key, value: create.value }),
		deleteMany: async ({ where }) => rows.delete(where.key),
	};
	signIns = new SignIns({ setting }, { encryptToBase64: (v) => JSON.stringify(v), decryptFromBase64: (v) => JSON.parse(v) }, join(dir, "ended.json"));
	outbound = new Outbound({ own: () => ({ ports: [6474], names: [] }), network: () => ({}), lookup: async (h) => names[h] ?? ["127.0.0.1"] });
	flow = new SignInFlow({ signIns, outbound });
	server = { id: "srv", hash: "h", name: "linear", url: `${base}/mcp` };
});
afterEach(async () => {
	flow.cancel(server);
	await outbound.close();
	rmSync(dir, { recursive: true, force: true });
});

const start = (moreAccess = false, origin = HOME) => new URL(flow.start(server, { origin, moreAccess }).url);
const open = (link: URL) => flow.open(link.searchParams.get("link") ?? "");
/** Presses, opens the link and gives what the service and the browser now hold. */
async function press(moreAccess = false) {
	const { to, cookie = "" } = await open(start(moreAccess));
	const at = new URL(to, HOME);
	return { at, state: at.searchParams.get("state") ?? "", cookie: cookie.split(";")[0] as string };
}
const back = (state: string, cookie: string, more: Record<string, string> = { code: "c" }, id = server.id) => flow.finish(id, { state, ...more }, cookie);
const kept = () => signIns.read(server);
const DONE = "/settings?tab=tools&server=linear&signIn=done";
const FAILED = "/settings?tab=tools&server=linear&signIn=failed";
const UNKNOWN = "/settings?tab=tools&signIn=failed";

describe("signing in", () => {
	it("registers, sends the person to the service with PKCE, and keeps what comes back", async () => {
		const link = start();
		expect([link.origin, link.pathname]).toEqual([HOME, "/api/mcp/sign-in/start"]);
		expect(flow.signingInSince(server)).toBeGreaterThan(0);
		const { to, cookie = "" } = await open(link);
		const q = new URL(to).searchParams;
		expect(to.startsWith(`${base}/authorize?`)).toBe(true);
		expect([q.get("client_id"), q.get("redirect_uri"), q.get("scope"), q.get("code_challenge_method"), q.get("resource")]).toEqual([
			"made-here",
			`${HOME}/api/mcp/sign-in/srv/return`,
			"read",
			"S256",
			`${base}/mcp`,
		]);
		expect(cookie).toMatch(/^pl_signin_[0-9a-f]{12}=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/api\/mcp\/sign-in\/srv\/return; Max-Age=600$/);
		expect(await back(q.get("state") ?? "", cookie.split(";")[0] as string)).toEqual({ to: DONE });
		const s = (await kept())?.signIn;
		expect([s?.tokens.access_token, s?.scope, s?.client.client_id, s?.service.resource]).toEqual(["access-1", "read", "made-here", `${base}/mcp`]);
		expect(flow.signingInSince(server)).toBeNull();
	});
	it("marks the cookie Secure on an HTTPS address and returns there", async () => {
		const { to, cookie } = await open(start(false, "https://pl.example"));
		expect(cookie).toMatch(/; Secure$/);
		expect(new URL(to).searchParams.get("redirect_uri")).toBe("https://pl.example/api/mcp/sign-in/srv/return");
	});
	it("uses the person's own client, and registers nothing", async () => {
		await signIns.change(server, (k) => ({ ...k, client: { id: "mine", secret: "shh" } }));
		const { at, state, cookie } = await press();
		expect(at.searchParams.get("client_id")).toBe("mine");
		expect(await back(state, cookie)).toEqual({ to: DONE });
		expect(posts.map((p) => p.path)).toEqual(["/mcp", "/token"]);
	});
	it("asks for what a tool was refused only from Give access", async () => {
		await signIns.change(server, (k) => ({ ...k, needs: { scope: "write", metadata: null, tools: ["t"] } }));
		expect((await press()).at.searchParams.get("scope")).toBe("read");
		expect((await press(true)).at.searchParams.get("scope")?.split(" ").sort()).toEqual(["read", "write"]);
	});
});

describe("the row shows where the person signs in when it isn't the server's own site (B6)", () => {
	it.each([
		["the server's own host", "localhost", null],
		["a host under it", "login.localhost", null],
		["another host", "accounts.example", "accounts.example"],
	])("%s", async (_what, host, expected) => {
		names[host] = ["127.0.0.1"];
		says = { authorization_endpoint: `http://${host}:${port}/authorize` };
		const { at } = await press();
		expect(at.hostname).toBe(host);
		expect((await kept())?.signsInAt).toBe(expected);
	});
});

describe("only the browser that opened the link can finish, once", () => {
	it("a link works once", async () => {
		const link = start();
		await open(link);
		expect(await open(link)).toEqual({ to: UNKNOWN });
	});
	it.each([
		["no cookie", "", "srv"],
		["another browser's cookie", "pl_signin_000000000000=x", "srv"],
		["another server's address", null, "other"],
	])("refuses a return with %s, and still takes the right one after", async (_what, cookie, id) => {
		const p = await press();
		expect(await flow.finish(id, { state: p.state, code: "c" }, cookie ?? p.cookie)).toEqual({ to: UNKNOWN });
		expect(await back(p.state, p.cookie)).toEqual({ to: DONE });
	});
	it("refuses the same return twice", async () => {
		const { state, cookie } = await press();
		await back(state, cookie);
		expect(await back(state, cookie)).toEqual({ to: UNKNOWN });
		expect(posts.filter((p) => p.path === "/token")).toHaveLength(1);
	});
	it("refuses a return from another issuer", async () => {
		const { state, cookie } = await press();
		expect(await back(state, cookie, { code: "c", iss: "https://evil.example" })).toEqual({ to: FAILED });
		expect(posts.filter((p) => p.path === "/token")).toHaveLength(0);
	});
	it("refuses a return without an issuer from a service that promised one", async () => {
		says = { authorization_response_iss_parameter_supported: true };
		const { state, cookie } = await press();
		expect(await back(state, cookie)).toEqual({ to: FAILED });
		expect(await back(state, cookie, { code: "c", iss: base })).toEqual({ to: DONE });
	});
	it("a newer press or Cancel ends the one before", async () => {
		const first = await press();
		const second = await press();
		expect(await back(first.state, first.cookie)).toEqual({ to: UNKNOWN });
		flow.cancel(server);
		expect(await back(second.state, second.cookie)).toEqual({ to: UNKNOWN });
		expect((await kept())?.signIn).toBeNull();
	});
	it("signing out while the service answers wins", async () => {
		const { state, cookie } = await press();
		const finishing = back(state, cookie);
		await signIns.signOut(server);
		expect(await finishing).toEqual({ to: FAILED });
		expect((await kept())?.signIn).toBeNull();
	});
});

describe("why it didn't work is on the row", () => {
	const failsAtStart = async () => {
		const { to } = await open(start());
		return [to, (await kept())?.problem];
	};
	it.each([
		["no PKCE", { code_challenge_methods_supported: ["plain"] }, "unsafe-sign-in"],
		["no way to register", { registration_endpoint: undefined }, "no-self-registration"],
	])("%s", async (_what, change, problem) => {
		says = change;
		expect(await failsAtStart()).toEqual([FAILED, problem]);
	});
	it.each([
		["/register", 403, { error: "access_denied" }, "no-self-registration"],
		["/register", 503, {}, "service-error"],
		["/.well-known/oauth-authorization-server", 500, {}, "service-error"],
	])("%s answers %i", async (path, status, body, problem) => {
		answers = { [path]: { status, body } };
		expect(await failsAtStart()).toEqual([FAILED, problem]);
	});
	it("the server isn't there", async () => {
		server = { ...server, url: "http://127.0.0.1:2/mcp" };
		expect(await failsAtStart()).toEqual([FAILED, "no-answer"]);
	});
	it("sends nothing to an inside address a public server names, asks the person, and goes on once allowed", async () => {
		const was = base;
		base = "https://tools.example";
		names = { "tools.example": ["93.184.216.34"], "auth.internal": ["10.0.0.9"] };
		says = { token_endpoint: "https://auth.internal/token" };
		server = { ...server, url: "https://tools.example/mcp" };
		// Every connection lands on this test's service, without the certificate a real one has.
		outbound = new Outbound({
			own: () => ({ ports: [], names: [] }),
			network: () => ({}),
			lookup: async (h) => names[h] ?? [],
			dial: () => (_o, cb) => {
				const socket = connect(port, "127.0.0.1", () => cb(null, socket));
			},
		});
		flow = new SignInFlow({ signIns, outbound });
		try {
			expect(await failsAtStart()).toEqual([FAILED, null]);
			expect((await kept())?.asks).toEqual([{ id: expect.stringMatching(/^[\w-]{22}$/), host: "auth.internal", port: 443, address: "10.0.0.9", what: "sign-in" }]);
			expect(posts.map((p) => p.path)).toEqual(["/mcp"]);
			await signIns.change(server, (k) => ({ ...k, allowed: ["auth.internal:443 10.0.0.9"], asks: [] }));
			const { state, cookie } = await press();
			expect(await back(state, cookie)).toEqual({ to: DONE });
		} finally {
			base = was;
		}
	});
	it.each([
		[{ error: "access_denied" }, "refused-by-person"],
		[{ error: "server_error" }, "refused-by-service"],
		[{}, "refused-by-service"],
	])("the service sends the person back with %o", async (more, problem) => {
		const { state, cookie } = await press();
		expect(await back(state, cookie, more as Record<string, string>)).toEqual({ to: FAILED });
		expect((await kept())?.problem).toBe(problem);
	});
	it.each([
		["invalid_client", "client-refused"],
		["invalid_grant", "refused-by-service"],
	])("the exchange answers %s", async (error, problem) => {
		const { state, cookie } = await press();
		answers = { "/token": { status: 400, body: { error } } };
		expect(await back(state, cookie)).toEqual({ to: FAILED });
		expect((await kept())?.problem).toBe(problem);
	});
	it("keeps the sign-in that works when a new one fails", async () => {
		const one = await press();
		await back(one.state, one.cookie);
		const two = await press();
		await back(two.state, two.cookie, { error: "access_denied" });
		expect((await kept())?.signIn?.tokens.access_token).toBe("access-1");
	});
});

describe("signing out at the service", () => {
	it.each([
		["client_secret_post", "token=refresh-1&token_type_hint=refresh_token&client_id=mine&client_secret=s+h", undefined],
		["client_secret_basic", "token=refresh-1&token_type_hint=refresh_token", `Basic ${Buffer.from("mine:s%20h").toString("base64")}`],
	])("by %s", async (method, body, authorization) => {
		says = { token_endpoint_auth_methods_supported: [method] };
		await signIns.change(server, (k) => ({ ...k, client: { id: "mine", secret: "s h" } }));
		const { state, cookie } = await press();
		await back(state, cookie);
		const was = await signIns.signOut(server);
		expect(was && (await flow.revoke(server, was))).toBe(true);
		expect(posts.at(-1)).toEqual({ path: "/revoke", body, authorization });
	});
	it.each([
		["signed out", () => signIns.signOut(server)],
		["pressed Sign in again", async () => void start()],
	])("asks it to forget tokens that came after the person %s", async (_how, act) => {
		const { state, cookie } = await press();
		during = act;
		expect(await back(state, cookie)).toEqual({ to: FAILED });
		await vi.waitFor(() => expect(posts.filter((p) => p.path === "/revoke")).toEqual([{ path: "/revoke", body: "token=refresh-1&token_type_hint=refresh_token&client_id=made-here", authorization: undefined }]));
		expect((await kept())?.signIn).toBeNull();
	});
	it("asks it to forget tokens that couldn't be saved", async () => {
		const { state, cookie } = await press();
		vi.spyOn(signIns, "save").mockRejectedValue(new Error("the disk is full"));
		expect(await back(state, cookie)).toEqual({ to: FAILED });
		await vi.waitFor(() => expect(posts.at(-1)?.path).toBe("/revoke"));
	});
	it("says when the service didn't confirm it", async () => {
		const { state, cookie } = await press();
		await back(state, cookie);
		answers = { "/revoke": { status: 503, body: {} } };
		const was = await signIns.signOut(server);
		expect(was && (await flow.revoke(server, was))).toBe(false);
	});
});
