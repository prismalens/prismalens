// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHandlers } from "../../../test/support/run-handlers.js";
import { agentWrites, browserWrites, throttle, writes } from "./throttle.js";

const req = (method: string, path: string) => ({ method, path, ip: "127.0.0.1" }) as unknown as Request;

describe("what counts against the write limit", () => {
	it("skips reads", () => {
		expect([
			writes(req("GET", "/api/settings/harnesses"), "short"),
			writes(req("HEAD", "/api/setup/status"), "short"),
		]).toEqual([null, null]);
	});

	it("keys writes by method and path, not by contract", () => {
		expect([
			writes(req("POST", "/api/settings/harnesses/opencode/check"), "short"),
			writes(req("PATCH", "/api/settings/harness"), "short"),
		]).toEqual([
			"POST /api/settings/harnesses/opencode/check 127.0.0.1",
			"PATCH /api/settings/harness 127.0.0.1",
		]);
	});

	it("leaves out input to a browser tab and counts the browser's other writes", () => {
		expect([
			browserWrites(req("POST", "/api/threads/a/browser/b/input"), "short"),
			browserWrites(req("POST", "/api/threads/a/browser/b/close"), "short"),
		]).toEqual([null, "POST /api/threads/a/browser/b/close 127.0.0.1"]);
	});

	it("leaves out the agents' reads that are sent as POST and counts their writes", () => {
		const counted = (path: string) => agentWrites(req("POST", path), "short");
		expect([
			counted("/api/agents/managed/program"),
			counted("/api/agents/managed/status"),
			counted("/api/agents/updates/list"),
			counted("/API/Agents/Managed/Status/"),
			counted("/api/agents/managed/install"),
			counted("/api/agents/updates/apply"),
		]).toEqual([
			null,
			null,
			null,
			null,
			"POST /api/agents/managed/install 127.0.0.1",
			"POST /api/agents/updates/apply 127.0.0.1",
		]);
	});

	it("counts one IPv6 network as one client, and an IPv4 address in either spelling as itself", () => {
		const from = (ip: string) =>
			writes({ method: "POST", path: "/api/x", ip } as unknown as Request, "short");
		expect(from("2001:db8:1:2::1")).toBe(from("2001:db8:1:2:ffff::9"));
		expect(from("2001:db8:1:2::1")).not.toBe(from("2001:db8:1:3::1"));
		expect(from("10.0.0.7")).toBe("POST /api/x 10.0.0.7");
		expect(from("::ffff:10.0.0.7")).toBe("POST /api/x 10.0.0.7");
	});
});

describe("the headers a counted request gets", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	/** Sends one write; the status is 200 when nothing refused it. */
	const sender = () => {
		const limit = throttle(writes);
		return async () => {
			const headers: Record<string, unknown> = {};
			const status = await runHandlers(limit, req("POST", "/api/x"), (name, value) => {
				headers[name] = value;
			}).then(
				() => 200,
				(e: { status: number }) => e.status,
			);
			return { status, headers };
		};
	};

	it("name each window's limit, what is left of it and when it ends", async () => {
		expect(await sender()()).toEqual({
			status: 200,
			headers: {
				"X-RateLimit-Limit-short": 10,
				"X-RateLimit-Remaining-short": 9,
				"X-RateLimit-Reset-short": 1,
				"X-RateLimit-Limit-medium": 60,
				"X-RateLimit-Remaining-medium": 59,
				"X-RateLimit-Reset-medium": 60,
			},
		});
	});

	it("say how long is left of the window that refused, and the next window takes writes again", async () => {
		const send = sender();
		for (let batch = 0; batch < 6; batch++) {
			await Promise.all(Array.from({ length: 10 }, send));
			await vi.advanceTimersByTimeAsync(2_000);
		}
		const refused = await send();
		await vi.advanceTimersByTimeAsync(48_000);

		expect([refused.status, refused.headers["Retry-After-medium"]]).toEqual([429, 48]);
		expect((await send()).status).toBe(200);
	});
});
