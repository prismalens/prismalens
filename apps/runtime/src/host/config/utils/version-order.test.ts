// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	compareVersions,
	isNewer,
	isNightlyVersion,
	isOlder,
	isReleaseVersion,
	parseVersion,
} from "./version-order.js";

// The vectors every comparator runs (#1239).
const VECTORS = JSON.parse(
	readFileSync(
		new URL(
			"../../../../../../scripts/install/version-order.json",
			import.meta.url,
		),
		"utf8",
	),
) as { a: string; b: string; order: -1 | 0 | 1 }[];

/** -1, 0 or 1; null stays null, so a refused pair never passes as equal. */
const sign = (n: number | null) =>
	n === null ? null : n > 0 ? 1 : n < 0 ? -1 : 0;

describe("compareVersions (#1239)", () => {
	it("has every vector the spec names", () => {
		expect(VECTORS).toHaveLength(9);
	});

	it.each(VECTORS)(
		"orders $a against $b as $order, and isNewer and isOlder agree",
		({ a, b, order }) => {
			expect(sign(compareVersions(a, b))).toBe(order);
			expect(sign(compareVersions(b, a))).toBe(order === 0 ? 0 : -order);
			expect(isNewer(a, b)).toBe(order === 1);
			expect(isOlder(a, b)).toBe(order === -1);
		},
	);

	it.each(["0.09.1", "0.9.1-nightly.20990101.01", "0.9.1-rc.1", "vv0.9.0"])(
		"is null, neither newer nor older, against %s",
		(bad) => {
			expect(compareVersions(bad, "0.9.0")).toBe(null);
			expect(compareVersions("0.9.0", bad)).toBe(null);
			expect(isNewer(bad, "0.1.0")).toBe(false);
			expect(isOlder(bad, "9.0.0")).toBe(false);
		},
	);
});

describe("the one version grammar (#1239)", () => {
	it.each([
		"0.09.1",
		"00.9.1",
		"0.9.01",
		"0.9.1-nightly.20990101.01",
		"0.9.1-nightly.19990101.1",
		"0.9.1-nightly.2099011.1",
		"0.9.1-nightly.20990101",
		"0.9.1-rc.1",
		"0.9.1+build.1",
		"0.9",
		"vv0.9.0",
		"V0.9.0",
		" 0.9.0",
		"",
	])("parseVersion refuses %j", (input) => {
		expect(parseVersion(input)).toBe(null);
		expect(isReleaseVersion(input)).toBe(false);
	});

	it.each([
		["0.9.0", "0.9.0"],
		["v0.9.0", "0.9.0"],
		["10.20.30", "10.20.30"],
		["v0.9.1-nightly.20990101.0", "0.9.1-nightly.20990101.0"],
		["0.9.1-nightly.20990101.10", "0.9.1-nightly.20990101.10"],
	])("parseVersion reads %s as %s", (input, version) => {
		expect(parseVersion(input)).toBe(version);
	});

	it("isReleaseVersion is for a version written without its v", () => {
		expect(isReleaseVersion("0.9.0")).toBe(true);
		expect(isReleaseVersion("0.9.1-nightly.20990101.1")).toBe(true);
		expect(isReleaseVersion("v0.9.0")).toBe(false);
	});

	it("isNightlyVersion is true for a nightly of the grammar only", () => {
		expect(isNightlyVersion("0.9.1-nightly.20990101.1")).toBe(true);
		expect(isNightlyVersion("0.9.1")).toBe(false);
		expect(isNightlyVersion("0.9.1-rc.1")).toBe(false);
		expect(isNightlyVersion("0.9.1-nightly.20990101.01")).toBe(false);
	});
});
