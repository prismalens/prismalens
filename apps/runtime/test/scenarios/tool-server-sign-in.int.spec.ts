// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A person signs in to a tool server and their agents use it, through the running app: its routes,
 * its database and a run of the fake agent. The server and its sign-in service are made up, here.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createPairingLink, DEVICE_SCOPES, prismaPairingStore } from "../../src/host/auth/index.js";
import { HARNESS_IDS } from "@prismalens/wire/config/harness";
import { threadPath } from "@prismalens/wire/thread-paths";
import type { SharedMcpServerView, SharedSet } from "@prismalens/wire/schemas";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { liveChanges } from "../../src/transport/live/live-changes.js";
import type { ServerRef, SignIns } from "../../src/transport/tool-servers/sign-ins.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // each run starts an agent process; 3x the slowest

const app = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/transport/tool-servers/switch.js", () => ({
	get TOOL_SIGN_IN() {
		return app.on;
	},
}));

const pl = new ScenarioApp({ mcp: true });
let service: Server;
let base: string;
let heard: { path: string; method: string; body: string; authorization: string | undefined }[] = [];
/** The tokens the service takes now. */
let good: Set<string>;
let issued = 0;
let registers = true;
/** Answers a tool call; the default says ok. */
let tool: (req: IncomingMessage, res: ServerResponse, id: unknown) => void;

const json = (res: ServerResponse, status: number, value: unknown, headers = {}) =>
	void res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
const okTool = (_req: IncomingMessage, res: ServerResponse, id: unknown) =>
	json(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "made it" }] } });

beforeAll(async () => {
	service = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => {
			body += c;
		});
		req.on("end", () => {
			const path = req.url ?? "";
			const { authorization } = req.headers;
			heard.push({ path, method: req.method ?? "", body, authorization });
			if (path === "/.well-known/oauth-protected-resource") return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
			if (path === "/.well-known/oauth-authorization-server")
				return json(res, 200, {
					issuer: base,
					authorization_endpoint: `${base}/authorize`,
					token_endpoint: `${base}/token`,
					...(registers ? { registration_endpoint: `${base}/register` } : {}),
					revocation_endpoint: `${base}/revoke`,
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
				});
			if (path === "/register") return json(res, 201, { ...JSON.parse(body), client_id: "made-here" });
			if (path === "/token") {
				const access_token = `service-access-token-${++issued}`;
				good.add(`Bearer ${access_token}`);
				return json(res, 200, { access_token, refresh_token: `service-refresh-token-${issued}`, token_type: "Bearer", expires_in: 3600 });
			}
			if (path === "/revoke") return res.writeHead(200).end();
			if (!path.startsWith("/mcp")) return res.writeHead(404).end();
			if (!good.has(authorization ?? "")) return res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end();
			const { id = null, method } = body ? JSON.parse(body) : {};
			if (method === "tools/call") return tool(req, res, id);
			return json(res, 200, { jsonrpc: "2.0", id, result: { tools: [] } });
		});
	});
	await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
	await pl.boot();
	const { AgentSetupService } = await import("../../src/agents/harness/agent-setup.service.js");
	forRun = vi.spyOn(AgentSetupService.prototype, "forRun");
}, 120_000);
afterAll(async () => {
	await pl.dispose();
	service.closeAllConnections();
	service.close();
}, 120_000);
beforeEach(() => {
	heard = [];
	good = new Set(["Bearer typed-key-value-1234"]);
	tool = okTool;
	registers = true;
	app.on = true;
});
afterEach(() => forRun.mockClear());

let forRun: ReturnType<typeof vi.spyOn>;

const list = () => pl.api<SharedSet>("/settings/agents/shared-set");
const row = async (name: string) => (await list()).servers.find((s) => s.name === name) as SharedMcpServerView;
async function add(name: string, over: { query?: string[]; headers?: string[]; values?: Record<string, string> } = {}) {
	const { query = [], headers = [], values = {} } = over;
	await pl.api("/settings/agents/shared-set/servers", {
		method: "PUT",
		body: { name, def: { type: "http", url: `${base}/mcp`, query, headers }, values, recipients: [...HARNESS_IDS], from: null },
	});
	return row(name);
}
const call = <T>(path: string, body: object, method = "POST") => pl.api<T>(`/settings/tool-servers${path}`, { method, body });
const revision = (r: SharedMcpServerView) => r.live?.revision ?? "";

/** Presses Sign in and plays the browser, which holds no session with PrismaLens; the answer is its way back. */
async function begin(name: string) {
	const { url } = await call<{ url: string }>("/sign-in", { name, revision: revision(await row(name)) });
	const went = await fetch(url, { redirect: "manual" });
	const to = new URL(went.headers.get("location") ?? "");
	const cookie = went.headers.getSetCookie()[0]?.split(";")[0] ?? "";
	const back = new URL(to.searchParams.get("redirect_uri") ?? "");
	back.search = new URLSearchParams({ code: "c", state: to.searchParams.get("state") ?? "" }).toString();
	return () => fetch(back, { redirect: "manual", headers: { cookie } });
}
const signIn = async (name: string) => (await begin(name))();

async function tools() {
	const { ToolServersService } = await import("../../src/transport/tool-servers/tool-servers.service.js");
	const found = pl.resolve<{ signIns: SignIns; server(name: string): Promise<ServerRef> }>(ToolServersService);
	if (!found) throw new Error("no tool servers");
	return found;
}

/** What one run's agent was given for `name`, and a call as that agent makes it. */
async function given(name: string) {
	const { value } = forRun.mock.results.at(-1) as { value: Promise<{ servers: { name: string; url?: string; headers?: { name: string; value: string }[] }[]; hidden: string[] }> };
	const { servers } = await value;
	return servers.find((x) => x.name === `pl-${name}`);
}
const TOOL = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create", arguments: {} } };
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list" };
async function asAgent(s: Awaited<ReturnType<typeof given>>, body: object, more: Record<string, string> = {}, signal?: AbortSignal) {
	return fetch(s?.url ?? "", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries((s?.headers ?? []).map((h) => [h.name, h.value])), ...more },
		body: JSON.stringify(body),
		...(signal ? { signal } : {}),
	});
}
const said = async (res: Response) => ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]?.text;

let holds = 0;
/** A run that has its servers and stays live until `end`. */
async function run(start: (text: string) => Promise<string>, session = "live") {
	// Ends in a dash: a release frees every prompt that contains it, and 10 contains 1.
	const hold = `hold-tools-${++holds}-`;
	const id = await start(`Look fake-session:${session} ${hold}`);
	await eventually(async () => forRun.mock.results.length, (n) => n > 0, "the run to read its servers", 40_000);
	await forRun.mock.results.at(-1)?.value;
	return {
		id,
		end: async () => {
			releaseRun(hold, pl.fakeState);
			await eventually(async () => (await pl.thread(id)).status, (s) => !["pending", "queued", "running"].includes(s), "the run to end", 40_000);
		},
	};
}
const chat = () => run((text) => pl.startChat(text, "auto"));

describe("a person signs in to a tool server", () => {
	it("and the row, the stored list and each answer say so without a token", async () => {
		const before = await add("tracker");
		expect([before.live?.state, before.live?.ways]).toEqual(["not-checked", ["sign-in", "client-id", "key"]]);
		const came = await signIn("tracker");
		expect([came.status, came.headers.get("location"), came.headers.get("referrer-policy")]).toEqual([303, "/settings?tab=tools&server=tracker&signIn=done", "no-referrer"]);
		const set = await list();
		const after = set.servers.find((s) => s.name === "tracker");
		expect(after?.live).toMatchObject({ state: "signed-in", problem: null, unattended: false, client: null, revision: revision(before) });
		expect([set.signIn, set.can]).toMatchObject([true, { addAddress: true, enterKey: true, signIn: true, because: null }]);
		expect(JSON.stringify(set)).not.toContain("service-");
		const rows = await (await pl.prisma()).setting.findMany({ where: { key: { startsWith: "TOOL_SERVER_SIGN_IN:" } } });
		expect(rows.map((r) => [r.key, r.type, r.value.includes("service-")])).toEqual([[`TOOL_SERVER_SIGN_IN:${revision(before)}`, "encrypted", false]]);
	});

	it("and their thread's agent uses it with its run's bearer only, until the run ends", async () => {
		await add("notes");
		await signIn("notes");
		const live = await chat();
		const s = await given("notes");
		expect(s?.url).toBe(`${pl.url}/api/mcp/runs/${live.id}/servers/notes`);
		expect(JSON.stringify(s)).not.toContain("service-");
		expect(await said(await asAgent(s, TOOL))).toBe("made it");
		expect(heard.findLast((h) => h.body.includes("tools/call"))?.authorization).toBe(`Bearer service-access-token-${issued}`);
		expect((await asAgent(s, TOOL, { origin: "http://localhost:5173" })).status).toBe(403);
		expect((await asAgent(s, TOOL, { authorization: "Bearer other" })).status).toBe(401);
		await live.end();
		expect((await asAgent(s, TOOL)).status).toBe(401);
	});

	it("and a scheduled run may list its tools but not call one, until the person writes in its thread", async () => {
		await add("planner");
		await signIn("planner");
		const live = await run((text) => pl.scheduledRun("nightly", text), "live-stuck");
		const s = await given("planner");
		expect((await asAgent(s, LIST)).status).toBe(200);
		expect(await said(await asAgent(s, TOOL))).toBe("planner may not be used while nobody is there. The person can allow it in Settings, Tools.");
		expect(heard.filter((h) => h.body.includes("tools/call"))).toEqual([]);
		await live.end();
		forRun.mockClear();
		const later = await run(async (text) => {
			await pl.api(`${threadPath(live.id)}/messages`, { method: "POST", body: { text } });
			return live.id;
		}, "live-stuck");
		expect(await said(await asAgent(await given("planner"), TOOL))).toBe("made it");
		await later.end();
	});

	it("and it lasts through a restart, but not through Remove, which tells the service", async () => {
		const { live } = await add("wiki");
		await signIn("wiki");
		await pl.stop();
		await pl.boot();
		expect((await row("wiki")).live?.state).toBe("signed-in");
		await pl.api("/settings/agents/shared-set/servers/remove", { method: "POST", body: { name: "wiki" } });
		const key = `TOOL_SERVER_SIGN_IN:${live?.revision}`;
		expect(await (await pl.prisma()).setting.findUnique({ where: { key } })).toBeNull();
		await eventually(async () => heard.find((h) => h.path === "/revoke")?.body, (b) => !!b?.startsWith(`token=service-refresh-token-${issued}`), "the service to be told", 5_000);
		expect((await add("wiki")).live?.state).toBe("not-checked");
	});

	it("and Sign out ends it here and at the service, and keeps asking for a sign-in", async () => {
		await add("desk");
		await signIn("desk");
		const out = await call<{ server: SharedMcpServerView; confirmed: boolean }>("/sign-out", { name: "desk" });
		expect([out.confirmed, out.server.live?.state]).toEqual([true, "needs-sign-in"]);
		expect(heard.filter((h) => h.path === "/revoke")).toHaveLength(1);
	});

	it("but not at a service that registers no apps: then it needs a key, or the person's own client", async () => {
		registers = false;
		const press = async () => fetch((await call<{ url: string }>("/sign-in", { name: "closed", revision: revision(await row("closed")) })).url, { redirect: "manual" });
		const added = await add("closed");
		expect((await press()).headers.get("location")).toBe("/settings?tab=tools&server=closed&signIn=failed");
		expect((await row("closed")).live).toMatchObject({ state: "needs-key", problem: "no-self-registration", ways: ["key", "client-id"] });
		const own = await call<SharedMcpServerView>("/client", { name: "closed", revision: revision(added), client: { id: "mine", secret: "typed-client-secret" } }, "PUT");
		expect(own.live).toMatchObject({ problem: null, client: { id: "mine", hasSecret: true }, ways: ["sign-in", "client-id", "key"] });
		expect(JSON.stringify(own)).not.toContain("typed-client-secret");
		expect(new URL((await press()).headers.get("location") ?? "").searchParams.get("client_id")).toBe("mine");
	});
});

describe("what is held for one server can't be opened", () => {
	it("asks for that sign-in again, and changes nothing for the others", async () => {
		await add("lost");
		await add("fine");
		await signIn("lost");
		await signIn("fine");
		const { setting } = await pl.prisma();
		const where = { key: `TOOL_SERVER_SIGN_IN:${revision(await row("lost"))}` };
		await setting.update({ where, data: { value: "bm90IHNlYWxlZA==" } });
		expect([(await row("lost")).live?.state, (await row("fine")).live?.state]).toEqual(["sign-in-ended", "signed-in"]);
		const live = await chat();
		expect(await said(await asAgent(await given("lost"), TOOL))).toBe("The sign-in to lost has ended. Ask the person to sign in again in Settings, Tools. Then call the tool again.");
		expect(await said(await asAgent(await given("fine"), TOOL))).toBe("made it");
		expect((await setting.findUniqueOrThrow({ where })).value).toBe("bm90IHNlYWxlZA==");
		await signIn("lost");
		expect((await row("lost")).live?.state).toBe("signed-in");
		expect(await said(await asAgent(await given("lost"), TOOL))).toBe("made it");
		await live.end();
	});
	it("nor does a moment when nothing can be read: the run gets its servers, which work after it", async () => {
		await signIn("fine");
		const read = vi.spyOn((await tools()).signIns, "read").mockRejectedValue(new Error("busy"));
		const live = await chat();
		read.mockRestore();
		const s = await given("fine");
		expect(s?.url).toBe(`${pl.url}/api/mcp/runs/${live.id}/servers/fine`);
		expect(await said(await asAgent(s, TOOL))).toBe("made it");
		await live.end();
	});
});

describe("the Tools page is told at once", () => {
	it("of each change, so the tab that pressed Sign in needs no polling", async () => {
		const note = vi.spyOn(liveChanges, "noteTopic");
		/** Whether `act` told the page, which reads the list again on it. */
		const told = async (act: () => Promise<unknown>) => {
			note.mockClear();
			await act();
			return note.mock.calls.some(([topic]) => topic === "tools");
		};
		let back: () => Promise<unknown> = async () => undefined;
		expect(await told(() => add("page"))).toBe(true);
		expect(await told(async () => (back = await begin("page")))).toBe(true);
		expect(await told(() => back())).toBe(true);
		expect((await row("page")).live?.state).toBe("signed-in");
		expect(await told(() => row("page"))).toBe(false);
		expect(await told(() => call("/sign-out", { name: "page" }))).toBe(true);
		await begin("page");
		expect(await told(() => call("/sign-in/cancel", { name: "page" }))).toBe(true);
		note.mockRestore();
	});
});

describe("the answer reaches the agent as the service sends it", () => {
	it("one event at a time, and an agent that leaves ends the service's side", async () => {
		await add("feed");
		await signIn("feed");
		let left: () => void = () => {};
		const gone = new Promise<void>((r) => {
			left = r;
		});
		tool = (_req, res) => {
			res.on("close", left);
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n');
		};
		const live = await chat();
		const agent = new AbortController();
		const res = await asAgent(await given("feed"), TOOL, {}, agent.signal);
		const first = await res.body?.getReader().read();
		expect(Buffer.from(first?.value ?? []).toString()).toContain("notifications/progress");
		agent.abort();
		await gone;
		await live.end();
	});

	it("and it is cut when the run ends, whatever the agent does", async () => {
		await add("stream");
		await signIn("stream");
		let cut = false;
		tool = (_req, res) => {
			res.on("close", () => {
				cut = true;
			});
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(": open\n\n");
		};
		const live = await chat();
		const res = await asAgent(await given("stream"), TOOL);
		expect([res.status, cut]).toEqual([200, false]);
		await live.end();
		await eventually(async () => cut, Boolean, "the service's side to end", 5_000);
	});

	it("and one that leaves before the answer begins ends it too", async () => {
		await add("slow");
		await signIn("slow");
		const live = await chat();
		const s = await given("slow");
		const agent = new AbortController();
		const gone = new Promise<void>((closed) => {
			tool = (_req, res) => {
				res.on("close", closed);
				agent.abort();
			};
		});
		await expect(asAgent(s, TOOL, {}, agent.signal)).rejects.toThrow("aborted");
		await gone;
		await live.end();
	});
});

describe("a key", () => {
	it("typed by the person goes to the service and never to the agent", async () => {
		const added = await add("board");
		const saved = await call<SharedMcpServerView>("/key", { name: "board", revision: revision(added), key: { as: "bearer", value: " Bearer typed-key-value-1234 " } }, "PUT");
		expect([saved.live?.state, saved.live?.unattended, saved.valueNames, saved.missingValues]).toEqual(["key-saved", false, ["Authorization"], []]);
		expect(JSON.stringify(saved)).not.toContain("typed-key-value-1234");
		const live = await chat();
		const s = await given("board");
		expect(JSON.stringify(s)).not.toContain("typed-key-value-1234");
		expect(await said(await asAgent(s, TOOL))).toBe("made it");
		await live.end();
		const forgot = await call<SharedMcpServerView>("/key/forget", { name: "board" });
		expect([forgot.live?.state, forgot.valueNames]).toEqual(["not-checked", []]);
	});

	it("in the address goes to the service and never to the agent", async () => {
		await add("search", { query: ["key"], headers: ["Authorization"], values: { key: "query key", Authorization: "Bearer typed-key-value-1234" } });
		const live = await chat();
		const s = await given("search");
		expect(s?.url).toBe(`${pl.url}/api/mcp/runs/${live.id}/servers/search`);
		expect(await said(await asAgent(s, TOOL))).toBe("made it");
		expect(heard.findLast((h) => h.body.includes("tools/call"))?.path).toBe("/mcp?key=query+key");
		await live.end();
	});

	it.each([
		["too long once it's a header", { as: "bearer", value: "k".repeat(8190) }],
		["with a line break", { as: "bearer", value: "one\ntwo" }],
		["for a value the server doesn't have", { as: "values", values: { other: "x" } }],
		["for a command", { as: "env", name: "TOKEN", value: "x" }],
	])("%s is refused, and the list stays as it was", async (_what, key) => {
		const r = await row("board");
		const res = await pl.fetchAs("PUT", "/settings/tool-servers/key", { name: "board", revision: revision(r), key });
		expect([res.status, ((await res.json()) as { data: unknown }).data]).toEqual([400, { reason: "bad-key" }]);
		expect(await row("board")).toEqual(r);
	});
});

describe("what the service or the network says later", () => {
	const held = async (name: string, over: object) => {
		const its = await tools();
		const at = await its.server(name);
		await its.signIns.change(at, (k) => ({ ...k, ...over }));
		return () => its.signIns.read(at);
	};

	it("shows a refused key, until the person saves one the service takes", async () => {
		const wrong = await add("vault", { headers: ["Authorization"], values: { Authorization: "Bearer wrong-key-value-9999" } });
		const live = await chat();
		const s = await given("vault");
		expect(await said(await asAgent(s, TOOL))).toBe("vault refused its key. Ask the person to check it in Settings, Tools.");
		expect((await row("vault")).live?.state).toBe("key-refused");
		const saved = await call<SharedMcpServerView>("/key", { name: "vault", revision: revision(wrong), key: { as: "values", values: { Authorization: "Bearer typed-key-value-1234" } } }, "PUT");
		expect([saved.live?.state, revision(saved)]).toEqual(["key-saved", revision(wrong)]);
		expect(await said(await asAgent(s, TOOL))).toBe("made it");
		await live.end();
	});

	it("a key saved over a sign-in ends the sign-in, here and at the service", async () => {
		await add("both");
		await signIn("both");
		const saved = await call<SharedMcpServerView>("/key", { name: "both", revision: revision(await row("both")), key: { as: "bearer", value: "typed-key-value-1234" } }, "PUT");
		expect([saved.live?.state, saved.live?.ways]).toEqual(["key-saved", ["key"]]);
		await eventually(async () => heard.filter((h) => h.path === "/revoke").length, (n) => n === 1, "the service to be told", 5_000);
	});

	it("a value that isn't the sign-in's own header leaves the sign-in be", async () => {
		const added = await add("team", { headers: ["X-Team"], values: { "X-Team": "red" } });
		await signIn("team");
		const saved = await call<SharedMcpServerView>("/key", { name: "team", revision: revision(added), key: { as: "values", values: { "X-Team": "blue" } } }, "PUT");
		expect(saved.live?.state).toBe("signed-in");
		expect(heard.filter((h) => h.path === "/revoke")).toEqual([]);
	});

	it.each([
		[true, { problem: null, network: [] }, ["auth.internal:443 10.0.0.9"]],
		[false, { problem: "network-not-allowed", network: [] }, []],
	])("keeps the person's answer (%s) about an address inside their network", async (allow, live, allowed) => {
		const name = `inside-${allow}`;
		const added = await add(name);
		const read = await held(name, { asks: [{ id: "q1", host: "auth.internal", port: 443, address: "10.0.0.9", what: "sign-in" }] });
		expect((await row(name)).live?.network).toEqual([{ id: "q1", host: "auth.internal", port: 443, address: "10.0.0.9", what: "sign-in" }]);
		const after = await call<SharedMcpServerView>("/network", { name, revision: revision(added), id: "q1", allow });
		expect(after.live).toMatchObject(live);
		expect((await read())?.allowed).toEqual(allowed);
	});
});

describe("who may ask, and for which server", () => {
	it("shows a device that isn't the owner's no network address, return address or client", async () => {
		const added = await add("shown");
		const network = [{ id: "q1", host: "auth.internal", port: 443, address: "10.0.0.9", what: "sign-in" }];
		await call("/client", { name: "shown", revision: revision(added), client: { id: "my-client", secret: "my-client-secret" } }, "PUT");
		const its = await tools();
		await its.signIns.change(await its.server("shown"), (k) => ({ ...k, asks: network as typeof k.asks }));
		expect((await row("shown")).live).toMatchObject({ network, client: { id: "my-client", hasSecret: true }, returnAddress: `${pl.url}/api/mcp/sign-in/${revision(added)}/return` });
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "phone", scopes: DEVICE_SCOPES });
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "phone" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";
		const set = (await (await fetch(`${pl.url}/api/settings/agents/shared-set`, { headers: { cookie } })).json()) as SharedSet;
		expect(set.can?.because).toBe("not-owner");
		expect(set.servers.find((s) => s.name === "shown")?.live).toMatchObject({ state: "not-checked", network: [], client: null, returnAddress: null });
		expect(JSON.stringify(set)).not.toMatch(/10\.0\.0\.9|my-client|sign-in\/.*\/return/);
	});
	it("refuses a call for a server that changed since it was shown", async () => {
		const res = await pl.fetchAs("POST", "/settings/tool-servers/sign-in", { name: "board", revision: "older" });
		expect([res.status, ((await res.json()) as { data: unknown }).data]).toEqual([409, { reason: "changed" }]);
	});
	it("refuses an answer to a question that is gone", async () => {
		const res = await pl.fetchAs("POST", "/settings/tool-servers/network", { name: "board", revision: revision(await row("board")), id: "gone", allow: true });
		expect([res.status, ((await res.json()) as { data: unknown }).data]).toEqual([409, { reason: "question-answered" }]);
	});
	it.each([
		["not over a plain address", {}, 403],
		["over HTTPS", { "x-forwarded-proto": "https" }, 200],
	])("takes a sign-in from another device %s", async (_how, more, status) => {
		const name = "board";
		const res = await fetch(`${pl.url}/api/settings/tool-servers/sign-in`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url, cookie: (pl as unknown as { cookie: string }).cookie, "x-forwarded-for": "192.168.1.9", ...more },
			body: JSON.stringify({ name, revision: revision(await row(name)) }),
		});
		expect(res.status).toBe(status);
		if (status === 403) expect(((await res.json()) as { data: unknown }).data).toEqual({ reason: "not-https" });
		else await call("/sign-in/cancel", { name });
	});
});

describe("a list saved before servers could be signed in to", () => {
	it("gets its ids at the next start, and its keyed servers still work unattended", async () => {
		const { AgentSetupService } = await import("../../src/agents/harness/agent-setup.service.js");
		await add("older", { headers: ["Authorization"], values: { Authorization: "Bearer typed-key-value-1234" } });
		const setup = pl.resolve<InstanceType<typeof AgentSetupService>>(AgentSetupService);
		const stored = (await setup?.storedServers()) ?? [];
		await (setup as unknown as { saveServers(s: unknown[]): Promise<void> }).saveServers(stored.map(({ id: _i, unattended: _u, ...s }) => s));
		await pl.stop();
		await pl.boot();
		const r = await row("older");
		expect(r.live).toMatchObject({ state: "key-saved", unattended: true, revision: expect.stringMatching(/^[\w-]{16}$/) });
		const live = await run((text) => pl.scheduledRun("older", text));
		expect(await said(await asAgent(await given("older"), TOOL))).toBe("made it");
		await live.end();
	});
});

describe("a list this version can't read", () => {
	it("costs no sign-in when PrismaLens starts", async () => {
		await add("kept");
		await signIn("kept");
		const { setting } = await pl.prisma();
		const where = { key: "AGENT_SHARED_SERVERS" };
		const { value } = await setting.findUniqueOrThrow({ where });
		const { CredentialsService } = await import("../../src/integrations/api/crypto/credentials.service.js");
		const newer = pl.resolve<InstanceType<typeof CredentialsService>>(CredentialsService)?.encryptToBase64([{ from: "a newer version" }]) ?? "";
		await setting.update({ where, data: { value: newer } });
		await pl.stop();
		await pl.boot();
		const res = await pl.fetchAs("POST", "/settings/tool-servers/key/forget", { name: "kept" });
		expect(res.status).toBe(409);
		await (await pl.prisma()).setting.update({ where, data: { value } });
		expect((await row("kept")).live?.state).toBe("signed-in");
	});
});

describe("switched off", () => {
	it("nothing new answers, and an agent gets its server's address and key as before", async () => {
		await add("plain", { headers: ["Authorization"], values: { Authorization: "Bearer typed-key-value-1234" } });
		await pl.stop();
		app.on = false;
		await pl.boot();
		const set = await list();
		expect([set.signIn, set.can, set.servers.map((s) => s.live)]).toEqual([false, undefined, set.servers.map(() => undefined)]);
		const live = await chat();
		expect(await given("plain")).toEqual({ type: "http", name: "pl-plain", url: `${base}/mcp`, headers: [{ name: "Authorization", value: "Bearer typed-key-value-1234" }] });
		const res = await fetch(`${pl.url}/api/mcp/runs/${live.id}/servers/plain`, { method: "POST", body: "{}" });
		const start = await fetch(`${pl.url}/api/mcp/sign-in/start?link=x`, { redirect: "manual" });
		const key = await pl.fetchAs("POST", "/settings/tool-servers/key/forget", { name: "plain" });
		expect([res.status, start.status, key.status]).toEqual([404, 404, 404]);
		await live.end();
	});
});
