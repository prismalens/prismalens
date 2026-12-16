// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { mcpReplyJson } from "../../../../scripts/fakes/fake-acp-agent.mjs";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 136 ms; 3x, rounded up to the second, at least 5 s (#1154)

let am: FakeAlertmanager | undefined;
afterEach(async () => {
	await am?.close();
	am = undefined;
});

describe("the fake Alertmanager", () => {
	it("lists a fired alert, keeps its startsAt on refire, and drops it once cleared", async () => {
		am = await startFakeAlertmanager();
		const first = am.fire({
			labels: { alertname: "HighLatency" },
			startsAt: "2026-10-02T10:00:00.000Z",
		});
		am.fire({ labels: { alertname: "HighLatency" } });

		const listed = await (await fetch(`${am.url}/api/v2/alerts`)).json();
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			fingerprint: first.fingerprint,
			startsAt: "2026-10-02T10:00:00.000Z",
			status: { state: "active" },
		});

		am.clear(first.fingerprint);
		expect(await (await fetch(`${am.url}/api/v2/alerts`)).json()).toEqual([]);
	});

	it("reports an uptime an hour old until it restarts", async () => {
		am = await startFakeAlertmanager();
		const before = await (await fetch(`${am.url}/api/v2/status`)).json();
		expect(Date.now() - Date.parse(before.uptime)).toBeGreaterThan(59 * 60_000);

		am.restart();
		const after = await (await fetch(`${am.url}/api/v2/status`)).json();
		expect(Date.now() - Date.parse(after.uptime)).toBeLessThan(5_000);
	});
});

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
