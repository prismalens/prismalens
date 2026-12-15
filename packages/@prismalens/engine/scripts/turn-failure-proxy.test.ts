// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { startTurnFailureProxy } from "./turn-failure-proxy.js";

it("R7 forwards ordinary requests and rejects the user tool result on every attempt", async () => {
	const forwarded: unknown[] = [];
	const upstream = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		forwarded.push([request.method, request.url, JSON.parse(body)]);
		response.end("upstream");
	});
	upstream.listen(0, "127.0.0.1");
	await once(upstream, "listening");
	try {
		const address = upstream.address();
		if (!address || typeof address === "string") throw new Error("No loopback address");
		const proxy = await startTurnFailureProxy(`http://127.0.0.1:${address.port}`);
		try {
			const post = (messages: unknown[], path = "/v1/messages") =>
				fetch(proxy.url + path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ messages }),
				});
			const first = [{ role: "user", content: "Show the tool_result" }];
			const result = [{ type: "tool_result", tool_use_id: "t", content: "ok" }];
			const next = [
				...first,
				{ role: "assistant", content: [{ type: "tool_use", id: "t", name: "ls", input: {} }] },
				{ role: "user", content: result },
			];
			expect(await (await post(first)).text()).toBe("upstream");
			expect(await (await post(next, "/v1/messages/count_tokens")).text()).toBe("upstream");
			expect(proxy.failed()).toBe(false);

			const failure = async () => {
				const response = await post(next);
				return [response.status, (await response.json()).error.message];
			};
			expect(await failure()).toEqual([400, "R7-TURN-FAILED"]);
			expect(proxy.failed()).toBe(true);
			expect(await failure()).toEqual([400, "R7-TURN-FAILED"]);
			expect(await (await post(first)).text()).toBe("upstream");
			expect(forwarded).toEqual([
				["POST", "/v1/messages", { messages: first }],
				["POST", "/v1/messages/count_tokens", { messages: next }],
				["POST", "/v1/messages", { messages: first }],
			]);
		} finally {
			await proxy.close();
		}
	} finally {
		upstream.close();
		await once(upstream, "close");
	}
});

it("aborts the downstream response when upstream fails after the first bytes", async () => {
	const upstream = createServer();
	upstream.listen(0, "127.0.0.1");
	await once(upstream, "listening");
	try {
		const address = upstream.address();
		if (!address || typeof address === "string") throw new Error("No loopback address");
		const proxy = await startTurnFailureProxy(`http://127.0.0.1:${address.port}`);
		const controller = new AbortController();
		try {
			const request = once(upstream, "request");
			const downstream = fetch(proxy.url, { signal: controller.signal });
			const [, response] = await request;
			response.write("partial");
			const received = await downstream;
			expect(received.status).toBe(200);
			if (!received.body) throw new Error("Missing response body");
			const reader = received.body.getReader();
			expect(await reader.read()).toEqual({ done: false, value: new TextEncoder().encode("partial") });
			response.destroy();
			await expect(reader.read()).rejects.toThrow("terminated");
			expect(proxy.failed()).toBe(false);
		} finally {
			controller.abort();
			await proxy.close();
		}
	} finally {
		upstream.close();
		await once(upstream, "close");
	}
});
