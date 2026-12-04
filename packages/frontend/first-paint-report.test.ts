// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { NOT_AT_FIRST_PAINT, notAtFirstPaint } from "./first-paint-report";

const REASON =
	"a code-host provider, which only Settings → Sources and Add project render";

describe("notAtFirstPaint", () => {
	it("defines the code-host provider rule", () => {
		expect(Object.keys(NOT_AT_FIRST_PAINT)).toEqual([REASON]);
	});

	it("matches code-host sources, barrels and entry points with forward or back slashes", () => {
		const forbidden = [
			"packages/@prismalens/providers/src/code-host/github/github.provider.ts",
			"packages/@prismalens/providers/dist/code-host/gitlab/gitlab.provider.js",
			"packages/@prismalens/providers/src/code-hosts.ts",
			"packages/@prismalens/providers/dist/code-hosts.js",
			"packages/@prismalens/providers/src/registry.code-host.gen.ts",
			"packages/@prismalens/providers/dist/registry.code-host.gen.js",
			"C:\\repo\\packages\\@prismalens\\providers\\dist\\code-host\\bitbucket\\bitbucket.provider.js",
			"C:\\repo\\packages\\@prismalens\\providers\\src\\code-hosts.ts",
			"C:\\repo\\packages\\@prismalens\\providers\\dist\\registry.code-host.gen.js",
		];
		expect(notAtFirstPaint(forbidden)).toEqual(
			[...forbidden].sort().map((id) => `${id}: ${REASON}`),
		);
	});

	it("allows agent modules and agent barrels", () => {
		expect(
			notAtFirstPaint([
				"packages/@prismalens/providers/src/agents.ts",
				"packages/@prismalens/providers/dist/agents.js",
				"packages/@prismalens/providers/src/registry.agent.gen.ts",
				"packages/@prismalens/providers/dist/registry.agent.gen.js",
				"C:\\repo\\packages\\@prismalens\\providers\\dist\\agents.js",
				"C:\\repo\\packages\\@prismalens\\providers\\dist\\registry.agent.gen.js",
			]),
		).toEqual([]);
	});

	it("deduplicates repeated module ids and returns sorted entries", () => {
		const b = "packages/@prismalens/providers/dist/registry.code-host.gen.js";
		const a = "packages/@prismalens/providers/dist/code-hosts.js";
		expect(notAtFirstPaint([b, a, b])).toEqual([
			`${a}: ${REASON}`,
			`${b}: ${REASON}`,
		]);
		expect(notAtFirstPaint([])).toEqual([]);
	});
});
