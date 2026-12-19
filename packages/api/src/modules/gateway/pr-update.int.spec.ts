// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resultValue } from "@prismalens/integrations/harness";
import { describe, expect, it, vi } from "vitest";
import { GatewayService } from "./gateway.service.js";
import { THREAD_WATCHES, type WatchesData } from "./tools/watches.js";

vi.setConfig({ testTimeout: 5_000 }); // 3x the slowest, at least 5 s (#1154)

const RUN = "11111111-1111-4111-8111-111111111111";
const PR = "2f1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e10";
const KEY = "3a1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e11";

let seq = 0;
const rpc = (method: string, params: Record<string, unknown>, token?: string) =>
	new Request(`http://gateway/api/mcp/runs/${RUN}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
	});
interface RpcBody {
	result: {
		isError?: boolean;
		content: { text: string }[];
		tools: { name: string }[];
	};
}
async function body(res: Response): Promise<RpcBody> {
	const text = await res.text();
	return JSON.parse(
		text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}"),
	);
}

function gateway(watches: Partial<WatchesData>) {
	const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ address: "::", family: "IPv6", port: 3001 }) }) } };
	const moduleRef = { get: (token: unknown) => (token === THREAD_WATCHES ? watches : null) };
	const prisma = {
		threadMessage: { count: async () => 0 },
		connection: { findMany: async () => [] },
		setting: { findUnique: async () => null },
		serviceRepository: { count: async () => 0 },
		investigation: { count: async () => 0, findUnique: async () => null },
	};
	return new GatewayService(prisma as never, http as never, moduleRef as never);
}
const names = async (g: GatewayService, token?: string) =>
	((await body(await g.serve(RUN, rpc("tools/list", {}, token)))).result.tools as { name: string }[]).map((t) => t.name);

const rerun = { action: "rerun", prId: PR, runId: "9001", confirmKey: KEY };
const reply = { action: "reply", prId: PR, threadId: "PRRT_1", account: "alice", body: "Fixed in the next push.", clientKey: "client-key-1" };
const resolve = { action: "resolve", prId: PR, threadId: "PRRT_1", account: "alice", resolved: true };

describe("pl_pr_update through the gateway", () => {
	it("is served whether or not the thread has a checkout that supports pull request creation", async () => {
		const on = gateway({ supportsPr: async () => true });
		const onEntry = await on.lease(RUN, "prismalens-abcdefgh23");
		expect(await names(on, onEntry?.token)).toContain("pl_pr_update");
		const off = gateway({ supportsPr: async () => false });
		const offEntry = await off.lease(RUN, "prismalens-abcdefgh23");
		expect(await names(off, offEntry?.token)).toContain("pl_pr_update");
	});

	it.each([
		["rerun", rerun],
		["reply", reply],
		["resolve", resolve],
	])("passes a %s change to updatePr with the run's id and answers its value", async (_name, change) => {
		const updatePr = vi.fn(async () => ({ value: { done: change.action } }));
		const g = gateway({ supportsPr: async () => true, updatePr });
		const entry = await g.lease(RUN, "prismalens-abcdefgh23");
		const out = await body(await g.serve(RUN, rpc("tools/call", { name: "pl_pr_update", arguments: { change } }, entry?.token)));
		expect(updatePr).toHaveBeenCalledExactlyOnceWith(RUN, change);
		expect(resultValue(out.result.content[0].text)).toEqual({ done: change.action });
	});

	it("answers a refusal from updatePr as an error carrying its message", async () => {
		const updatePr = vi.fn(async () => ({ error: "invalid_input" as const, message: "No saved account.", next: "Refresh the pull request and check the item." }));
		const g = gateway({ supportsPr: async () => true, updatePr });
		const entry = await g.lease(RUN, "prismalens-abcdefgh23");
		const out = await body(await g.serve(RUN, rpc("tools/call", { name: "pl_pr_update", arguments: { change: reply } }, entry?.token)));
		expect(out.result.isError).toBe(true);
		expect(out.result.content[0].text).toContain("invalid_input");
		expect(out.result.content[0].text).toContain("No saved account.");
	});

	it.each([
		["an unknown action", { ...rerun, action: "merge" }],
		["a missing change", undefined],
		["a rerun without confirmKey", { ...rerun, confirmKey: undefined }],
		["a rerun with a confirmKey that is not a uuid", { ...rerun, confirmKey: "not-a-uuid" }],
		["a reply without an account", { ...reply, account: undefined }],
		["a reply with an empty body", { ...reply, body: "   " }],
		["a reply without a clientKey", { ...reply, clientKey: undefined }],
		["a resolve without resolved", { ...resolve, resolved: undefined }],
		["a resolve with a string resolved", { ...resolve, resolved: "yes" }],
	])("refuses %s before updatePr runs", async (_name, change) => {
		const updatePr = vi.fn(async () => ({ value: {} }));
		const g = gateway({ supportsPr: async () => true, updatePr });
		const entry = await g.lease(RUN, "prismalens-abcdefgh23");
		const args = change === undefined ? {} : { change };
		const out = await body(await g.serve(RUN, rpc("tools/call", { name: "pl_pr_update", arguments: args }, entry?.token)));
		expect(out.result.isError).toBe(true);
		expect(out.result.content[0].text).toContain("invalid_input");
		expect(updatePr).not.toHaveBeenCalled();
	});
});
