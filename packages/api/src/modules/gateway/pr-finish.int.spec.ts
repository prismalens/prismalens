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
const HEAD = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";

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
		// At Full access, where the call runs without asking; level-rule.int.spec.ts holds the other levels.
		investigation: { count: async () => 0, findUnique: async () => ({ accessLevel: "full-access" }) },
	};
	return new GatewayService(prisma as never, http as never, moduleRef as never);
}
const names = async (g: GatewayService, token?: string) =>
	((await body(await g.serve(RUN, rpc("tools/list", {}, token)))).result.tools as { name: string }[]).map((t) => t.name);

describe("pl_pr_finish through the gateway", () => {
	it("is served whether or not the thread has a checkout that supports pull request creation", async () => {
		const on = gateway({ supportsPr: async () => true });
		const onEntry = await on.lease(RUN, "prismalens-abcdefgh23");
		expect(await names(on, onEntry?.token)).toContain("pl_pr_finish");
		const off = gateway({ supportsPr: async () => false });
		const offEntry = await off.lease(RUN, "prismalens-abcdefgh23");
		expect(await names(off, offEntry?.token)).toContain("pl_pr_finish");
	});

	it("passes the input, without an id, to finish with the run's id and answers its value", async () => {
		const finish = vi.fn(async () => ({ value: { state: "confirmed" } }));
		const g = gateway({ supportsPr: async () => true, finish });
		const entry = await g.lease(RUN, "prismalens-abcdefgh23");
		const args = { prId: PR, headSha: HEAD, account: "alice", baseRef: "main", method: "squash", action: "enable", confirmKey: KEY };
		const out = await body(await g.serve(RUN, rpc("tools/call", { name: "pl_pr_finish", arguments: args }, entry?.token)));
		expect(finish).toHaveBeenCalledWith(RUN, args);
		expect(resultValue(out.result.content[0].text)).toEqual({ state: "confirmed" });
	});

	const base = { prId: PR, headSha: HEAD, account: "alice", baseRef: "main", method: "squash", action: "merge", confirmKey: KEY };
	it.each([
		["an unknown action", { ...base, action: "close" }],
		["a missing confirmKey", { ...base, confirmKey: undefined }],
	])("refuses %s before finish runs", async (_name, args) => {
		const finish = vi.fn(async () => ({ value: { state: "confirmed" } }));
		const g = gateway({ supportsPr: async () => true, finish });
		const entry = await g.lease(RUN, "prismalens-abcdefgh23");
		const out = await body(await g.serve(RUN, rpc("tools/call", { name: "pl_pr_finish", arguments: args }, entry?.token)));
		expect(out.result.isError).toBe(true);
		expect(out.result.content[0].text).toContain("invalid_input");
		expect(finish).not.toHaveBeenCalled();
	});
});
