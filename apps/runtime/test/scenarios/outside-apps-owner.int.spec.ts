// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Who may manage connected apps, on the app as `main.ts` starts it: the scenario harness leaves
 * the host allowlist and the cross-site check out, so this file runs the real entry point.
 */
import { createServer } from "node:net";
import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createPairingLink, DEVICE_SCOPES, OPERATOR_SCOPES, prismaPairingStore } from "../../src/host/auth/index.js";
import { prisma as database } from "../../src/store/index.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	Browser,
	connectDatabase,
	exchange,
	freePair,
	local,
	mcp,
	openSignIn,
	prisma,
	register,
	type Reply,
	type Running,
	send,
	type Side,
	storePorts,
	storeSwitch,
} from "../../src/transport/tool-clients/__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 30_000 });

let app: INestApplicationContext;
let port = 0;
let here: Side;
let owner = "";
let device = "";

const anyPort = () =>
	new Promise<number>((resolve) => {
		const s = createServer();
		s.listen(0, "127.0.0.1", () => {
			const { port: p } = s.address() as { port: number };
			s.close(() => resolve(p));
		});
	});

const origin = () => `http://localhost:${port}`;

async function pair(scopes: readonly string[]): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(prisma), { label: "test", scopes: scopes as never });
	const res = await fetch(`${origin()}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: origin() },
		body: JSON.stringify({ token: link.token, name: "test" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (!cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] as string;
}

beforeAll(async () => {
	await connectDatabase();
	const ports = await freePair();
	await storePorts(ports);
	await storeSwitch(true);
	do port = await anyPort();
	while (port >= 3000 && port < 3100);
	process.env.PRISMALENS_PORT = String(port);
	const create = NestFactory.createApplicationContext.bind(NestFactory);
	const spy = vi.spyOn(NestFactory, "createApplicationContext").mockImplementation((async (...args: Parameters<typeof create>) => {
		app = await create(...args);
		return app;
	}) as typeof NestFactory.createApplicationContext);
	const { startup } = await import("../../src/bootstrap/main.js");
	await startup;
	spy.mockRestore();
	const { OutsideAppsService } = await import("../../src/transport/tool-clients/outside-apps.service.js");
	here = local(
		{ service: app.get(OutsideAppsService), pagePort: port, pageOrigin: origin() } as Running,
		ports,
	);
	owner = await pair(OPERATOR_SCOPES);
	device = await pair(DEVICE_SCOPES);
}, 90_000);

afterAll(async () => {
	const { HttpServerHost } = await import("../../src/transport/http/server-host.js");
	await app?.get(HttpServerHost).close();
	await app?.close();
	await prisma.$disconnect();
});

function route(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<Reply> {
	return send(port, `/api${path}`, {
		method,
		headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

/** The owner's own page, as the browser sends it. */
const mine = () => ({ cookie: owner, origin: origin(), "sec-fetch-site": "same-origin" });

const stored = async () => ({
	clients: await prisma.toolClient.findMany({ orderBy: { id: "asc" } }),
	records: (await database.toolClientRecord.findMany({})).map((r) => `${r.kind} ${r.hash} ${r.payload}`).sort(),
	events: await prisma.toolClientEvent.findMany({ orderBy: { id: "asc" } }),
});

const LIMITS = { scope: "work", level: "auto", projects: null };

async function request(browser = new Browser(), clientId?: string) {
	const id = clientId ?? (await register(here));
	const opened = await openSignIn(here, browser, id);
	if (!opened.uid) throw new Error("no request");
	await browser.get(here, `/api/tool-clients/sign-in/local/${opened.uid}`, { cookie: owner });
	return { id: opened.uid, clientId: id, browser, verifier: opened.verifier };
}

async function connect() {
	const r = await request();
	const allowed = await route("POST", `/tool-clients/requests/${r.id}/allow`, { limits: LIMITS }, mine());
	if (allowed.status !== 200) throw new Error(`allow: ${allowed.text}`);
	const page = await r.browser.get(here, `/api/tool-clients/sign-in/local/${r.id}`, { cookie: owner });
	const done = await r.browser.get(here, page.json.continueTo);
	const code = new URL(done.headers.location as string).searchParams.get("code") as string;
	const token = await exchange(here, { ...r, code });
	if (token.status !== 200) throw new Error(`token: ${token.text}`);
	const row = await prisma.toolClient.findFirstOrThrow({ orderBy: { allowedAt: "desc" } });
	return { ...r, rowId: row.id, access: token.json.access_token as string };
}

/** Every route that manages apps, against a connected app, an app that is off and a waiting request. */
async function targets() {
	const off = await connect();
	await route("POST", `/tool-clients/apps/${off.rowId}/disconnect`, { stopRunning: false }, mine());
	const on = await connect();
	const waiting = await request();
	const calls: [string, string, unknown][] = [
		["POST", `/tool-clients/requests/${waiting.id}/allow`, { limits: LIMITS }],
		["POST", `/tool-clients/requests/${waiting.id}/refuse`, {}],
		["POST", `/tool-clients/apps/${on.rowId}/disconnect`, { stopRunning: false }],
		["PATCH", `/tool-clients/apps/${on.rowId}`, { name: "taken over" }],
		["POST", `/tool-clients/apps/${off.rowId}/removed`, { removed: true }],
		["GET", "/tool-clients", undefined],
	];
	return { calls, on, waiting };
}

describe("managing connected apps", () => {
	it("is refused to a signed-out browser and a paired device without owner access, changing nothing", async () => {
		const { calls } = await targets();
		const before = await stored();
		const got: string[] = [];
		const others: Record<string, string>[] = [{ origin: origin() }, { origin: origin(), cookie: device }];
		for (const headers of others)
			for (const [method, path, body] of calls) {
				const r = await route(method, path, body, headers);
				got.push(`${method} ${path} ${r.status} ${r.json?.code ?? r.json?.statusCode}`);
			}
		expect(got).toEqual([
			...calls.map(([m, p]) => `${m} ${p} 401 401`),
			...calls.map(([m, p]) => `${m} ${p} 403 FORBIDDEN`),
		]);
		const refusal = await route("GET", "/tool-clients", undefined, { cookie: device });
		expect(refusal.json?.message).toBe("Only the owner manages connected apps.");
		expect(await stored()).toEqual(before);
	});

	it("cannot be done by another site or a sibling port of localhost with the owner's cookie", async () => {
		const { calls } = await targets();
		const before = await stored();
		const writes = calls.filter(([method]) => method !== "GET");
		const attacks: Record<string, string>[] = [
			{ origin: "https://evil.example", "sec-fetch-site": "cross-site" },
			{ origin: `http://localhost:${port + 1}`, "sec-fetch-site": "same-site" },
			{ origin: `http://localhost:${port + 1}` },
			{ origin: "https://evil.example" },
			{ "sec-fetch-site": "cross-site" },
			// A proxy that rewrote Host to this app's own name; the browser's other headers stand.
			{ host: `localhost:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site" },
			{ host: "localhost", origin: `http://localhost:${port + 1}`, "sec-fetch-site": "same-site" },
		];
		const got: number[] = [];
		for (const headers of attacks)
			for (const [method, path, body] of writes)
				got.push((await route(method, path, body, { cookie: owner, ...headers })).status);
		expect(got).toEqual(Array(attacks.length * writes.length).fill(403));
		expect(await stored()).toEqual(before);
	});
});

describe("the owner's device cookie", () => {
	it("is in no redirect or Set-Cookie of either outside port, and buys nothing there", async () => {
		await app.get((await import("../../src/transport/tool-clients/outside-apps.service.js")).OutsideAppsService).open(
			"https://box.example.test",
		);
		const stored = JSON.parse(
			(await prisma.setting.findUniqueOrThrow({ where: { key: "toolClients.ports" } })).value,
		) as { local: number; https: number };
		const [name, value] = owner.split("=") as [string, string];
		const leaked: string[] = [];
		for (const to of [stored.local, stored.https]) {
			const forHttps = to === stored.https;
			const host: Record<string, string> = forHttps
				? { host: "box.example.test", "x-forwarded-proto": "https" }
				: {};
			for (const [method, path] of [
				["GET", "/.well-known/oauth-authorization-server"],
				["GET", "/connect/local/auth"],
				["POST", "/register"],
				["POST", "/token"],
				["POST", "/revoke"],
				["POST", "/mcp"],
				["GET", "/api/tool-clients"],
			]) {
				const reply = await send(to, path as string, { method, headers: { ...host, cookie: owner } });
				const out = [reply.headers.location ?? "", ...(reply.headers["set-cookie"] ?? [])].join("\n");
				if (out.includes(name) || out.includes(value)) leaked.push(`${to} ${path}`);
			}
			const call = await send(to, "/mcp", {
				method: "POST",
				headers: { ...host, "content-type": "application/json", cookie: owner },
				body: "{}",
			});
			expect(call.status).toBe(401);
			const api = await send(to, "/api/tool-clients", { headers: { ...host, cookie: owner } });
			expect(api.status).toBe(404);
		}
		const connected = await connect();
		expect(connected.browser.seen.filter((v) => value.includes(v) || v.includes(value))).toEqual([]);
		expect((await mcp(here, "made-up-token-000000000000000000000000", { cookie: owner })).status).toBe(401);
		expect(leaked).toEqual([]);
	});
});
