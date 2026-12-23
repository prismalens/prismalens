// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, onTestFinished } from "vitest";
import { startStubGateway } from "./stub-gateway.js";

it("counts the tools as listed only once a tools/list is answered", { timeout: 60_000 }, async () => {
	const stub = await startStubGateway({ harness: "opencode" });
	onTestFinished(() => stub.close());
	const send = async (method: string, token = stub.entry.token) => {
		const res = await fetch(stub.entry.url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
		});
		return { status: res.status, body: await res.text() };
	};

	await send("ping");
	expect(stub.entry.connected()).toBe(true);
	expect(stub.listed()).toBe(false);
	expect((await send("tools/list", "wrong")).status).toBe(401);
	expect(stub.listed()).toBe(false);

	const listed = await send("tools/list");
	expect(listed.status).toBe(200);
	expect(listed.body).toContain('"name":"pl_tools_search"');
	expect(stub.listed()).toBe(true);
});
