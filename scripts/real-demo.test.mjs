// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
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
	demo,
	dropCredentials,
	HAIKU_PRICE,
	hostsOf,
	report,
	runAll,
	wireLine,
	withRetry,
} from "./real-demo.mjs";

const NOW = 1_800_000_000_000;
const done = (/** @type {any} */ usage) => ({ kind: "turn_usage", usage });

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

test("costOf prefers the agent's own figure and counts only turn_usage events", () => {
	const events = [
		done({
			inputTokens: 100,
			outputTokens: 10,
			cost: { amount: 0.25, currency: "USD" },
		}),
		done({
			inputTokens: 50,
			outputTokens: 5,
			cost: { amount: 0.5, currency: "USD" },
		}),
		{
			kind: "other",
			usage: {
				inputTokens: 999,
				outputTokens: 999,
				cost: { amount: 9, currency: "USD" },
			},
		},
	];
	assert.deepEqual(costOf(events, HAIKU_PRICE), {
		input: 150,
		output: 15,
		usd: 0.75,
		source: "agent",
	});
});

test("costOf prices tokens when the agent gives no figure in USD; missing usage counts 0", () => {
	const events = [
		done({
			inputTokens: 1_000_000,
			outputTokens: 2_000_000,
			cost: { amount: 9, currency: "EUR" },
		}),
		done({}),
	];
	assert.deepEqual(costOf(events, HAIKU_PRICE), {
		input: 1_000_000,
		output: 2_000_000,
		usd: 1.1,
		source: "tokens",
	});
});

test("costOf is free with no price and no reported figure", () => {
	assert.deepEqual(costOf([done({ inputTokens: 7, outputTokens: 3 })], null), {
		input: 7,
		output: 3,
		usd: 0,
		source: "free",
	});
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
			retries: 1,
		},
	]);
});

test("agentsOf gives claude Haiku at its API price when asked", () => {
	assert.deepEqual(agentsOf({ REAL_DEMO_AGENTS: "opencode,claude" })[1], {
		id: "claude",
		harness: "claude-code",
		model: "haiku",
		price: HAIKU_PRICE,
		retries: 0,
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
				retries: 0,
			},
		],
	);
	assert.deepEqual(
		agentsOf({ REAL_DEMO_AGENTS: "opencode", FREE_MODEL: "x/y" }),
		[
			{
				id: "opencode",
				harness: "opencode",
				model: "x/y",
				price: null,
				retries: 1,
			},
		],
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
		hosts.map((h) => [h.id, h.cloneUrl, h.source]),
		[
			[
				"github",
				"https://github.com/acme/demo-shop.git",
				{
					type: "git-host-token",
					url: "https://github.com",
					credential: { kind: "bearer", token: fullEnv.E2E_GITHUB_TOKEN },
				},
			],
			[
				"gitlab",
				"https://gitlab.com/grp/demo-shop.git",
				{
					type: "git-host-token",
					url: "https://gitlab.com",
					credential: { kind: "bearer", token: "glpat_fake" },
				},
			],
			[
				"bitbucket",
				"https://bitbucket.org/ws/demo-shop.git",
				{
					type: "git-host-token",
					url: "https://bitbucket.org",
					credential: { kind: "bearer", token: "bb_fake" },
					fields: { workspace: "ws" },
				},
			],
		],
	);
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

const FREE = agentsOf({})[0];
const ID = "11111111-1111-4111-8111-111111111111";

/**
 * A PrismaLens whose agent writes `clamp` with the given test file; `over` answers a route itself.
 * @param {import("node:test").TestContext} t @param {string} testFile
 * @param {Record<string, () => any>} [over]
 */
function fakeApp(t, testFile, over = {}) {
	const workspace = mkdtempSync(join(tmpdir(), "real-demo-test-"));
	t.after(() => rmSync(workspace, { recursive: true, force: true }));
	/** @type {string[]} */
	const calls = [];
	/** @type {string[]} */
	let files = [];
	let head = "";
	const api = async (/** @type {string} */ path, /** @type {any} */ init) => {
		const command = init?.body?.command;
		const key = command
			? `git ${command.action}`
			: `${init?.method ?? "GET"} ${path.replace(ID, ":id")}`;
		calls.push(key);
		if (over[key]) return over[key]();
		if (key === "POST /threads") {
			const stem = /Create (\S+)\.js/.exec(init.body.text)?.[1] ?? "";
			files = [`${stem}.js`, `${stem}.test.js`];
			const at = join(workspace, "worktrees", `pl-${ID}`);
			mkdirSync(dirname(join(at, stem)), { recursive: true });
			writeFileSync(join(at, files[0]), "");
			writeFileSync(join(at, files[1]), testFile);
			return { investigationId: ID };
		}
		if (key === "GET /threads/asks") return { asks: [] };
		if (key === "GET /threads/:id") return { status: "completed" };
		if (key === "git preview")
			return { preview: { files, revision: "r", base: "main" } };
		if (key === "git createPr") {
			head = command.head;
			return { url: "https://h/7" };
		}
		if (key === "GET /threads/:id/pull-requests")
			return { pullRequests: [{ number: 7 }] };
		if (key.startsWith("GET /threads/:id/events"))
			return { events: [], nextCursor: null };
		return {};
	};
	const host = {
		id: "github",
		prsFor: async (/** @type {string} */ branch) =>
			head === branch
				? [{ number: 7, url: "https://h/7", branch, state: "open" }]
				: [],
		closePr: async () => {},
		deleteBranch: async () => void calls.push("delete branch"),
	};
	return {
		calls,
		host: /** @type {any} */ (host),
		app: /** @type {any} */ ({
			workspace,
			runTimeoutMs: 10_000,
			api,
			stop: async () => void calls.push("stop app"),
		}),
	};
}

test("demo publishes a change whose own test passes", async (t) => {
	const { app, host, calls } = fakeApp(t, "");
	const row = await demo(app, FREE, host, "repo");
	assert.equal(row.error, undefined);
	assert.equal(row.ok, true);
	assert.equal(row.pr, "https://h/7");
	assert.equal(calls.includes("git commit"), true);
});

test("demo publishes nothing when the thread completed but its test fails", async (t) => {
	const { app, host, calls } = fakeApp(t, "process.exit(1);");
	const row = await demo(app, FREE, host, "repo");
	assert.equal(row.ok, false);
	assert.equal(row.error, "the agent's own test does not pass: exit 1");
	assert.deepEqual(
		calls.filter((c) => c === "git commit" || c === "git createPr"),
		[],
	);
});

test("demo cancels a thread it can no longer follow, waits for its end, and keeps the cause", async (t) => {
	let cancelled = false;
	let reads = 0;
	const { app, host, calls } = fakeApp(t, "", {
		"GET /threads/asks": () => {
			throw new Error("asks are down");
		},
		"POST /threads/:id/cancel": () => {
			cancelled = true;
			return { status: "running" };
		},
		"GET /threads/:id": () => ({
			status: cancelled && ++reads > 2 ? "cancelled" : "running",
		}),
	});
	const row = await demo(app, FREE, host, "repo");
	assert.equal(row.error, "asks are down");
	assert.equal(calls.filter((c) => c === "POST /threads/:id/cancel").length, 1);
	assert.equal(reads, 3);
});

test("a run that cannot be confirmed stopped shuts the app down before cleanup, and nothing runs after it", async (t) => {
	const { app, host, calls } = fakeApp(t, "", {
		"POST /repositories/source": () => ({ id: "repo" }),
		"GET /threads/asks": () => {
			throw new Error("asks are down");
		},
		"POST /threads/:id/cancel": () => {
			throw new Error("cancel is down");
		},
	});
	const rows = await runAll(app, [FREE], [host, { ...host, id: "gitlab" }]);
	assert.deepEqual(
		calls.filter((c) =>
			["POST /threads", "stop app", "delete branch"].includes(c),
		),
		["POST /threads", "stop app", "delete branch"],
	);
	assert.deepEqual(
		rows.map((r) => [r.host, r.ok, r.error]),
		[
			["github", false, "asks are down"],
			["gitlab", false, "not run: an earlier run could not be stopped"],
		],
	);
});

test("the workflow reports to the runner's own job summary file", () => {
	const text = readFileSync(
		join(import.meta.dirname, "..", ".github", "workflows", "real-demo.yml"),
		"utf8",
	);
	const steps = Object.values(parse(text).jobs).flatMap((j) => j.steps ?? []);
	const demoSteps = steps.filter((s) => s.run?.includes("real-demo.mjs"));
	assert.equal(demoSteps.length, 1);
	assert.equal(demoSteps[0].env.REAL_DEMO_REPORT, undefined);
	assert.match(
		demoSteps[0].run,
		/^REAL_DEMO_REPORT="\$GITHUB_STEP_SUMMARY" node scripts\/real-demo\.mjs /m,
	);
});

test("withRetry gives a failed free run one more try", async () => {
	let n = 0;
	const row = await withRetry(FREE, async () => ({
		agent: "a",
		host: "h",
		ok: ++n === 2,
	}));
	assert.equal(n, 2);
	assert.deepEqual(row, { agent: "a", host: "h", ok: true, retried: true });
});

test("withRetry keeps a failed cleanup instead of hiding it behind a second try", async (t) => {
	const { app, host } = fakeApp(t, "process.exit(1);");
	let n = 0;
	host.deleteBranch = async () => {
		if (++n === 1) throw new Error("branch is protected");
	};
	const row = await withRetry(FREE, () => demo(app, FREE, host, "repo"));
	assert.equal(n, 1);
	assert.equal(row.ok, false);
	assert.match(row.error ?? "", /cleanup failed: branch is protected$/);
});

test("wireLine names what the agent did and none of what it said or wrote", () => {
	const line = (/** @type {any} */ m, d = "in") =>
		JSON.stringify({ t: 1, d, m: JSON.stringify(m) });
	assert.equal(
		wireLine(
			line({
				method: "session/update",
				params: {
					update: {
						sessionUpdate: "tool_call",
						kind: "edit",
						status: "pending",
						title: "secret-title",
						content: [{ text: "secret-source" }],
					},
				},
			}),
		),
		"1 in session/update tool_call edit pending",
	);
	assert.equal(
		wireLine(
			line({ id: 4, error: { code: -32603, message: "secret" } }, "out"),
		),
		"1 out response error -32603",
	);
	assert.equal(wireLine("secret, not JSON"), "unreadable line");
});

test("dropCredentials removes every test-account secret and nothing else", () => {
	const env = { ...fullEnv, E2E_ANTHROPIC_API_KEY: "k", PATH: "/bin" };
	dropCredentials(env);
	assert.deepEqual(env, { PATH: "/bin" });
});

for (const [id, pages] of /** @type {const} */ ([
	[
		"gitlab",
		[
			Array.from({ length: 100 }, (_, i) => `pl-nightly/${i}`),
			["pl-nightly/z"],
		],
	],
	["bitbucket", [["pl-nightly/a"], ["pl-nightly/z"]]],
]))
	test(`${id} lists demo branches past the first page`, async (t) => {
		t.mock.method(globalThis, "fetch", async (/** @type {string} */ url) => {
			const page = Number(new URL(url).searchParams.get("page") ?? 1);
			const rows = (pages[page - 1] ?? []).map((name) => ({ name }));
			return Response.json(
				id === "gitlab"
					? rows
					: {
							values: rows,
							...(page < pages.length ? { next: "https://next" } : {}),
						},
			);
		});
		const [host] = hostsOf({ ...fullEnv, REAL_DEMO_HOSTS: id });
		assert.deepEqual(await host.branches(), pages.flat());
	});
