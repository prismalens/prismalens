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
							range: ">=2.5.0 <2.6.0",
							rating: "broken" as const,
							note: "cancels runs",
							by: "nightly",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "opencode", "2.6.0", "linux")).toEqual({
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
							range: ">=2.5.0 <2.6.0",
							rating: "broken" as const,
							note: "cancels runs",
							by: "nightly",
						},
					],
					withdrawn: [],
				},
			},
		};
		expect(rate(compat, "opencode", "2.5.1", "linux")).toEqual({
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
							range: ">=2.5.0",
							rating: "supported" as const,
							note: "marked supported by range",
							by: "nightly",
						},
					],
					withdrawn: [
						{
							version: "2.5.1",
							reason: "corrupts session state",
							use: "1.19.6",
							by: "sumit",
						},
						{
							version: "2.5.2",
							reason: "hangs on exit",
							by: "nightly",
						},
					],
				},
			},
		};
		expect(rate(compat, "opencode", "2.5.1", "linux")).toEqual({
			rating: "broken",
			note: "corrupts session state",
			use: "1.19.6",
		});
		expect(rate(compat, "opencode", "2.5.2", "win32")).toEqual({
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
		const compat = { schema: 1 as const, components: { opencode: cursor(">=2.5.0 <2.6.0").components.cursor } };
		expect(rate(compat, "opencode", "2.5.1-beta.1", "linux")).toEqual({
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
