// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { titleModelOf } from "./settings-values.js";

const small = [
	{ id: "test/large", name: "Large" },
	{ id: "test/mini", name: "Mini" },
	{ id: "test/marked", name: "Marked", naming: true },
];

describe("titleModelOf", () => {
	it("names the marked model the agent itself listed, before a small-sounding one", () => {
		expect(titleModelOf({ source: "harness", entries: small })).toBe("test/marked");
	});

	it("names none from the bundled catalogue, which proves nothing is offered", () => {
		expect(titleModelOf({ source: "catalogue", entries: small })).toBeNull();
	});

	it("names none when the agent listed no models", () => {
		expect(titleModelOf({ source: "harness", entries: [] })).toBeNull();
	});

	it("names none from a list a config edit made stale", () => {
		expect(titleModelOf({ source: "harness", state: "stale", entries: small })).toBeNull();
	});

	it("names the smallest listed model when none is marked", () => {
		expect(titleModelOf({ source: "harness", entries: small.slice(0, 2) })).toBe("test/mini");
	});

	it("names none when no listed model is marked or small", () => {
		expect(titleModelOf({ source: "harness", entries: small.slice(0, 1) })).toBeNull();
	});
});
