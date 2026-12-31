// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSources, loadAgents, plain, termsLines } from "./agent-terms.mjs";

const source = (url, clause) => ({ url, clause, readOn: "2026-11-26" });
const method = (id, runs, s, extra = {}) => ({
	id,
	label: id.toUpperCase(),
	terms: { runs, source: s, ...extra },
});
const acme = {
	id: "acme",
	auth: {
		methods: [
			method(
				"login",
				"interactive-only",
				source("https://acme.test/terms", "No bots."),
				{
					against: source("https://acme.test/blog", "Bots welcome."),
					gaps: ["acme.test/aup"],
				},
			),
			method(
				"api-key",
				"allowed",
				source("https://acme.test/terms", "Keys are for programs."),
			),
		],
	},
};
const words = (n) => Array.from({ length: n }, () => "filler").join(" ");

test("terms prints each path's verdict, clause, URL, read date, counter-clause and gaps", () => {
	assert.deepEqual(termsLines([acme]), [
		"acme",
		"  login (LOGIN): interactive-only",
		'    "No bots." https://acme.test/terms (read 2026-11-26)',
		'    against: "Bots welcome." https://acme.test/blog (read 2026-11-26)',
		"    not read: acme.test/aup",
		"  api-key (API-KEY): allowed",
		'    "Keys are for programs." https://acme.test/terms (read 2026-11-26)',
	]);
});

test("terms for an agent the registry lacks fails by name", () => {
	assert.throws(() => termsLines([acme], "nope"), /no agent nope/);
});

test("check reads each page once and marks a clause present, changed, or unreadable", async () => {
	const fetched = [];
	const pages = {
		"https://acme.test/terms": `<p>No&nbsp;bots.</p> ${words(300)}`,
		"https://acme.test/blog": `<p>Bots are now banned.</p> ${words(300)}`,
	};
	const results = await checkSources([acme], async (url) => {
		fetched.push(url);
		return pages[url];
	});
	assert.deepEqual(
		results.map((r) => `${r.at} ${r.state}`),
		["acme.login present", "acme.login changed", "acme.api-key changed"],
	);
	assert.deepEqual(fetched, [
		"https://acme.test/terms",
		"https://acme.test/blog",
	]);
});

test("check calls a failed fetch or a script-filled shell unreadable, never changed", async () => {
	const one = {
		id: "a",
		auth: {
			methods: [
				method("login", "allowed", source("https://a.test/t", "No bots.")),
			],
		},
	};
	const failed = await checkSources([one], async () => {
		throw new Error("HTTP 403");
	});
	const shell = await checkSources(
		[one],
		async () =>
			'<title>Acme</title><div id="root"></div><script>render("No bots.")</script>',
	);
	const notice = await checkSources(
		[one],
		async () =>
			'<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div>',
	);
	assert.deepEqual(
		[failed[0].state, shell[0].state, notice[0].state],
		["unreadable", "unreadable", "unreadable"],
	);
});

test("check calls a page with any body text changed when its clause is gone, scripts or not", async () => {
	const one = {
		id: "a",
		auth: {
			methods: [
				method("login", "allowed", source("https://a.test/t", "No bots.")),
			],
		},
	};
	const page = "<h1>Terms.</h1><p>Automation is prohibited.</p>";
	const states = await Promise.all(
		[
			page,
			`${page}<script async src="https://analytics.test/a.js"></script><script>track("view")</script>`,
			"<p>Automation prohibited.</p>",
			"<p>Automation prohibited.</p><script src=analytics.js></script>",
		].map(
			async (html) => (await checkSources([one], async () => html))[0].state,
		),
	);
	assert.deepEqual(states, ["changed", "changed", "changed", "changed"]);
});

test("plain makes markup, Markdown links, entities, curly quotes and code marks comparable", () => {
	assert.equal(
		plain(
			"[Headless mode](../cli/headless.md) uses `agy acp`&#x27;s <b>cached</b> ‘sign-in’ ,\n  as &quot;said&quot;.",
		),
		`Headless mode uses agy acp's cached 'sign-in', as "said".`,
	);
});

test("check fetches a GitHub blob as its raw file", async () => {
	const fetched = [];
	const blob = {
		id: "a",
		auth: {
			methods: [
				method(
					"login",
					"allowed",
					source("https://github.com/o/r/blob/main/docs/a.md", "No bots."),
				),
			],
		},
	};
	await checkSources([blob], async (url) => {
		fetched.push(url);
		return "No bots.";
	});
	assert.deepEqual(fetched, [
		"https://raw.githubusercontent.com/o/r/main/docs/a.md",
	]);
});

test("the shipped registry answers for Claude Code's Coding Plan key", async () => {
	const lines = termsLines(await loadAgents(), "claude-code");
	assert.deepEqual(lines.slice(0, 6), [
		"claude-code",
		"  login (Claude account): allowed",
		'    "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under *Can customers offer Claude Code in their products?* above." https://code.claude.com/docs/en/legal-and-compliance (read 2026-11-26)',
		"    usage policy: https://www.anthropic.com/legal/aup",
		'    against: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK." https://code.claude.com/docs/en/agent-sdk/overview (read 2026-11-26)',
		"  coding-plan (Alibaba Coding Plan key (sk-sp-)): interactive-only",
	]);
});

test("the shipped registry prints each agent's separate usage policy link", async () => {
	const agents = await loadAgents();
	const policies = (id) =>
		termsLines(agents, id).filter((l) => l.startsWith("    usage policy: "));
	assert.deepEqual(policies("codex"), [
		"    usage policy: https://openai.com/policies/usage-policies/",
		"    usage policy: https://openai.com/policies/usage-policies/",
	]);
	assert.deepEqual(policies("antigravity"), [
		"    usage policy: https://policies.google.com/terms/generative-ai/use-policy",
		"    usage policy: https://policies.google.com/terms/generative-ai/use-policy",
	]);
});
