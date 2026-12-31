// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Another computer paired with this one, through the real app: what reaches it, what never does,
 * and what this computer says when it is revoked, replaced or removed. The other one is a server
 * of the test's own, so each test reads exactly what arrived there.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, request, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { DEVICE_KEY_HEADER, type HostFrame, type PairedHost } from "@prismalens/wire";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPairingLink, deviceCookieName, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { type DeviceHeaders, redeem } from "./support/device.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { scheduledKit } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

interface Arrived {
	method: string;
	url: string;
	headers: IncomingHttpHeaders;
	body: string;
}

const pl = new ScenarioApp();
const VIEW = ["threads:read"];
const WORK = ["threads:read", "threads:operate"];

/** The other computer: its identity, who it lets in, and everything it was sent. */
const other = {
	id: randomUUID() as string,
	scopes: WORK,
	keys: new Set<string>(),
	arrived: [] as Arrived[],
	streams: new Set<ServerResponse>(),
	origin: "",
};
let server: Server;
let trap: Server;
let trapped = 0;

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
	res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));

function answer(at: Arrived, res: ServerResponse) {
	const { pathname } = new URL(at.url, "http://other");
	if (pathname === "/api/instance") return json(res, 200, { instanceId: other.id, version: "0.6.0", apiVersion: 2 });
	if (pathname === "/api/pairing/redeem") {
		if (JSON.parse(at.body).token !== "good") return json(res, 400, { message: "no" });
		const key = `key-${randomUUID()}`;
		other.keys.add(key);
		return json(res, 200, { deviceKey: `own-${key}` }, { "set-cookie": `${deviceCookieName(other.id)}=${key}; Path=/; HttpOnly` });
	}
	if (!other.keys.has(at.headers.authorization?.replace("Bearer ", "") ?? "")) return json(res, 401, { reason: "revoked" });
	if (pathname === "/api/operator/whoami") return json(res, 200, { via: "device", scopes: other.scopes });
	if (pathname === "/api/live/changes" || pathname.endsWith("/stream")) {
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write(`event: message\ndata: ${JSON.stringify({ beat: true, cursor: "o.1" })}\n\n`);
		other.streams.add(res);
		res.on("close", () => other.streams.delete(res));
		return;
	}
	if (pathname === "/api/threads/moved") return res.writeHead(302, { location: `http://127.0.0.1:${(trap.address() as AddressInfo).port}/` }).end();
	return json(res, 200, { got: at.body }, {
		"set-cookie": "taken=1",
		"content-security-policy": "default-src *",
		"x-pl-live-cursor": "o.7",
	});
}

const listen = (s: Server) => new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));

beforeAll(async () => {
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => {
			body += d;
		});
		req.on("end", () => {
			const at = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
			other.arrived.push(at);
			answer(at, res);
		});
	});
	trap = createServer((_req, res) => {
		trapped++;
		res.end();
	});
	await Promise.all([listen(server), listen(trap), pl.boot()]);
	other.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
	await pl.dispose();
	for (const s of [server, trap]) {
		s.closeAllConnections();
		s.close();
	}
});

// Each test writes both, and a fast run passes the limit of 10 writes a second: these wait it out.
const { call, send } = scheduledKit(pl);
const preview = (on: boolean) => call("PUT", "/previews/paired-hosts", { on });
const pair = () => call<PairedHost>("POST", "/hosts", { link: `${other.origin}/pair#good`, name: "Desk" });
/** What reached the other computer beside the questions asked to recognise it. */
const passed = () =>
	other.arrived.filter((a) => !/\/(instance|whoami|redeem)$/.test(a.url)).map((a) => `${a.method} ${a.url}`);

let host: PairedHost;
beforeEach(async () => {
	other.scopes = WORK;
	await preview(true);
	host = await pair();
	other.arrived.length = 0;
	trapped = 0;
});
afterEach(async () => {
	await preview(true);
	for (const h of await pl.api<PairedHost[]>("/hosts")) await send("DELETE", `/hosts/${h.id}`);
});

/** A GET whose path is sent as written: fetch would resolve its dots first. */
const rawStatus = (path: string) => {
	const { cookie } = pl.owner;
	return new Promise<number | undefined>((resolve, reject) => {
		const { port } = new URL(pl.url);
		request({ host: "127.0.0.1", port, path, headers: { cookie } }, (res) => {
			res.resume();
			resolve(res.statusCode);
		})
			.on("error", reject)
			.end();
	});
};

async function deviceOf(scopes: string[]): Promise<DeviceHeaders> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "device", scopes });
	return redeem(pl.url, link.token, "device");
}

describe("pairing with another computer", () => {
	it("lists it with what it allows, and neither the answer nor the database holds its key in clear", async () => {
		const [key = ""] = [...other.keys].slice(-1);
		const listed = await (await pl.fetchRaw("/hosts")).text();
		expect(JSON.parse(listed)).toEqual([
			{ ...host, id: other.id, name: "Desk", base: `/api/hosts/${other.id}`, address: other.origin, state: "ready", version: "0.6.0", canStartRuns: true },
		]);
		expect(listed).not.toContain(key);
		const row = await (await pl.prisma()).pairedHost.findUniqueOrThrow({ where: { id: other.id } });
		expect(Buffer.from(row.keyEnc).toString("latin1")).not.toContain(key);
	});

	it("refuses a used link and this computer's own, and pairs nothing", async () => {
		await send("DELETE", `/hosts/${host.id}`);
		const said = async (link: string) => {
			const res = await send("POST", "/hosts", { link });
			return [res.status, ((await res.json()) as { message: string }).message];
		};
		expect([await said(`${other.origin}/pair#used`), await said(`${pl.url}/pair#good`), await said("ftp://desk/pair#good")]).toEqual([
			[400, "That computer refused the link. It may be used or too old: make a new one there."],
			[400, "That link is for this computer."],
			[400, "That isn't a pairing link."],
		]);
		expect(await pl.api<PairedHost[]>("/hosts")).toEqual([]);
	});

	it("replaces its pairing when paired again, under a new epoch", async () => {
		const again = await pair();
		expect([again.id, again.epoch === host.epoch]).toEqual([host.id, false]);
		expect((await pl.api<PairedHost[]>("/hosts")).map((h) => h.epoch)).toEqual([again.epoch]);
	});
});

describe("a request to a paired computer", () => {
	it("carries that computer's key and the page's body, never the page's own cookie", async () => {
		const res = await pl.fetchAs("POST", `/hosts/${host.id}/threads`, { text: "hello" });
		expect([res.status, await res.json()]).toEqual([200, { got: '{"text":"hello"}' }]);
		const [at] = other.arrived.filter((a) => a.url === "/api/threads");
		const key = at?.headers.authorization?.replace("Bearer ", "") ?? "";
		expect([other.keys.has(key), at?.headers[DEVICE_KEY_HEADER]]).toEqual([true, `own-${key}`]);
		expect([at?.headers.cookie, at?.headers.origin, at?.headers.forwarded]).toEqual([undefined, undefined, "for=_paired"]);
	});

	it("answers without that computer's cookie or page policy, and with its stream cursor", async () => {
		const res = await pl.fetchRaw(`/hosts/${host.id}/threads/t1?limit=2`);
		expect(passed()).toEqual(["GET /api/threads/t1?limit=2"]);
		expect([
			res.headers.getSetCookie(),
			res.headers.get("content-security-policy"),
			res.headers.get("x-content-type-options"),
			res.headers.get("x-pl-live-cursor"),
		]).toEqual([[], "default-src 'none'; style-src 'unsafe-inline'; sandbox", "nosniff", "o.7"]);
	});

	it("can't be pointed at another address or out of that computer's API", async () => {
		const at = `/api/hosts/${host.id}`;
		expect([
			await rawStatus(`${at}//evil.example/threads`),
			await rawStatus(`${at}/../../../health`),
			await rawStatus(`${at}/%2e%2e/%2e%2e/health`),
			await rawStatus(`/api/hosts/${encodeURIComponent("http://evil.example")}/threads/t1`),
		]).toEqual([404, 404, 404, 404]);
		expect(other.arrived).toEqual([]);
	});

	it("doesn't follow that computer elsewhere", async () => {
		const res = await pl.fetchRaw(`/hosts/${host.id}/threads/moved`);
		expect([res.status, ((await res.json()) as { data: unknown }).data, trapped]).toEqual([412, { hostState: "different" }, 0]);
	});

	it("from a device that may only view here can't start work there", async () => {
		const device = await deviceOf([READ_SCOPE]);
		const ask = (method: string, path: string) =>
			fetch(`${pl.url}/api/hosts/${host.id}${path}`, { method, headers: { ...device, origin: pl.url } });
		expect([(await ask("GET", "/threads/t1")).status, (await ask("POST", "/threads")).status]).toEqual([200, 403]);
		expect(passed()).toEqual(["GET /api/threads/t1"]);
	});

	it("that starts work there is refused without this device's own key, and never reaches it", async () => {
		const { cookie } = await deviceOf(WORK);
		const res = await fetch(`${pl.url}/api/hosts/${host.id}/threads`, { method: "POST", headers: { cookie, origin: pl.url } });
		expect([res.status, ((await res.json()) as { data?: unknown }).data]).toEqual([403, { reason: "device-key" }]);
		expect(other.arrived).toEqual([]);
	});

	it("that is the owner's to make is refused here, even to this computer's owner", async () => {
		const res = await pl.fetchAs("PUT", `/hosts/${host.id}/previews/paired-hosts`, { on: false });
		expect([res.status, ((await res.json()) as { message: string }).message]).toEqual([403, "Do this on that computer itself."]);
		expect(passed()).toEqual([]);
	});
});

describe("a paired computer that can't be used", () => {
	const ask = async () => {
		const res = await pl.fetchRaw(`/hosts/${host.id}/threads/t1`);
		return [res.status, ((await res.json()) as { data?: unknown }).data];
	};

	it("that revoked this one is named so, and the page isn't told to sign in here", async () => {
		await ask();
		other.keys.clear();
		expect(await ask()).toEqual([412, { hostState: "revoked" }]);
		expect((await pl.api<PairedHost[]>("/hosts"))[0]?.state).toBe("revoked");
	});

	it("whose address now answers as another PrismaLens is never sent the key", async () => {
		const mine = other.id;
		other.id = randomUUID();
		try {
			expect((await pl.api<PairedHost>(`/hosts/${host.id}`)).state).toBe("different");
			expect(await ask()).toEqual([412, { hostState: "different" }]);
			expect(other.arrived.map((a) => [a.url, a.headers.authorization])).toEqual([
				["/api/instance", undefined],
				["/api/instance", undefined],
			]);
		} finally {
			other.id = mine;
		}
	});

	it("that lets this one only view is shown so once asked", async () => {
		other.scopes = VIEW;
		expect((await pl.api<PairedHost>(`/hosts/${host.id}`)).canStartRuns).toBe(false);
	});
});

/** Reads an event stream's data until it ends; `ended` settles when it does. */
function reading(res: Response) {
	const frames: Record<string, unknown>[] = [];
	const ended = (async () => {
		let text = "";
		for await (const part of (res.body as ReadableStream<Uint8Array>).pipeThrough(new TextDecoderStream() as TransformStream<Uint8Array, string>)) {
			text += part;
			const blocks = text.split("\n\n");
			text = blocks.pop() ?? "";
			for (const b of blocks) {
				const data = b.match(/^data: (.*)$/m)?.[1];
				if (data) frames.push(JSON.parse(data));
			}
		}
	})().catch(() => undefined);
	return { frames, ended };
}

describe("the shared change stream", () => {
	it("says how each computer is and what changed there and here, in one connection", async () => {
		const left = new AbortController();
		const { frames } = reading(await pl.fetchRaw("/hosts/changes", left.signal));
		const of = (id: string) => (frames as unknown as HostFrame[]).filter((f) => f.host === id);
		await eventually(async () => of(host.id), (f) => f.length === 1, "the other computer is up", 10_000);
		expect(of(host.id)).toEqual([{ host: host.id, epoch: host.epoch, state: "ready", cursor: "o.1" }]);
		const change = { cursor: "o.2", topics: ["threads"], scope: ["t9"] };
		for (const s of other.streams) s.write(`event: message\ndata: ${JSON.stringify(change)}\n\n`);
		await pl.api(`/hosts/${host.id}`, { method: "PATCH", body: { name: "Desk 2" } });
		// A rename may share its frame with another change made here in the same moment.
		const homeTopics = () => of("home").flatMap((f) => ("change" in f && "topics" in f.change ? f.change.topics : []));
		await eventually(async () => [of(host.id).length > 1, homeTopics().includes("hosts")], ([there, here]) => there === true && here === true, "both changed", 10_000);
		expect(of(host.id)[1]).toEqual({ host: host.id, epoch: host.epoch, change });
		expect(homeTopics()).toContain("hosts");
		left.abort();
	});
});

describe("ending a pairing", () => {
	it.each([
		["removing the computer", () => pl.fetchAs("DELETE", `/hosts/${host.id}`, undefined)],
		["turning the preview off", () => preview(false)],
	])("by %s ends what is open to it and refuses the next request", async (_, end) => {
		const open = reading(await pl.fetchRaw(`/hosts/${host.id}/threads/t1/stream`));
		await eventually(async () => open.frames.length, (n) => n === 1, "the stream is open", 10_000);
		await end();
		await open.ended;
		await eventually(async () => other.streams.size, (n) => n === 0, "the other computer sees it close", 10_000);
		other.arrived.length = 0;
		expect((await pl.fetchRaw(`/hosts/${host.id}/threads/t1`)).status).toBe(404);
		expect(other.arrived).toEqual([]);
	});
});
