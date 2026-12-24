// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The ports outside apps reach PrismaLens on, and what they say about signing in. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	accepts,
	acceptsOn,
	call,
	cleanUp,
	connectDatabase,
	firstFreePair,
	hold,
	HTTPS_ORIGIN,
	https,
	local,
	prisma,
	fresh,
	release,
	send,
	start,
	storedPorts,
} from "./__fixtures__/outside-apps.js";
import { outsideAddresses, outsidePorts } from "./outside-ports.js";
import { outsideApps } from "./outside-switch.js";

vi.setConfig({ testTimeout: 30_000 });

let ports: { local: number; https: number };

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	ports = await fresh();
});
afterEach(cleanUp);

const forget = () => prisma.setting.deleteMany({ where: { key: "toolClients.ports" } });

describe("the ports", () => {
	it("opens with the stored pair, on both loopback addresses, and names the pair and the MCP address", async () => {
		const app = await start();
		expect(app.service.state).toBe("open");
		expect(outsidePorts()).toEqual([ports.local, ports.https]);
		expect(outsideAddresses()).toEqual([`http://localhost:${ports.local}/mcp`]);
		expect(await acceptsOn(ports.local)).toEqual([true, true]);
		expect(await storedPorts()).toEqual(ports);
	});

	it("keeps the second port shut until it is opened for an HTTPS origin, then listens on both loopback addresses", async () => {
		const app = await start();
		expect(await acceptsOn(ports.https)).toEqual([false, false]);
		expect(app.service.signIn("https")).toBeNull();
		expect(await app.service.open(HTTPS_ORIGIN)).toBe("open");
		expect(await acceptsOn(ports.https)).toEqual([true, true]);
		expect(app.service.signIn("https")?.origin).toBe(HTTPS_ORIGIN);
	});

	it("takes the first free pair from 6474 up in steps of two, stores it, and keeps it on the next start", async () => {
		await forget();
		const expected = await firstFreePair();
		const first = await start();
		expect(outsidePorts()).toEqual([expected.local, expected.https]);
		expect(await storedPorts()).toEqual(expected);
		await first.stop();
		await start();
		expect(outsidePorts()).toEqual([expected.local, expected.https]);
		expect(await storedPorts()).toEqual(expected);
	});

	it("passes over a pair whose second port is held", async () => {
		await forget();
		const taken = await firstFreePair();
		expect(await hold(taken.https)).not.toBeNull();
		const expected = await firstFreePair();
		await start();
		expect(expected.local).toBeGreaterThan(taken.local);
		expect(await storedPorts()).toEqual(expected);
		expect(outsidePorts()).toEqual([expected.local, expected.https]);
	});

	it.each([
		["local", "127.0.0.1", "::1"],
		["local", "::1", "127.0.0.1"],
	] as const)(
		"says port_taken when the %s port is held on %s, listens on nothing, keeps the pair, and opens once freed",
		async (which, on, other) => {
			const other_program = await hold(ports[which], on);
			const app = await start();
			expect(app.service.state).toBe("port_taken");
			expect(await accepts(ports.local, other)).toBe(false);
			expect(await app.service.open(HTTPS_ORIGIN)).toBe("port_taken");
			expect(await acceptsOn(ports.https)).toEqual([false, false]);
			expect(app.service.signIn("local")).toBeNull();
			expect(outsidePorts()).toEqual([ports.local, ports.https]);
			expect(await storedPorts()).toEqual(ports);
			await release(other_program as NonNullable<typeof other_program>);
			expect(await app.service.open(null)).toBe("open");
			expect(app.service.state).toBe("open");
			expect(await acceptsOn(ports.local)).toEqual([true, true]);
			expect(await storedPorts()).toEqual(ports);
		},
	);

	it("says port_taken when the HTTPS port is held, and listens on nothing", async () => {
		outsideApps.on = false;
		const app = await start();
		await hold(ports.https);
		outsideApps.on = true;
		expect(await app.service.open(HTTPS_ORIGIN)).toBe("port_taken");
		expect(await acceptsOn(ports.local)).toEqual([false, false]);
		expect(outsidePorts()).toEqual([ports.local, ports.https]);
		expect(await storedPorts()).toEqual(ports);
	});

	it("answers off and opens nothing while the switch is off, and opens once it is on", async () => {
		outsideApps.on = false;
		const app = await start();
		expect(app.service.state).toBe("off");
		expect(await app.service.open(null)).toBe("off");
		expect(await app.service.open(HTTPS_ORIGIN)).toBe("off");
		expect(outsidePorts()).toEqual([]);
		expect(outsideAddresses()).toEqual([]);
		expect([...(await acceptsOn(ports.local)), ...(await acceptsOn(ports.https))]).toEqual([false, false, false, false]);
		outsideApps.on = true;
		expect(await app.service.open(null)).toBe("open");
		expect(await accepts(ports.local)).toBe(true);
	});

	it("stops listening and names no ports once closed", async () => {
		const app = await start();
		await app.service.open(HTTPS_ORIGIN);
		expect(await accepts(ports.local)).toBe(true);
		await app.service.close();
		expect([...(await acceptsOn(ports.local)), ...(await acceptsOn(ports.https))]).toEqual([false, false, false, false]);
		expect(outsidePorts()).toEqual([]);
		expect(outsideAddresses()).toEqual([]);
	});
});

describe("discovery", () => {
	const resource = (origin: string) => ({
		resource: `${origin}/mcp`,
		authorization_servers: [origin],
		scopes_supported: ["threads"],
		bearer_methods_supported: ["header"],
		resource_name: "PrismaLens",
	});

	it.each(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"])(
		"describes the resource at %s for each address's own origin",
		async (path) => {
			const app = await start();
			await app.service.open(HTTPS_ORIGIN);
			const onLocal = await call(local(app, ports), path);
			const onHttps = await call(https(app, ports), path);
			expect([onLocal.status, onLocal.json]).toEqual([200, resource(`http://localhost:${ports.local}`)]);
			expect([onHttps.status, onHttps.json]).toEqual([200, resource(HTTPS_ORIGIN)]);
		},
	);

	it.each(["local", "https"] as const)(
		"sends the %s address's browser step to the app's own address and everything else to the address",
		async (address) => {
			const app = await start();
			await app.service.open(HTTPS_ORIGIN);
			const side = address === "local" ? local(app, ports) : https(app, ports);
			const reply = await call(side, "/.well-known/oauth-authorization-server");
			expect(reply.status).toBe(200);
			expect(reply.json).toMatchObject({
				issuer: side.origin,
				authorization_endpoint: `${address === "local" ? app.pageOrigin : HTTPS_ORIGIN}/connect/${address}/auth`,
				token_endpoint: `${side.origin}/token`,
				registration_endpoint: `${side.origin}/register`,
				revocation_endpoint: `${side.origin}/revoke`,
			});
		},
	);
});

describe("what the ports refuse", () => {
	const PATH = "/.well-known/oauth-protected-resource";
	const status = async (port: number, path: string, headers: Record<string, string> = {}) =>
		(await send(port, path, { headers })).status;

	const both = async () => {
		const app = await start();
		await app.service.open(HTTPS_ORIGIN);
		return app;
	};

	it.each([PATH, "/mcp", "/register", "/token", "/revoke"])(
		"answers 403 to %s with an Origin header, on either port",
		async (path) => {
			await both();
			const seen = await Promise.all(
				[ports.local, ports.https].map(async (port) => {
					const method = path === PATH ? "GET" : "POST";
					return (await send(port, path, { method, headers: { origin: `http://localhost:${port}` } })).status;
				}),
			);
			expect(seen).toEqual([403, 403]);
		},
	);

	it("answers on the local port only to Host localhost with its own port", async () => {
		await both();
		const hosts = [
			`localhost:${ports.local}`,
			`127.0.0.1:${ports.local}`,
			"localhost",
			`localhost:${ports.https}`,
			`evil.example:${ports.local}`,
		];
		const seen = await Promise.all(hosts.map((host) => status(ports.local, PATH, { host })));
		expect(seen).toEqual([200, 403, 403, 403, 403]);
	});

	const FORWARDING: [string, string][] = [
		["x-forwarded-for", "203.0.113.5"],
		["forwarded", "for=203.0.113.5"],
		["via", "1.1 proxy"],
		["x-real-ip", "203.0.113.5"],
		["tailscale-user-login", "someone@example.test"],
	];

	it.each(FORWARDING)("refuses the %s header on the local port and takes it on the HTTPS port", async (name, value) => {
		await both();
		expect(await status(ports.local, PATH, { [name]: value })).toBe(403);
		expect(await status(ports.https, PATH, { [name]: value, host: "anything.example" })).toBe(200);
	});

	it.each(["/", "/auth", "/connect/local/auth", "/connect/https/auth", "/connect/local/requests/x", "/api/health"])(
		"answers 404 to %s on either port, where discovery answers 200",
		async (path) => {
			await both();
			expect(
				await Promise.all(
					[ports.local, ports.https].flatMap((port) => [status(port, path), status(port, PATH)]),
				),
			).toEqual([404, 200, 404, 200]);
		},
	);

	it.each([
		["POST", "/connect/local/auth"],
		["GET", "/connect/local/requests/x"],
		["GET", "/connect/local/token"],
		["POST", "/connect/local/register"],
		["GET", "/mcp"],
		["GET", "/"],
	])("has the page handler answer 404 to %s %s", async (method, path) => {
		const app = await start();
		const reply = await send(app.pagePort, path, { method });
		expect(reply.status).toBe(404);
	});
});
