// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
let cookie = "";

beforeAll(async () => {
	await pl.boot();
	cookie = (pl as unknown as { cookie: string }).cookie;
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

interface Ask {
	method?: string;
	body?: string;
	type?: string;
	signedOut?: boolean;
}

const send = (path: string, ask: Ask = {}) =>
	fetch(`${pl.url}${path}`, {
		method: ask.method ?? "GET",
		headers: {
			origin: pl.url,
			"content-type": ask.type ?? "application/json",
			...(ask.signedOut ? {} : { cookie }),
		},
		...(ask.body === undefined ? {} : { body: ask.body }),
	});

const answer = async (res: Response) => {
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : "" };
};

/** What a client reads from the server itself, before any feature answers. */
describe("The server's own answers", () => {
	it("Given a path no route has, When it is asked for, Then the answer is a 404 naming it", async () => {
		expect(await answer(await send("/api/no-such-route"))).toEqual({
			status: 404,
			body: {
				message: "Cannot GET /api/no-such-route",
				error: "Not Found",
				statusCode: 404,
			},
		});
	});

	it("Given a route's path, When another method is used, Then the answer is a 404 naming both", async () => {
		expect(
			await answer(await send("/api/threads/feed", { method: "DELETE" })),
		).toEqual({
			status: 404,
			body: {
				message: "Cannot DELETE /api/threads/feed",
				error: "Not Found",
				statusCode: 404,
			},
		});
	});

	it("Given no sign-in, When a route is asked for, Then the answer is a 401", async () => {
		expect(
			await answer(await send("/api/threads/feed", { signedOut: true })),
		).toEqual({
			status: 401,
			body: {
				message: "Authentication required",
				error: "Unauthorized",
				statusCode: 401,
			},
		});
	});

	it("Given a thread id that is not a UUID, When its stream is opened, Then the answer is a 400", async () => {
		expect(await answer(await send("/api/threads/not-a-uuid/stream"))).toEqual({
			status: 400,
			body: {
				message: "Validation failed (uuid is expected)",
				error: "Bad Request",
				statusCode: 400,
			},
		});
	});

	it("Given a body that is not JSON, When a thread is started, Then the answer is a 400 and no thread is added", async () => {
		const before = await (await pl.prisma()).thread.count();
		const { status, body } = await answer(
			await send("/api/threads", { method: "POST", body: "{not json" }),
		);
		expect({ status, code: body.code }).toEqual({
			status: 400,
			code: "BAD_REQUEST",
		});
		expect(await (await pl.prisma()).thread.count()).toBe(before);
	});

	it("Given an unknown thread, When it is read, Then the answer is the contract's own 404", async () => {
		const { status, body } = await answer(
			await send(`/api/threads/${randomUUID()}/context`),
		);
		expect({ status, body }).toEqual({
			status: 404,
			body: {
				defined: false,
				code: "NOT_FOUND",
				status: 404,
				message: "Thread not found",
			},
		});
	});

	it("Given another spelling of a path, When it is asked for, Then the same route answers and still asks for a sign-in", async () => {
		const spelt = ["/api/threads/feed/", "/API/Threads/Feed"];
		const signedIn = await Promise.all(spelt.map((p) => send(p)));
		expect(signedIn.map((r) => r.status)).toEqual([200, 200]);
		const signedOut = await Promise.all(
			spelt.map((p) => send(p, { signedOut: true })),
		);
		expect(signedOut.map((r) => r.status)).toEqual([401, 401]);
	});

	it("Given a route that answers GET, When only its headers are asked for, Then they come without a body", async () => {
		const res = await send("/api/threads/feed", { method: "HEAD" });
		expect({ status: res.status, body: await res.text() }).toEqual({
			status: 200,
			body: "",
		});
	});

	it("Given a health probe, When it is sent signed out, Then it is answered outside the API's prefix only", async () => {
		expect(
			await answer(await send("/health/live", { signedOut: true })),
		).toEqual({ status: 200, body: { live: true } });
		expect(
			await answer(await send("/health/ready", { signedOut: true })),
		).toEqual({ status: 200, body: { ready: true } });
		expect(
			(await send("/api/health/live", { signedOut: true })).status,
		).toBe(404);
	});

	it("Given an image nobody stored, When it is asked for, Then the answer is an empty 404", async () => {
		expect(await answer(await send("/api/images/nothing"))).toEqual({
			status: 404,
			body: "",
		});
	});

	it("Given a run's gateway token, When it is used, Then it opens that run's gateway and nothing else", async () => {
		const runId = randomUUID();
		const lease = await (await pl.gateway()).lease(runId, "prismalens-preview", undefined, {
			subject: "none",
		});
		if (!lease) throw new Error("no gateway lease");
		const rpc = (url: string, token: string) =>
			fetch(url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-protocol-version": "2025-06-18",
					authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
			});

		const own = await rpc(lease.url, lease.token);
		const other = await rpc(lease.url.replace(runId, randomUUID()), lease.token);
		const device = await rpc(lease.url, decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1)));

		expect(own.status).toBe(200);
		const refusal = async (res: Response) => ({
			challenge: res.headers.get("www-authenticate"),
			...(await answer(res)),
		});
		const unauthorized = {
			challenge: "Bearer",
			status: 401,
			body: { error: "unauthorized" },
		};
		expect([await refusal(other), await refusal(device)]).toEqual([
			unauthorized,
			unauthorized,
		]);
		expect(
			await answer(
				await fetch(`${pl.url}/api/threads/feed`, {
					headers: { authorization: `Bearer ${lease.token}` },
				}),
			),
		).toEqual({
			status: 401,
			body: { message: "Authentication required", error: "Unauthorized", statusCode: 401 },
		});
	});

	it("Given ten writes to one route in a second, When the eleventh comes, Then it is refused with the wait, and another route still answers", async () => {
		const link = () =>
			send("/api/pairing/redeem", {
				method: "POST",
				body: JSON.stringify({ token: "none" }),
				signedOut: true,
			});
		// The app's own sign-in used this route, so its one-second window is let run out first.
		await new Promise((done) => setTimeout(done, 1_100));
		const all = await Promise.all(Array.from({ length: 11 }, link));
		const refused = all.filter((r) => r.status === 429);
		expect(all.filter((r) => r.status === 400)).toHaveLength(10);
		expect(refused).toHaveLength(1);
		expect(refused[0]?.headers.get("retry-after-short")).toBe("1");
		expect(await refused[0]?.json()).toEqual({
			statusCode: 429,
			message: "ThrottlerException: Too Many Requests",
		});
		expect((await send("/api/threads/feed")).status).toBe(200);
	});

	it("Given 70 changes sent at once to one route, When the server answers, Then none is refused for coming too fast", async () => {
		const all = await Promise.all(
			Array.from({ length: 70 }, () =>
				send("/api/settings/harness", {
					method: "PATCH",
					body: JSON.stringify({ hiddenModels: { "claude-code": ["opus"] } }),
				}),
			),
		);

		expect(all.map((r) => r.status)).toEqual(Array(70).fill(200));
	});
});
