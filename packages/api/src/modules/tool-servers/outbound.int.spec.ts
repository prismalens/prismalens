// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where PrismaLens may connect for a person's tool servers. A name's addresses are set here; every allowed connection lands on this computer. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { causeOf, isInside, Outbound, type ServerPlace, wasSent } from "./outbound.js";

vi.setConfig({ testTimeout: 30_000 });

const PUBLIC = "93.184.216.34";
const LAN = "192.168.1.20";

let target: Server;
let port: number;
let names: Record<string, string[]>;
let dialled: string[][];
let out: Outbound;

const place = (over: Partial<ServerPlace> = {}): ServerPlace => ({
	id: "s1",
	url: "https://tools.example/mcp",
	inside: false,
	allowed: [],
	...over,
});
/** How a connection to `url` ends: `reached`, or the refusal's code with what the person would be asked. */
async function reach(p: ServerPlace, who: "server" | "service", url: string) {
	try {
		await out.check(p, who, new URL(url));
		return "reached";
	} catch (e) {
		const why = causeOf(e);
		return why ? [why.code, `${why.host}:${why.port}`, why.address] : e;
	}
}

beforeAll(async () => {
	target = createServer((req, res) => res.end(`got ${req.url}`));
	await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
	port = (target.address() as AddressInfo).port;
});
afterAll(() => new Promise((r) => target.close(r)));
beforeEach(() => {
	names = { "tools.example": [PUBLIC], "auth.example": [PUBLIC] };
	dialled = [];
	out = new Outbound({
		lookup: async (host) => {
			const found = names[host];
			if (!found) throw Object.assign(new Error("no such name"), { code: "ENOTFOUND" });
			return found;
		},
		own: () => ({ ports: [6474], names: ["pl.example:443"] }),
		network: () => ({}),
		dial: (addresses) => (_o, cb) => {
			dialled.push([...addresses]);
			const socket = connect(port, "127.0.0.1", () => cb(null, socket));
			socket.on("error", (e) => cb(e, null));
		},
	});
});
afterEach(() => out.close());

describe("isInside", () => {
	it.each([
		["10.1.2.3", true],
		["127.0.0.1", true],
		["169.254.169.254", true],
		["172.16.0.1", true],
		["172.32.0.1", false],
		["100.64.0.1", true],
		["::1", true],
		["fd00::1", true],
		["fe80::1%eth0", true],
		["::ffff:10.0.0.1", true],
		["::ffff:a00:1", true],
		["64:ff9b::a00:1", true],
		["::ffff:93.184.216.34", false],
		[PUBLIC, false],
		["2606:4700::1111", false],
	])("%s is %s", (address, expected) => {
		expect(isInside(address)).toBe(expected);
	});
});

describe("a server counts as inside only while all its addresses are (B3)", () => {
	const service = "https://auth.example/token";
	it("lets an inside server name an inside sign-in address", async () => {
		names = { "tools.example": [LAN], "auth.example": [LAN] };
		expect(await reach(place({ inside: true }), "service", service)).toBe("reached");
	});
	it("asks once one of the server's addresses is outside", async () => {
		names = { "tools.example": [LAN, PUBLIC], "auth.example": [LAN] };
		expect(await reach(place({ inside: true }), "service", service)).toEqual(["ask", "auth.example:443", LAN]);
	});
	it("asks again after the server moved outside, though it was inside when added", async () => {
		names = { "tools.example": [LAN], "auth.example": [LAN] };
		const p = place({ inside: true });
		expect(await reach(p, "service", service)).toBe("reached");
		names["tools.example"] = [PUBLIC];
		expect(await reach(p, "service", service)).toEqual(["ask", "auth.example:443", LAN]);
	});
	it("asks when a server's name can't be found any more", async () => {
		names = { "auth.example": [LAN] };
		expect(await reach(place({ inside: true }), "service", service)).toEqual(["ask", "auth.example:443", LAN]);
	});
});

describe("where a connection may go", () => {
	it("reaches the address the person typed wherever it is, the first time", async () => {
		names["tools.example"] = [LAN];
		expect(await reach(place({ inside: null }), "server", "https://tools.example/mcp")).toBe("reached");
	});
	it("asks when a public server turns inside later", async () => {
		names["tools.example"] = [LAN];
		expect(await reach(place(), "server", "https://tools.example/mcp")).toEqual(["ask", "tools.example:443", LAN]);
	});
	it("asks for each name and address once", async () => {
		names["auth.example"] = [LAN];
		const url = "https://auth.example/token";
		const allowed = [`auth.example:443 ${LAN}`];
		expect(await reach(place({ allowed }), "service", url)).toBe("reached");
		names["auth.example"] = [LAN, "10.0.0.9"];
		expect(await reach(place({ allowed }), "service", url)).toEqual(["ask", "auth.example:443", "10.0.0.9"]);
	});
	it("refuses a plain http address a service names", async () => {
		expect(await reach(place(), "service", "http://auth.example/token")).toEqual(["http", "auth.example:80", PUBLIC]);
	});
	it("takes a plain http sign-in on this computer for a server on this computer", async () => {
		names = { "tools.example": ["127.0.0.1"], "auth.example": ["127.0.0.1"] };
		expect(await reach(place({ inside: true }), "service", "http://auth.example/token")).toBe("reached");
		names["auth.example"] = [LAN];
		expect(await reach(place({ inside: true }), "service", "http://auth.example/token")).toEqual(["http", "auth.example:80", LAN]);
	});
	it.each([
		["http://127.0.0.1:6474/mcp"],
		["http://[::1]:6474/mcp"],
		["http://0.0.0.0:6474/mcp"],
		["http://[::ffff:127.0.0.1]:6474/mcp"],
		["https://pl.example/mcp"],
	])("never reaches PrismaLens itself at %s", async (url) => {
		names["pl.example"] = [PUBLIC];
		const got = await reach(place({ inside: null }), "server", url);
		expect(Array.isArray(got) && got[0]).toBe("own");
	});
	it("reaches another server on a computer PrismaLens is reached at", async () => {
		names["pl.example"] = [PUBLIC];
		expect(await reach(place({ inside: null }), "server", "https://pl.example:8443/mcp")).toBe("reached");
	});
});

describe("a request", () => {
	it("connects only to the addresses that were checked", async () => {
		const res = await out.fetch(place(), "server", "http://tools.example/a");
		expect(await res.text()).toBe("got /a");
		expect(dialled).toEqual([[PUBLIC]]);
	});
	it("opens no socket for a refused address, and says it was not sent", async () => {
		names["auth.example"] = [LAN];
		const e = await out.fetch(place(), "service", "https://auth.example/token").catch((x) => x);
		expect(causeOf(e)?.code).toBe("ask");
		expect(wasSent(e)).toBe(false);
		expect(dialled).toEqual([]);
	});
	it("says a name that isn't found was not sent", async () => {
		const e = await out.fetch(place(), "server", "https://gone.example/").catch((x) => x);
		expect(wasSent(e)).toBe(false);
	});
	it("says a call whose answer never came may have been sent", async () => {
		const cut = createServer((req) => req.socket.destroy());
		await new Promise<void>((r) => cut.listen(0, "127.0.0.1", r));
		const own = port;
		port = (cut.address() as AddressInfo).port;
		try {
			const e = await out.fetch(place(), "server", "http://tools.example/a", { method: "POST", body: "{}" }).catch((x) => x);
			expect(wasSent(e)).toBe(true);
		} finally {
			port = own;
			cut.close();
		}
	});
	it("follows a service's redirect within its own site only", async () => {
		const hops = createServer((req, res) => {
			if (req.url === "/near") res.writeHead(302, { location: "http://www.tools.example/end" }).end();
			else if (req.url === "/far") res.writeHead(302, { location: "http://other.example/end" }).end();
			else res.end(`end of ${req.headers.host}`);
		});
		await new Promise<void>((r) => hops.listen(0, "127.0.0.1", r));
		const own = port;
		port = (hops.address() as AddressInfo).port;
		names = { "tools.example": ["127.0.0.1"], "www.tools.example": ["127.0.0.1"], "other.example": ["127.0.0.1"] };
		const p = place({ inside: true });
		try {
			const near = await out.fetch(p, "service", "http://tools.example/near");
			expect(await near.text()).toBe("end of www.tools.example");
			const far = await out.fetch(p, "service", "http://tools.example/far");
			expect(far.status).toBe(302);
		} finally {
			port = own;
			hops.close();
		}
	});
	it("goes through the network's proxy, and still never to an inside address it wasn't allowed", async () => {
		const seen: string[] = [];
		const proxy = createServer((req, res) => {
			seen.push(req.url ?? "");
			res.end("through the proxy");
		});
		await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
		const uri = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
		const proxied = new Outbound({
			lookup: async (host) => names[host] ?? [],
			own: () => ({ ports: [6474], names: [] }),
			network: () => ({ HTTP_PROXY: uri, HTTPS_PROXY: uri, NO_PROXY: "" }),
		});
		try {
			const res = await proxied.fetch(place(), "server", "http://tools.example/a");
			expect(await res.text()).toBe("through the proxy");
			names["tools.example"] = [LAN];
			const e = await proxied.fetch(place(), "server", "http://tools.example/b").catch((x) => x);
			expect(causeOf(e)?.code).toBe("ask");
			expect(seen).toEqual(["http://tools.example/a"]);
		} finally {
			await proxied.close();
			proxy.close();
		}
	});
});
