// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { browserWrites, writes } from "./throttle.js";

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

	it("counts one IPv6 network as one client, and an IPv4 address in either spelling as itself", () => {
		const from = (ip: string) =>
			writes({ method: "POST", path: "/api/x", ip } as unknown as Request, "short");
		expect(from("2001:db8:1:2::1")).toBe(from("2001:db8:1:2:ffff::9"));
		expect(from("2001:db8:1:2::1")).not.toBe(from("2001:db8:1:3::1"));
		expect(from("::ffff:10.0.0.7")).toBe("POST /api/x 10.0.0.7");
	});
});
