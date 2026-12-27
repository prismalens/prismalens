// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { deviceKeyFor, deviceKeyMatches } from "./device-key.js";
import { terminalKeyFor } from "./terminal-key.js";

const SECRET = "a".repeat(64);

describe("a device's key", () => {
	it("matches the device and secret it was made for, and nothing else", () => {
		const key = deviceKeyFor("dev-1", SECRET);
		expect(deviceKeyMatches(key, "dev-1", SECRET)).toBe(true);
		expect(deviceKeyMatches(key, "dev-2", SECRET)).toBe(false);
		expect(deviceKeyMatches(key, "dev-1", "b".repeat(64))).toBe(false);
		expect(deviceKeyMatches(`${key}x`, "dev-1", SECRET)).toBe(false);
		expect(deviceKeyMatches("", "dev-1", SECRET)).toBe(false);
		expect(deviceKeyMatches(undefined, "dev-1", SECRET)).toBe(false);
	});

	it("is not the same device's terminal key", () => {
		expect(
			deviceKeyMatches(terminalKeyFor("dev-1", SECRET), "dev-1", SECRET),
		).toBe(false);
	});

	it("is never made without the secret", () => {
		expect(() => deviceKeyFor("dev-1", "")).toThrow(
			"A device's key needs the auth secret.",
		);
	});
});
