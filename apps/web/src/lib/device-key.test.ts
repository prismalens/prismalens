// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_KEY_HEADER as SENT_HEADER } from "./device-key-item";

type Keys = typeof import("./device-key");

const refused = () =>
	Response.json({ data: { reason: "device-key" } }, { status: 403 });

/** Each test is its own page, so none reads a key another kept. */
let page: Keys;

/** What the page sent: the path, the method, the key and the body. */
let sent: [string, string, string | null, string][];

beforeEach(async () => {
	vi.resetModules();
	page = await import("./device-key");
	sent = [];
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
		return key ? new Response("done") : refused();
	});
});
afterEach(() => vi.unstubAllGlobals());

const save = () =>
	page.hostFetch("/api/drafts/a", { method: "PUT", body: "words" });

describe("hostFetch", () => {
	it("sends the header the contracts name", () => {
		expect(SENT_HEADER).toBe(DEVICE_KEY_HEADER);
	});

	it("keeps a request's own headers and body beside the key", async () => {
		page.storeDeviceKey("k2");
		const url = "http://localhost/api/threads";
		const headers = { "content-type": "text/x-own" };
		const own = new Request(url, { method: "POST", body: "hello", headers });
		const started = vi.fn(async (_to: Request, _init: RequestInit) => new Response("done"));
		vi.stubGlobal("fetch", started);
		await page.hostFetch(own);
		const [to, init] = started.mock.calls[0] as [Request, RequestInit];
		expect(to).toBe(own);
		expect([...(init.headers as Headers)]).toEqual([
			["content-type", "text/x-own"],
			[DEVICE_KEY_HEADER, "k2"],
		]);
	});

	it("sends the stored key with the first request", async () => {
		page.storeDeviceKey("k1");
		expect(await (await save()).text()).toBe("done");
		expect(sent).toEqual([["/api/drafts/a", "PUT", "k1", "words"]]);
	});

	it("starts the request before it returns, so a page that is leaving still sends it", () => {
		const started = vi.fn(async () => new Response("done"));
		vi.stubGlobal("fetch", started);
		void save();
		expect(started).toHaveBeenCalledTimes(1);
	});

	it("sends a request once and answers with the refusal when it holds no key", async () => {
		const res = await save();
		expect([res.status, await res.json()]).toEqual([
			403,
			{ data: { reason: "device-key" } },
		]);
		expect(sent).toEqual([["/api/drafts/a", "PUT", null, "words"]]);
	});
});

describe("the key a page holds", () => {
	it("is the one stored last, also after a reload", async () => {
		page.storeDeviceKey("old");
		page.storeDeviceKey("mine");
		vi.resetModules();
		const reloaded = await import("./device-key");
		expect(reloaded.deviceKey()).toBe("mine");
	});

	it("lasts as long as the page where the browser refuses storage", () => {
		const no = () => {
			throw new DOMException("denied", "SecurityError");
		};
		vi.stubGlobal("localStorage", { getItem: no, setItem: no });
		page.storeDeviceKey("k3");
		expect(page.deviceKey()).toBe("k3");
	});
});
