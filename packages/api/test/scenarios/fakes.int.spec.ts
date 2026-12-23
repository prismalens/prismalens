// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { mcpReplyJson } from "../../../../scripts/fakes/fake-acp-agent.mjs";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 136 ms; 3x, rounded up to the second, at least 5 s (#1154)

describe("the fake agent's MCP client (#1061)", () => {
	const result = '{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"opened"}]}}';
	const SSE = "text/event-stream";

	it("reads the last event of a stream whose first frame is a keepalive comment", () => {
		const body = `: keepalive\n\n: keepalive\n\nevent: message\ndata: ${result}\n\n`;
		expect(mcpReplyJson(body, SSE)).toBe(result);
	});

	it("reads the result after a progress event, not the first event", () => {
		const progress = '{"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}';
		const body = `event: message\ndata: ${progress}\n\nevent: message\ndata: ${result}\n\n`;
		expect(mcpReplyJson(body, SSE)).toBe(result);
	});

	it("returns a plain JSON body as it is", () => {
		expect(mcpReplyJson(result, "application/json")).toBe(result);
	});
});
