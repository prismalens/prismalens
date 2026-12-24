// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { AgentCompatSchema, rate, ratePair, readAgentCompat } from "./agent-compat.js";

const EMPTY_COMPAT = {
	schema: 1 as const,
	components: {},
};

describe("agent-compat rate()", () => {
	it("returns supported when component or version is unrated", () => {
		expect(rate(EMPTY_COMPAT, "claude-code", "2.1.346", "linux")).toEqual({
			rating: "supported",
		});

		const compat = {
			schema: 1 as const,
			components: {
				opencode: {
					ranges: [
						{
							range: ">=1.20.0 <1.21.0",
							rating: "broken" as const,
							note: "cancels runs",
							by: "nightly",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "opencode", "1.21.0", "linux")).toEqual({
			rating: "supported",
		});
	});

	it("returns broken with exact note when version matches a broken range", () => {
		const compat = {
			schema: 1 as const,
			components: {
				opencode: {
					ranges: [
						{
							range: ">=1.20.0 <1.21.0",
							rating: "broken" as const,
							note: "cancels runs",
							by: "nightly",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "opencode", "1.20.1", "linux")).toEqual({
			rating: "broken",
			note: "cancels runs",
		});
	});

	it("returns graceful with exact note and requires when matching range specifies them", () => {
		const compat = {
			schema: 1 as const,
			components: {
				"claude-code": {
					ranges: [
						{
							range: ">=2.1.300",
							rating: "graceful" as const,
							note: "tool output truncated",
							by: "nightly",
							requires: { "claude-agent-acp": ">=0.15.0" },
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "claude-code", "2.1.346", "darwin")).toEqual({
			rating: "graceful",
			note: "tool output truncated",
			requires: { "claude-agent-acp": ">=0.15.0" },
		});
	});

	it("uses the later of two overlapping ranges", () => {
		const compat = {
			schema: 1 as const,
			components: {
				codex: {
					ranges: [
						{
							range: ">=0.170.0 <0.180.0",
							rating: "broken" as const,
							note: "initial failure",
							by: "nightly",
						},
						{
							range: ">=0.172.0 <0.175.0",
							rating: "graceful" as const,
							note: "fixed in 0.172",
							by: "sumit",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "codex", "0.172.5", "linux")).toEqual({
			rating: "graceful",
			note: "fixed in 0.172",
		});
		expect(rate(compat, "codex", "0.176.0", "linux")).toEqual({
			rating: "broken",
			note: "initial failure",
		});
	});

	it("scopes ranges by os and returns supported on non-matching os", () => {
		const compat = {
			schema: 1 as const,
			components: {
				codex: {
					ranges: [
						{
							range: "=0.180.0",
							rating: "broken" as const,
							os: ["win32" as const],
							note: "windows spawn fails",
							by: "nightly",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "codex", "0.180.0", "linux")).toEqual({
			rating: "supported",
		});
		expect(rate(compat, "codex", "0.180.0", "win32")).toEqual({
			rating: "broken",
			note: "windows spawn fails",
		});
	});

	it("gives withdrawn precedence over matching ranges and preserves reason and use", () => {
		const compat = {
			schema: 1 as const,
			components: {
				opencode: {
					ranges: [
						{
							range: ">=1.20.0",
							rating: "supported" as const,
							note: "marked supported by range",
							by: "nightly",
						},
					],
					withdrawn: [
						{
							version: "1.20.1",
							reason: "corrupts session state",
							use: "1.19.6",
							by: "sumit",
						},
						{
							version: "1.20.2",
							reason: "hangs on exit",
							by: "nightly",
						},
					],
				},
			},
		};
		expect(rate(compat, "opencode", "1.20.1", "linux")).toEqual({
			rating: "broken",
			note: "corrupts session state",
			use: "1.19.6",
		});
		expect(rate(compat, "opencode", "1.20.2", "win32")).toEqual({
			rating: "broken",
			note: "hangs on exit",
		});
	});
});

describe("agent-compat Cursor zero-padded dates", () => {
	const VERSION = "2026.12.04";
	const cursor = (range: string) => ({
		schema: 1 as const,
		components: {
			cursor: {
				ranges: [
					{ range, rating: "broken" as const, note: "bad build", by: "nightly" },
				],
				withdrawn: [],
			},
		},
	});

	it("rates an installed Cursor build by the date in its published range", () => {
		expect(rate(cursor("=2026.12.04"), "cursor", "2026.12.04-bbb5732", "linux")).toEqual({
			rating: "broken", note: "bad build",
		});
	});

	it.each(["2026.12.10", "2026.09.04"])("distinguishes exact Cursor builds on %s", (date) => {
		const version = `${date}-bbb5732`;
		const rules = cursor(`=${version}`);
		expect(AgentCompatSchema.safeParse(rules).success).toBe(true);
		expect(rate(rules, "cursor", version, "linux")).toEqual({
			rating: "broken", note: "bad build",
		});
		expect(rate(rules, "cursor", `${date}-aaa1111`, "linux")).toEqual({ rating: "supported" });
	});

	it("keeps a broken range effective on a semver prerelease", () => {
		const compat = { schema: 1 as const, components: { opencode: cursor(">=1.20.0 <1.21.0").components.cursor } };
		expect(rate(compat, "opencode", "1.20.1-beta.1", "linux")).toEqual({
			rating: "broken", note: "bad build",
		});
	});

	it.each([
		"*",
		"=2026.12.04",
		"2026.12.04",
		">=2026.12.04",
		"<=2026.12.04",
		">2026.12.03",
		"<2026.12.05",
		"<2026.12.10",
		">=2026.09.01 <2026.12.10",
	])("parses the range %s and rates 2026.12.04 broken", (range) => {
		expect(AgentCompatSchema.safeParse(cursor(range)).success).toBe(true);
		expect(rate(cursor(range), "cursor", VERSION, "win32")).toEqual({
			rating: "broken",
			note: "bad build",
		});
	});

	it.each([
		"=2026.12.05",
		">2026.12.04",
		"<2026.12.04",
		">=2026.09.01 <2026.12.04",
	])("parses the range %s and leaves 2026.12.04 supported", (range) => {
		expect(AgentCompatSchema.safeParse(cursor(range)).success).toBe(true);
		expect(rate(cursor(range), "cursor", VERSION, "win32")).toEqual({
			rating: "supported",
		});
	});

	const mixed = {
		schema: 1 as const,
		components: {
			...cursor("=2026.12.04").components,
			codex: {
				ranges: [
					{
						range: ">=0.180.0 <0.181.0",
						rating: "graceful" as const,
						note: "slow",
						by: "nightly",
						requires: { cursor: ">=2026.09.01" },
					},
				],
				withdrawn: [],
			},
		},
	};

	it("compares padded Cursor requirements against the installed build", () => {
		expect(ratePair(mixed, { codex: "0.180.0", cursor: "2026.08.31-aaa1111" }, "linux")).toEqual({
			component: "codex", version: "0.180.0", rating: "broken", note: "requires cursor >=2026.09.01",
		});
		expect(ratePair(mixed, { codex: "0.180.0", cursor: "2026.09.02-aaa1111" }, "linux")).toEqual({
			component: "codex", version: "0.180.0", rating: "graceful", note: "slow",
		});
	});

	it("drops a malformed published range while preserving a padded date", () => {
		const clean = cursor("=2026.12.04");
		const published = cursor("=2026.12.04");
		published.components.cursor.ranges.push(...cursor("invalid").components.cursor.ranges);
		expect(readAgentCompat(published)).toEqual(clean);
	});

	it("parses a manifest with padded requires.cursor beside semver components", () => {
		expect(AgentCompatSchema.safeParse(mixed)).toEqual({
			success: true,
			data: mixed,
		});
	});

	it("rates both components of a mixed manifest and returns requires as written", () => {
		expect(rate(mixed, "cursor", VERSION, "linux")).toEqual({
			rating: "broken",
			note: "bad build",
		});
		expect(rate(mixed, "codex", "0.180.0", "linux")).toEqual({
			rating: "graceful",
			note: "slow",
			requires: { cursor: ">=2026.09.01" },
		});
	});

	it.each(["=0.180.00", ">=0.0180.0", "<0.180.01"])(
		"still refuses the padded non-Cursor range %s",
		(range) => {
			const compat = {
				schema: 1,
				components: {
					codex: {
						ranges: [{ range, rating: "broken", note: "x", by: "nightly" }],
						withdrawn: [],
					},
				},
			};
			expect(AgentCompatSchema.safeParse(compat).success).toBe(false);
		},
	);

	it("does not strip zeros from a non-Cursor version", () => {
		const compat = {
			schema: 1 as const,
			components: { codex: cursor("=0.180.0").components.cursor },
		};
		expect(rate(compat, "codex", "0.180.00", "linux")).toEqual({
			rating: "supported",
		});
	});
});

describe("agent-compat OpenCode 2.x before 2.6.7, which cannot hold the permission level", () => {
	const fixed = {
		rating: "broken" as const,
		fixed: true,
		note: "it can't hold your permission level yet. Update it to 2.6.7 or newer with `opencode upgrade`, or use PrismaLens's copy in Settings → Agents → OpenCode",
	};
	const says = (rating: "supported" | "graceful" | "broken") => ({
		schema: 1 as const,
		components: {
			opencode: {
				ranges: [{ range: ">=1.0.0", rating, note: "from the manifest", by: "nightly" }],
				withdrawn: [],
			},
		},
	});

	it.each(["2.0.0-0", "2.0.0-beta.1", "2.0.0", "2.6.6"])(
		"rates %s broken and fixed with an empty manifest",
		(version) => {
			expect(rate(EMPTY_COMPAT, "opencode", version, "linux")).toStrictEqual(fixed);
		},
	);

	it.each(["supported", "graceful", "broken"] as const)(
		"keeps 2.6.6 broken and fixed when the manifest says %s",
		(rating) => {
			expect(rate(says(rating), "opencode", "2.6.6", "win32")).toStrictEqual(fixed);
		},
	);

	it("keeps 2.6.6 fixed when the manifest withdraws it", () => {
		const compat = {
			schema: 1 as const,
			components: {
				opencode: {
					ranges: [],
					withdrawn: [{ version: "2.6.6", reason: "hangs", use: "1.19.6", by: "sumit" }],
				},
			},
		};
		expect(rate(compat, "opencode", "2.6.6", "linux")).toStrictEqual(fixed);
	});

	it.each(["2.6.7", "2.7.0", "3.0.0"])("leaves %s supported", (version) => {
		expect(rate(EMPTY_COMPAT, "opencode", version, "linux")).toStrictEqual({ rating: "supported" });
	});

	it("leaves 1.x to the manifest, with no fixed key", () => {
		expect(rate(EMPTY_COMPAT, "opencode", "1.19.6", "linux")).toStrictEqual({ rating: "supported" });
		expect(rate(says("broken"), "opencode", "1.20.1", "linux")).toStrictEqual({
			rating: "broken",
			note: "from the manifest",
		});
	});

	it("carries fixed through ratePair beside the component and version", () => {
		expect(ratePair(EMPTY_COMPAT, { opencode: "2.6.6" }, "linux")).toStrictEqual({
			...fixed,
			component: "opencode",
			version: "2.6.6",
		});
		expect(ratePair(says("broken"), { opencode: "1.20.1" }, "linux")).toStrictEqual({
			rating: "broken",
			note: "from the manifest",
			component: "opencode",
			version: "1.20.1",
		});
	});
});
