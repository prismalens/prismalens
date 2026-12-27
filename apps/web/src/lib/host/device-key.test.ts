// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceKey, hostFetch, storeDeviceKey } from "./device-key";

const refused = () =>
	Response.json({ data: { reason: "device-key" } }, { status: 403 });

/** Each test is its own host, so none reads a key another stored. */
let n = 0;
const nextHost = () => {
	const id = ++n;
	return { base: `/h${id}`, key: (name: string) => `${name}@h${id}` };
};
let host = nextHost();

/** What the page sent: the path, the method, the key and the body. */
let sent: [string, string, string | null, string][];
let answers: Record<string, () => Response>;

beforeEach(() => {
	host = nextHost();
	sent = [];
	answers = {};
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
	});
	vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
		const req = new Request(
			input instanceof Request ? input : `http://localhost${input}`,
			init,
		);
		const path = new URL(req.url).pathname;
		const key = req.headers.get(DEVICE_KEY_HEADER);
		sent.push([path, req.method, key, await req.text()]);
		if (path.endsWith("/pairing/key"))
			return answers.key?.() ?? new Response(null, { status: 403 });
		return key ? new Response("done") : refused();
	});
});
afterEach(() => vi.unstubAllGlobals());

const save = () =>
	hostFetch(host, `${host.base}/drafts/a`, { method: "PUT", body: "words" });

describe("hostFetch", () => {
	it("sends the stored key with the first request", async () => {
		storeDeviceKey(host, "k1");
		expect(await (await save()).text()).toBe("done");
		expect(sent).toEqual([[`${host.base}/drafts/a`, "PUT", "k1", "words"]]);
	});

	it("starts the request before it returns, so a page that is leaving still sends it", () => {
		const started = vi.fn(async () => new Response("done"));
		vi.stubGlobal("fetch", started);
		void save();
		expect(started).toHaveBeenCalledTimes(1);
	});

	it("asks for a missing key once for two requests, keeps it, and sends each again with its body", async () => {
		answers.key = () => Response.json({ deviceKey: "k2" });
		const url = `http://localhost${host.base}/threads`;
		const [a, b] = await Promise.all([
			save(),
			hostFetch(host, new Request(url, { method: "POST", body: "hello" })),
		]);
		expect([await a.text(), await b.text()]).toEqual(["done", "done"]);
		expect(sent.filter(([path]) => path.endsWith("/pairing/key"))).toHaveLength(
			1,
		);
		expect(sent.slice(-2)).toEqual([
			[`${host.base}/drafts/a`, "PUT", "k2", "words"],
			[`${host.base}/threads`, "POST", "k2", "hello"],
		]);
		expect(deviceKey(host)).toBe("k2");
	});

	it("answers with the refusal when the host gives no key", async () => {
		const res = await save();
		expect([res.status, await res.json()]).toEqual([
			403,
			{ data: { reason: "device-key" } },
		]);
		expect(deviceKey(host)).toBeUndefined();
	});

	it("asks for no key when the refusal is about something else", async () => {
		vi.stubGlobal("fetch", async (path: string) => {
			sent.push([path, "", null, ""]);
			return Response.json({ code: "FORBIDDEN" }, { status: 403 });
		});
		expect((await save()).status).toBe(403);
		expect(sent).toHaveLength(1);
	});
});

describe("the key a page holds", () => {
	it("is each host's own", () => {
		storeDeviceKey(host, "mine");
		expect(deviceKey(nextHost())).toBeUndefined();
	});

	it("lasts as long as the page where the browser refuses storage", () => {
		const no = () => {
			throw new DOMException("denied", "SecurityError");
		};
		vi.stubGlobal("localStorage", { getItem: no, setItem: no });
		storeDeviceKey(host, "k3");
		expect(deviceKey(host)).toBe("k3");
	});
});
