// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BRANCH_PREFIX,
	branchName,
	isStale,
	removeBranch,
	STALE_MS,
} from "./real-demo/hosts.mjs";
import {
	agentsOf,
	costOf,
	HAIKU_PRICE,
	hostsOf,
	report,
} from "./real-demo.mjs";

const NOW = 1_800_000_000_000;
const done = (/** @type {any} */ usage, /** @type {any} */ extra = {}) => ({
	kind: "branch_done",
	usage,
	...extra,
});

test("the branch prefix and the stale window are fixed", () => {
	assert.equal(BRANCH_PREFIX, "pl-nightly/");
	assert.equal(STALE_MS, 10_800_000);
});

test("branchName is prefix, whole epoch seconds, agent, host", () => {
	assert.equal(
		branchName(1_800_000_000_999, "claude", "gitlab"),
		"pl-nightly/1800000000-claude-gitlab",
	);
});

test("isStale is true only past the window, for a well-formed demo branch", () => {
	const at = (/** @type {number} */ ms) =>
		`pl-nightly/${Math.floor(ms / 1000)}-claude-github`;
	assert.equal(isStale(at(NOW - STALE_MS - 1000), NOW), true);
	assert.equal(isStale(at(NOW - STALE_MS), NOW), false);
	assert.equal(isStale(at(NOW - 60_000), NOW), false);
	assert.equal(isStale("main", NOW), false);
	assert.equal(isStale("pl-nightly/abc-x", NOW), false);
	assert.equal(isStale("pl-nightly/123-x", NOW), false);
});

test("removeBranch closes only open requests, then deletes the branch, and returns the closed ones", async () => {
	const pr = (/** @type {number} */ number, /** @type {string} */ state) => ({
		number,
		url: `https://h/${number}`,
		branch: "b",
		state,
	});
	const prs = [
		pr(1, "open"),
		pr(2, "opened"),
		pr(3, "OPEN"),
		pr(4, "closed"),
		pr(5, "merged"),
		pr(6, "DECLINED"),
	];
	/** @type {string[]} */
	const calls = [];
	const host = {
		prsFor: async (/** @type {string} */ b) => {
			calls.push(`prsFor:${b}`);
			return prs;
		},
		closePr: async (/** @type {any} */ p) => {
			calls.push(`close:${p.number}`);
		},
		deleteBranch: async (/** @type {string} */ b) => {
			calls.push(`delete:${b}`);
		},
	};
	const closed = await removeBranch(/** @type {any} */ (host), "b");
	assert.deepEqual(calls, [
		"prsFor:b",
		"close:1",
		"close:2",
		"close:3",
		"delete:b",
	]);
	assert.deepEqual(closed, [prs[0], prs[1], prs[2]]);
});

test("HAIKU_PRICE is the list price per million tokens", () => {
	assert.deepEqual(HAIKU_PRICE, { input: 0.1, output: 0.5 });
});

test("costOf prefers the agent's own figure and counts only branch_done events", () => {
	const events = [
		done({ input_tokens: 100, output_tokens: 10 }, { total_cost_usd: 0.25 }),
		done({ input_tokens: 50, output_tokens: 5 }, { total_cost_usd: 0.5 }),
		{
			kind: "other",
			usage: { input_tokens: 999, output_tokens: 999 },
			total_cost_usd: 9,
		},
	];
	assert.deepEqual(costOf(events, HAIKU_PRICE), {
		input: 150,
		output: 15,
		usd: 0.75,
		source: "agent",
	});
});

test("costOf prices tokens when the agent gives no figure; missing usage counts 0", () => {
	const events = [
		done({ input_tokens: 1_000_000, output_tokens: 2_000_000 }),
		done(undefined),
	];
	assert.deepEqual(costOf(events, HAIKU_PRICE), {
		input: 1_000_000,
		output: 2_000_000,
		usd: 1.1,
		source: "tokens",
	});
});

test("costOf is free with no price and no reported figure", () => {
	assert.deepEqual(
		costOf([done({ input_tokens: 7, output_tokens: 3 })], null),
		{
			input: 7,
			output: 3,
			usd: 0,
			source: "free",
		},
	);
	assert.deepEqual(costOf([], null), {
		input: 0,
		output: 0,
		usd: 0,
		source: "free",
	});
});

test("agentsOf defaults to opencode alone, so no run spends API credits unasked", () => {
	assert.deepEqual(agentsOf({}), [
		{
			id: "opencode",
			harness: "opencode",
			model: "opencode/deepseek-v4.1-flash-free",
			price: null,
		},
	]);
});

test("agentsOf gives claude Haiku at its API price when asked", () => {
	assert.deepEqual(agentsOf({ REAL_DEMO_AGENTS: "opencode,claude" })[1], {
		id: "claude",
		harness: "claude-code",
		model: "haiku",
		price: HAIKU_PRICE,
	});
});

test("agentsOf takes model overrides and the listed ids only", () => {
	assert.deepEqual(
		agentsOf({
			REAL_DEMO_AGENTS: "claude",
			REAL_DEMO_CLAUDE_MODEL: "sonnet",
			FREE_MODEL: "x/y",
		}),
		[
			{
				id: "claude",
				harness: "claude-code",
				model: "sonnet",
				price: HAIKU_PRICE,
			},
		],
	);
	assert.deepEqual(
		agentsOf({ REAL_DEMO_AGENTS: "opencode", FREE_MODEL: "x/y" }),
		[{ id: "opencode", harness: "opencode", model: "x/y", price: null }],
	);
});

test("agentsOf rejects an unknown agent by name", () => {
	assert.throws(() => agentsOf({ REAL_DEMO_AGENTS: "gemini" }), {
		message: "REAL_DEMO_AGENTS names no agent gemini",
	});
});

const fullEnv = {
	E2E_GITHUB_TOKEN: "ghp_fake",
	E2E_GITHUB_ORG: "acme",
	E2E_GITLAB_TOKEN: "glpat_fake",
	E2E_GITLAB_GROUP: "grp",
	E2E_BITBUCKET_TOKEN: "bb_fake",
	E2E_BITBUCKET_EMAIL: "a@example.test",
	E2E_BITBUCKET_WORKSPACE: "ws",
};

test("hostsOf builds all three hosts by default with their clone urls and sources", () => {
	const hosts = hostsOf(fullEnv);
	assert.deepEqual(
		hosts.map((h) => [h.id, h.cloneUrl, h.source.url]),
		[
			["github", "https://github.com/acme/demo-shop.git", "https://github.com"],
			["gitlab", "https://gitlab.com/grp/demo-shop.git", "https://gitlab.com"],
			[
				"bitbucket",
				"https://bitbucket.org/ws/demo-shop.git",
				"https://bitbucket.org",
			],
		],
	);
	assert.deepEqual(hosts[2].source.fields, { workspace: "ws" });
});

test("hostsOf builds only the listed hosts", () => {
	const hosts = hostsOf({ ...fullEnv, REAL_DEMO_HOSTS: "gitlab" });
	assert.deepEqual(
		hosts.map((h) => h.id),
		["gitlab"],
	);
});

test("hostsOf names the missing variable", () => {
	const { E2E_GITHUB_ORG: _drop, ...rest } = fullEnv;
	assert.throws(() => hostsOf({ ...rest, REAL_DEMO_HOSTS: "github" }), {
		message: "E2E_GITHUB_ORG is not set",
	});
	assert.throws(
		() => hostsOf({ REAL_DEMO_HOSTS: "bitbucket", E2E_BITBUCKET_TOKEN: "t" }),
		{
			message: "E2E_BITBUCKET_EMAIL is not set",
		},
	);
});

test("hostsOf rejects an unknown host by name", () => {
	assert.throws(() => hostsOf({ REAL_DEMO_HOSTS: "sourcehut" }), {
		message: "REAL_DEMO_HOSTS names no host sourcehut",
	});
});

const cost = (/** @type {number} */ usd) => ({
	input: 0,
	output: 0,
	usd,
	source: "agent",
});

test("report totals cost to four decimals and omits Failures when all passed", () => {
	const md = report([
		{ agent: "claude", host: "github", ok: true, cost: cost(0.12345) },
		{ agent: "opencode", host: "gitlab", ok: true, cost: cost(0.5) },
	]);
	assert.ok(md.includes("## Nightly demo path"));
	assert.ok(md.includes("Total cost this run: **$0.6235**"));
	assert.equal(md.includes("### Failures"), false);
	assert.equal(md.includes("failed"), false);
	assert.equal(md.match(/passed/g)?.length, 2);
});

test("report lists each failure under Failures", () => {
	const md = report([
		{ agent: "claude", host: "github", ok: true, cost: cost(0.1) },
		{ agent: "opencode", host: "bitbucket", ok: false, error: "no PR opened" },
	]);
	assert.ok(md.includes("Total cost this run: **$0.1000**"));
	assert.ok(md.includes("### Failures"));
	assert.ok(md.includes("- opencode on bitbucket: no PR opened"));
	assert.equal(md.match(/failed/g)?.length, 1);
});
