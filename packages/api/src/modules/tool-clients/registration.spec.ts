// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { isReturnAddress, kindOf, registrationOf } from "./registration.js";

const GOOD = "http://localhost:4000/callback";

describe("isReturnAddress", () => {
	it.each([
		"http://localhost/cb",
		"http://localhost:65535/cb",
		"http://127.0.0.1:5/cb",
		"http://[::1]:9/cb?x=1",
	])("takes %s", (address) => {
		expect(isReturnAddress(address)).toBe(true);
	});

	it.each([
		"https://localhost/cb",
		"http://example.com/cb",
		"http://localhost.example.com/cb",
		"http://127.0.0.2/cb",
		"http://user@localhost/cb",
		"http://user:pass@127.0.0.1/cb",
		"http://localhost/cb#part",
		"http://localhost/cb#",
		"http://localhost\\@example.com/cb",
		"app://callback",
		"",
		"localhost:4000",
		4000,
		null,
	])("refuses %j where a loopback address passes", (address) => {
		expect([isReturnAddress(GOOD), isReturnAddress(address)]).toEqual([true, false]);
	});
});

describe("registrationOf", () => {
	it("keeps the cleaned name and the loopback return addresses, and asks for no secret", () => {
		expect(
			registrationOf({
				client_name: "\u202eClaude\nCode",
				redirect_uris: [GOOD, "https://example.com/cb", "http://[::1]/cb"],
				token_endpoint_auth_method: "client_secret_basic",
				client_secret: "s",
				grant_types: ["client_credentials"],
			}),
		).toEqual({
			client_name: "Claude Code",
			redirect_uris: [GOOD, "http://[::1]/cb"],
			token_endpoint_auth_method: "none",
		});
	});

	it.each([
		["Claude Code (prismalens-threads)", "Claude Code"],
		["Claude Code (work)", "Claude Code (work)"],
		["(prismalens-threads) Claude Code", "(prismalens-threads) Claude Code"],
		["You", "Unnamed app"],
		[" yOU\u200b", "Unnamed app"],
		["\uff39\uff4f\uff55", "Unnamed app"],
		["PRISMALENS (prismalens-threads)", "Unnamed app"],
		["Youth", "Youth"],
	])("names an app that calls itself %j %j", (client_name, name) => {
		expect(registrationOf({ client_name, redirect_uris: [GOOD] })?.client_name).toBe(name);
	});

	it.each([
		["no loopback address", { client_name: "x", redirect_uris: ["https://example.com/cb"] }],
		["no address", { client_name: "x", redirect_uris: [] }],
		["no list", { client_name: "x" }],
		["no object", "x"],
		["nothing", null],
	])("gives null for %s, where one loopback address is enough", (_what, body) => {
		expect([registrationOf({ client_name: "x", redirect_uris: [GOOD] })?.redirect_uris, registrationOf(body)]).toEqual(
			[[GOOD], null],
		);
	});
});

describe("kindOf", () => {
	it.each([
		["Claude Code", "claude-code"],
		["Codex", "codex"],
	])("tells %s apart", (name, kind) => {
		expect(kindOf(name)).toBe(kind);
	});

	it("calls an app it does not know other, and still knows Codex", () => {
		expect([kindOf("Notes"), kindOf("Codex")]).toEqual(["other", "codex"]);
	});
});
