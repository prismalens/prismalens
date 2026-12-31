// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { SourceDraftSchema } from "./git-hosts.js";

const accepts = (over: { url?: string; token?: string }) =>
	SourceDraftSchema.safeParse({
		type: "git-host-token",
		url: over.url ?? "https://git.example:9090/",
		credential: { kind: "bearer", token: over.token ?? "t" },
	}).success;

describe("SourceDraftSchema", () => {
	it("refuses an address carrying user:pass@ (#848)", () => {
		expect(accepts({})).toBe(true);
		expect(accepts({ url: "https://user:sentinel@git.example" })).toBe(false);
		expect(accepts({ url: "https://sentinel@git.example" })).toBe(false);
		expect(accepts({ url: "https://:sentinel@git.example" })).toBe(false);
	});

	it("refuses a query string or fragment, which can carry a credential (#848)", () => {
		expect(accepts({ url: "https://git.example/?api_key=sentinel" })).toBe(false);
		expect(accepts({ url: "https://git.example?token=sentinel" })).toBe(false);
		expect(accepts({ url: "https://git.example/#sentinel" })).toBe(false);
		expect(accepts({ url: "https://git.example/?" })).toBe(false);
	});

	it("refuses a token that could smuggle a second header", () => {
		expect(accepts({ token: "a\r\nX-Evil: 1" })).toBe(false);
	});
});
