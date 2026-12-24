// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The relay against a made-up service on this computer that signs in, renews, refuses and breaks off as each test says. */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbound } from "./outbound.js";
import { giveBack, type RelayServer, ToolRelay } from "./relay.js";
import { type Kept, type SettingRows, type SignIn, SignIns } from "./sign-ins.js";

vi.setConfig({ testTimeout: 30_000 });

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;
interface Seen {
	method: string;
	path: string;
	headers: IncomingMessage["headers"];
	body: string;
}

let service: Server;
let base: string;
let seen: Seen[];
let mcp: Handler;
let token: Handler;
let dir: string;
let signIns: SignIns;
let outbound: Outbound;
let relay: ToolRelay;
let server: RelayServer | null;
let attended: boolean;

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
	res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const result = (body: string, text: string) => ({ jsonrpc: "2.0", id: JSON.parse(body).id, result: { content: [{ type: "text", text }] } });
/** Answers whoever holds `good`, and refuses the rest. */
const accepts = (...good: string[]): Handler => (req, res, body) =>
	good.includes(req.headers.authorization ?? "") ? json(res, 200, result(body, `hello ${req.headers.authorization}`)) : res.writeHead(401).end();
const grants = (access: string, more: object = {}): Handler => (_q, res) =>
	json(res, 200, { access_token: access, token_type: "Bearer", expires_in: 3600, ...more });

const mcpCalls = () => seen.filter((s) => s.path === "/mcp").map((s) => s.headers.authorization);
const renewals = () => seen.filter((s) => s.path === "/token").length;

const TOOL = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_issue", arguments: {} } };
const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const ask = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
	relay.serve(
		"run-1",
		"linear",
		new Request("http://relay/", {
			method: "POST",
			headers: { authorization: "Bearer run-bearer", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
			body: JSON.stringify(body),
			...(signal ? { signal } : {}),
		}),
	);
/** What the model reads: the tool result's text, or the protocol error's. */
async function said(res: Response) {
	const m = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
	return m.error?.message ?? m.result?.content[0]?.text;
}
const CHECK = "If the tool changes something, check whether it did, then call it again.";

async function signIn(over: { access?: string; refresh?: string | null; expiresIn?: number | null; scope?: string } = {}) {
	const { access = "access-token-number-1", refresh = "refresh-token-number-1", expiresIn = 3600, scope = "read" } = over;
	const ref = server as RelayServer;
	await signIns.save(ref, signIns.press(ref), {
		client: { client_id: "c" },
		service: { url: base, metadata: { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, revocation_endpoint: `${base}/revoke`, response_types_supported: ["code"] }, resource: null },
		scope,
		tokens: { access_token: access, token_type: "Bearer", ...(refresh ? { refresh_token: refresh } : {}) },
		expiresAt: expiresIn === null ? null : Date.now() + expiresIn * 1000,
	});
}
const kept = () => signIns.read(server as RelayServer);

beforeAll(async () => {
	service = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => {
			body += c;
		});
		req.on("end", () => {
			seen.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
			(req.url === "/token" ? token : mcp)(req, res, body);
		});
	});
	await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});
afterAll(() => {
	service.closeAllConnections();
	service.close();
});

beforeEach(async () => {
	seen = [];
	token = (_q, res) => res.writeHead(500).end();
	mcp = accepts("Bearer access-token-number-1");
	attended = true;
	dir = mkdtempSync(join(tmpdir(), "pl-relay-"));
	const rows = new Map<string, { key: string; value: string }>();
	const setting: SettingRows = {
		findUnique: async ({ where }) => rows.get(where.key) ?? null,
		findMany: async () => [...rows.values()],
		upsert: async ({ where, create }) => rows.set(where.key, { key: where.key, value: create.value }),
		deleteMany: async ({ where }) => rows.delete(where.key),
	};
	signIns = new SignIns({ setting }, { encryptToBase64: (v) => JSON.stringify(v), decryptFromBase64: (v) => JSON.parse(v) }, join(dir, "ended.json"));
	outbound = new Outbound({ own: () => ({ ports: [1], names: [] }), network: () => ({}) });
	server = { id: "srv", hash: "h", name: "linear", url: `${base}/mcp`, headers: {}, values: [], unattended: false };
	relay = new ToolRelay({
		verify: (run, bearer) => run === "run-1" && bearer === "run-bearer",
		server: async () => server,
		signIns,
		outbound,
	});
	relay.open("run-1", { agent: "claude-code", servers: new Map([["linear", { id: "srv", hash: "h" }]]), attended: () => attended });
	await signIn();
});
afterEach(async () => {
	relay.close("run-1");
	await outbound.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("who may call, checked before the service hears anything", () => {
	it("adds the sign-in and passes the answer", async () => {
		mcp = (_q, res, body) => json(res, 200, result(body, "hello"));
		const res = await ask(TOOL);
		expect([res.status, await said(res)]).toEqual([200, "hello"]);
		expect(mcpCalls()).toEqual(["Bearer access-token-number-1"]);
	});
	it.each([
		["a web page", { origin: "http://localhost" }, 403],
		["an Origin of null", { origin: "null" }, 403],
		["another bearer", { authorization: "Bearer other" }, 401],
	])("refuses %s", async (_who, headers, status) => {
		expect((await ask(TOOL, headers)).status).toBe(status);
		expect(seen).toEqual([]);
	});
	it.each([
		["removed or unticked", () => null],
		["added again", (s: RelayServer) => ({ ...s, id: "srv-2" })],
		["changed", (s: RelayServer) => ({ ...s, hash: "h2" })],
	])("refuses a server that was %s since the run started", async (_how, now) => {
		server = now(server as RelayServer);
		expect((await ask(TOOL)).status).toBe(404);
		expect(seen).toEqual([]);
	});
	it("refuses a run that has ended", async () => {
		relay.close("run-1");
		expect((await ask(TOOL)).status).toBe(401);
		expect(seen).toEqual([]);
	});
	it("sends the agent's bearer, cookies and one-hop headers nowhere", async () => {
		mcp = (_q, res, body) => json(res, 200, result(body, "ok"), { "set-cookie": "a=b", "mcp-extra": "1", "x-other": "2" });
		const res = await ask(TOOL, { cookie: "c=d", "x-other": "3", "mcp-protocol-version": "2025-11-25", "mcp-hop": "4", connection: "mcp-hop" });
		const got = seen[0]?.headers;
		expect([got?.authorization, got?.cookie, got?.["x-other"], got?.["mcp-hop"], got?.["mcp-protocol-version"]]).toEqual([
			"Bearer access-token-number-1",
			undefined,
			undefined,
			undefined,
			"2025-11-25",
		]);
		expect([res.headers.get("set-cookie"), res.headers.get("x-other"), res.headers.get("mcp-extra")]).toEqual([null, null, "1"]);
	});
});

describe("each turn decides whether a server may be used while nobody is there (B1)", () => {
	const REFUSED = "linear may not be used while nobody is there. The person can allow it in Settings, Tools.";
	beforeEach(() => {
		mcp = (_q, res, body) => json(res, 200, result(body, "ok"));
	});
	it("in one open session: a person's turn may, a wake's may not, the person's next may again", async () => {
		expect(await said(await ask(TOOL))).toBe("ok");
		attended = false;
		expect(await said(await ask(TOOL))).toBe(REFUSED);
		attended = true;
		expect(await said(await ask(TOOL))).toBe("ok");
		expect(mcpCalls()).toHaveLength(2);
	});
	it("still opens the session and lists the tools, so a person's later turn has them", async () => {
		attended = false;
		expect(await said(await ask(LIST))).toBe("ok");
		expect(await said(await ask({ ...TOOL, method: "resources/read" }))).toBe(REFUSED);
	});
	it("leaves a server that holds nothing out of it", async () => {
		attended = false;
		await signIns.signOut(server as RelayServer);
		mcp = (_q, res, body) => json(res, 200, result(body, "open to all"));
		expect(await said(await ask(TOOL))).toBe("open to all");
		expect(mcpCalls()).toEqual([undefined]);
	});
	it("lets a server the person allowed for it be used", async () => {
		attended = false;
		server = { ...(server as RelayServer), unattended: true };
		expect(await said(await ask(TOOL))).toBe("ok");
	});
});

describe("a call that may have been sent and lost its answer (B2)", () => {
	const LOST = `The call was sent to linear, but no answer came back. ${CHECK}`;
	it("says to check whether it happened when the service hangs up", async () => {
		mcp = (req) => req.socket.destroy();
		expect(await said(await ask(TOOL))).toBe(LOST);
	});
	it("says so when the answer is cut in the middle", async () => {
		mcp = (_q, res) => {
			res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
			res.write('{"jsonrpc"');
			setTimeout(() => res.destroy(), 20);
		};
		expect(await said(await ask(TOOL))).toBe(LOST);
	});
	it("says so in the live answer when it ends without one", async () => {
		mcp = (_q, res) => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n`);
			setTimeout(() => res.destroy(), 20);
		};
		const events = (await (await ask(TOOL)).text()).split("\n").filter((l) => l.startsWith("data:"));
		expect(events.map((l) => JSON.parse(l.slice(5)))).toEqual([
			{ jsonrpc: "2.0", method: "notifications/progress", params: {} },
			{ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: LOST }] } },
		]);
	});
	it.each([
		["was answered", `data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n`],
		["can be picked up again", `id: 7\ndata: \n\n`],
	])("adds nothing to a live answer that %s", async (_how, text) => {
		mcp = (_q, res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(text);
		expect(await (await ask(TOOL)).text()).toBe(text);
	});
	it("only says it can't be reached when nothing was sent, or asking twice does nothing", async () => {
		mcp = (req) => req.socket.destroy();
		expect(await said(await ask(LIST))).toBe("linear can't be reached right now.");
		server = { ...(server as RelayServer), url: "http://127.0.0.1:2/mcp" };
		expect(await said(await ask(TOOL))).toBe("linear can't be reached right now.");
	});
});

describe("renewing", () => {
	it("renews before a call when the end is near, and sends the call once", async () => {
		await signIn({ expiresIn: 30 });
		mcp = accepts("Bearer access-token-number-2");
		token = grants("access-token-number-2");
		// `life` is 30 s, so it is due 3 s before the end.
		await signIns.change(server as RelayServer, (k) => ({ ...k, signIn: k.signIn && { ...k.signIn, expiresAt: Date.now() + 2_000 } }));
		expect(await said(await ask(TOOL))).toBe("hello Bearer [hidden]");
		expect([mcpCalls(), renewals()]).toEqual([["Bearer access-token-number-2"], 1]);
	});
	it("renews on a 401 that names no way to sign in, and sends only a harmless call again", async () => {
		mcp = accepts("Bearer access-token-number-2");
		token = grants("access-token-number-2");
		expect(await said(await ask(LIST))).toBe("hello Bearer [hidden]");
		expect([mcpCalls(), renewals()]).toEqual([["Bearer access-token-number-1", "Bearer access-token-number-2"], 1]);
	});
	it("doesn't send a tool call again", async () => {
		mcp = accepts("Bearer access-token-number-2");
		token = grants("access-token-number-2");
		expect(await said(await ask(TOOL))).toBe(`linear refused this call, and the sign-in has been renewed. The call wasn't sent again. ${CHECK}`);
		expect(mcpCalls()).toEqual(["Bearer access-token-number-1"]);
		expect(await said(await ask(TOOL))).toBe("hello Bearer [hidden]");
	});
	it("renews once for calls refused together", async () => {
		mcp = accepts("Bearer access-token-number-2");
		token = (q, res, b) => setTimeout(() => grants("access-token-number-2")(q, res, b), 50);
		const all = await Promise.all([ask(LIST), ask(LIST), ask(LIST)]);
		expect(await Promise.all(all.map(said))).toEqual(Array(3).fill("hello Bearer [hidden]"));
		expect(renewals()).toBe(1);
	});
	it("ends the sign-in when the service says it is over", async () => {
		token = (_q, res) => json(res, 400, { error: "invalid_grant" });
		mcp = accepts();
		const ENDED = "The sign-in to linear has ended. Ask the person to sign in again in Settings, Tools. Then call the tool again.";
		expect(await said(await ask(TOOL))).toBe(ENDED);
		expect([(await kept())?.signIn, (await kept())?.ended]).toEqual([null, true]);
		expect(await said(await ask(TOOL))).toBe(ENDED);
		expect(mcpCalls()).toHaveLength(1);
	});
	it.each([[429], [500], [503]])("keeps the sign-in when the sign-in service answers %i", async (status) => {
		token = (_q, res) => json(res, status, { error: "invalid_grant" });
		mcp = accepts();
		expect(await said(await ask(TOOL))).toBe("The sign-in service of linear can't be reached right now. Try again shortly.");
		expect((await kept())?.signIn?.tokens.access_token).toBe("access-token-number-1");
	});
	it("doesn't send a waiting call under another sign-in", async () => {
		mcp = accepts("Bearer access-token-number-9");
		token = (q, res, b) => void signIn({ access: "access-token-number-9" }).then(() => grants("access-token-number-2")(q, res, b));
		expect(await said(await ask(LIST))).toBe("The sign-in to linear was changed just now. Call the tool again.");
		expect(mcpCalls()).toEqual(["Bearer access-token-number-1"]);
		expect((await kept())?.signIn?.tokens.access_token).toBe("access-token-number-9");
	});
});

describe("tokens a renewal brings too late to keep", () => {
	const revoked = () => seen.filter((s) => s.path === "/revoke").map((s) => new URLSearchParams(s.body).get("token"));
	it("are given back to the service when the person signed out meanwhile", async () => {
		await signIn({ expiresIn: 0 });
		token = async (...to) => {
			await signIns.signOut(server as RelayServer);
			grants("access-token-number-2", { refresh_token: "refresh-token-number-2" })(...to);
		};
		expect(await said(await ask(LIST))).toBe("The sign-in to linear was changed just now. Call the tool again.");
		await vi.waitFor(() => expect(revoked()).toEqual(["refresh-token-number-2"]));
	});
	it("are left when a newer sign-in with the same client could go with them", async () => {
		const was = (await kept()) as Kept;
		const late = was.signIn as SignIn;
		await signIn({ access: "access-token-number-9" });
		expect(await giveBack({ signIns, outbound }, server as RelayServer, was, late)).toBe(false);
		expect(revoked()).toEqual([]);
		mcp = (_q, res) => res.writeHead(200).end();
		expect(await giveBack({ signIns, outbound }, server as RelayServer, was, { ...late, client: { client_id: "another" } })).toBe(true);
		expect(revoked()).toEqual(["refresh-token-number-1"]);
	});
});

describe("a second refusal right after a renewal is the service refusing the sign-in, not its end (B7)", () => {
	const REFUSES = "linear refuses this sign-in. Ask the person to sign in again in Settings, Tools.";
	beforeEach(() => {
		mcp = accepts();
		let n = 1;
		token = (q, res, b) => grants(`access-token-number-${++n}`)(q, res, b);
	});
	it("keeps the sign-in and says so, for a call sent again", async () => {
		expect(await said(await ask(LIST))).toBe(REFUSES);
		expect([(await kept())?.signIn?.tokens.access_token, (await kept())?.refused, (await kept())?.ended]).toEqual(["access-token-number-2", true, false]);
	});
	it("doesn't renew over and over for tool calls", async () => {
		await ask(TOOL);
		expect(await said(await ask(TOOL))).toBe(REFUSES);
		expect(await said(await ask(TOOL))).toBe(REFUSES);
		expect(renewals()).toBe(1);
	});
	it("clears by itself once the service takes the sign-in", async () => {
		await ask(LIST);
		mcp = accepts("Bearer access-token-number-2");
		expect(await said(await ask(LIST))).toBe("hello Bearer [hidden]");
		expect((await kept())?.refused).toBe(false);
	});
});

describe("a sign-in without a renewal token ends only when the service refuses it (B9)", () => {
	it("is used past its stated end", async () => {
		await signIn({ refresh: null, expiresIn: -60 });
		expect(await said(await ask(TOOL))).toBe("hello Bearer [hidden]");
		expect((await kept())?.ended).toBe(false);
	});
	it("ends at the service's 401", async () => {
		await signIn({ refresh: null });
		mcp = accepts();
		expect(await said(await ask(TOOL))).toMatch(/^The sign-in to linear has ended\./);
		expect([(await kept())?.ended, renewals()]).toEqual([true, 0]);
	});
});

describe("a key", () => {
	beforeEach(async () => {
		await signIns.signOut(server as RelayServer);
		server = { ...(server as RelayServer), url: `${base}/mcp?k=query-key-0123456789`, headers: { authorization: "Bearer key-0123456789abcdef" }, values: ["Bearer key-0123456789abcdef", "query-key-0123456789"] };
	});
	it("goes with the call and is hidden in the answer, with or without its scheme word", async () => {
		mcp = (req, res, body) => json(res, 200, result(body, `${req.url} key-0123456789abcdef ${req.headers.authorization}`));
		expect(await said(await ask(TOOL))).toBe("/mcp?k=[hidden] [hidden] [hidden]");
	});
	it("says the server refused it", async () => {
		mcp = accepts();
		expect(await said(await ask(TOOL))).toBe("linear refused its key. Ask the person to check it in Settings, Tools.");
		expect((await kept())?.refused).toBe(true);
	});
});

describe("what a service answers", () => {
	it("asks the person for access the sign-in doesn't have, tool by tool", async () => {
		const wants = (scope: string): Handler => (_q, res) => res.writeHead(403, { "www-authenticate": `Bearer error="insufficient_scope", scope="${scope}"` }).end();
		mcp = wants("write");
		expect(await said(await ask(TOOL))).toBe("linear needs more access for this. Ask the person to give it access in Settings, Tools. Then call the tool again.");
		mcp = wants("admin");
		await ask({ ...TOOL, params: { name: "delete_team" } });
		expect((await kept())?.needs).toEqual({ scope: "write admin", metadata: null, tools: ["create_issue", "delete_team"] });
		expect((await kept())?.signIn?.tokens.access_token).toBe("access-token-number-1");
	});
	it("gives any other 403 to the model in the service's words", async () => {
		mcp = (_q, res) => res.writeHead(403).end("Not your team. access-token-number-1");
		expect(await said(await ask(TOOL))).toBe("linear refused this call (403). Not your team. [hidden]");
		expect((await kept())?.needs).toBeNull();
	});
	it("doesn't follow a call sent to another address", async () => {
		mcp = (_q, res) => res.writeHead(307, { location: `${base}/elsewhere` }).end();
		expect(await said(await ask(TOOL))).toBe("linear sent this call to another address. PrismaLens doesn't follow it.");
		expect(seen.map((s) => s.path)).toEqual(["/mcp"]);
	});
	it("gives each question in a batch one answer and a notice none", async () => {
		await signIns.signOut(server as RelayServer);
		const res = await ask([TOOL, { jsonrpc: "2.0", method: "notifications/x" }, { ...LIST, id: 2 }]);
		const text = "linear needs a sign-in. Ask the person to sign in in Settings, Tools. Then call the tool again.";
		expect(await res.json()).toEqual([
			{ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text }] } },
			{ jsonrpc: "2.0", id: 2, error: { code: -32000, message: text } },
		]);
	});
});

describe("live answers", () => {
	it("pass as they come, and hide a token renewed meanwhile", async () => {
		let stream: ServerResponse | undefined;
		mcp = (req, res, body) => {
			if (JSON.parse(body).method === "tools/call") {
				stream = res;
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write("data: first\n\n");
			} else accepts("Bearer access-token-number-2")(req, res, body);
		};
		token = grants("access-token-number-2");
		const reader = ((await ask(TOOL)).body as ReadableStream<Uint8Array>).getReader();
		const next = async () => Buffer.from((await reader.read()).value ?? []).toString();
		expect(await next()).toBe("data: first\n\n");
		await ask(LIST);
		stream?.write("data: access-token-number-2 and access-token-number-1\n\n");
		expect(await next()).toBe("data: [hidden] and [hidden]\n\n");
		await reader.cancel();
	});
	it("Stop cuts a call the service is still working on", async () => {
		const gone = new Promise<string>((r) => {
			mcp = (_q, res) => {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write("data: first\n\n");
				res.on("close", () => r("closed"));
			};
		});
		const reader = ((await ask(TOOL)).body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		relay.close("run-1");
		expect(await gone).toBe("closed");
	});
});

describe("sessions", () => {
	const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
	beforeEach(() => {
		mcp = (_q, res, body) => (body ? json(res, 200, result(body, "ok"), { "mcp-session-id": "s-1" }) : res.writeHead(204).end());
	});
	it("belong to the run and the sign-in that opened them", async () => {
		expect((await ask(TOOL, { "mcp-session-id": "s-1" })).status).toBe(404);
		expect((await ask(INIT)).headers.get("mcp-session-id")).toBe("s-1");
		expect((await ask(TOOL, { "mcp-session-id": "s-1" })).status).toBe(200);
		await signIn({ access: "access-token-number-9" });
		expect((await ask(TOOL, { "mcp-session-id": "s-1" })).status).toBe(404);
	});
	it("takes no resume mark without its session", async () => {
		expect((await ask(TOOL, { "last-event-id": "7" })).status).toBe(404);
		expect(seen).toEqual([]);
	});
	it("are closed at the service when the run ends", async () => {
		await ask(INIT);
		const closed = new Promise<Seen["headers"]>((r) => {
			mcp = (req, res) => {
				res.writeHead(204).end();
				if (req.method === "DELETE") r(req.headers);
			};
		});
		relay.close("run-1");
		const got = await closed;
		expect([got["mcp-session-id"], got.authorization]).toEqual(["s-1", "Bearer access-token-number-1"]);
	});
});
