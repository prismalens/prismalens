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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import {
	claudeEnv,
	OPENROUTER_MODEL,
	openGateway,
	unavailable,
} from "./real-demo/openrouter.mjs";
import {
	agentsOf,
	demo,
	report,
	runAll,
	verdict,
	withRetry,
} from "./real-demo.mjs";

const MODEL = "nvidia/nemotron-3.5-super-vl:free";
const KEY = "sk-or-v1-test-secret-0123456789";
const ID = "11111111-1111-4111-8111-111111111111";

const DAILY = `${MODEL}: 429, the key's free requests for today are used up`;
const RATE = `${MODEL}: 429, OpenRouter limited the request rate`;

const agentNamed = (/** @type {string} */ id) =>
	/** @type {any} */ (agentsOf({ REAL_DEMO_AGENTS: id })[0]);

/** The OpenRouter agent behind a gateway that answers as told. */
const gated = (
	/** @type {{ cause?: string, spent?: () => Promise<number> }} */ {
		cause,
		spent = async () => 0,
	} = {},
) => ({
	id: "claude-openrouter",
	harness: "claude-code",
	model: MODEL,
	price: null,
	retries: 2,
	hosts: ["github"],
	gateway: { startRun: () => {}, unavailable: () => cause, spent },
});

/**
 * A fake OpenRouter under `/api`; `answer` writes each response.
 * @param {import("node:test").TestContext} t
 * @param {(res: import("node:http").ServerResponse, seen: any) => void} answer
 */
async function fakeUpstream(t, answer) {
	/** @type {{ method: string, url: string, headers: any, body: Buffer }[]} */
	const requests = [];
	const server = createServer((req, res) => {
		/** @type {Buffer[]} */
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const seen = {
				method: req.method ?? "",
				url: req.url ?? "",
				headers: req.headers,
				body: Buffer.concat(chunks),
			};
			requests.push(seen);
			answer(res, seen);
		});
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const { port } = /** @type {any} */ (server.address());
	return { url: `http://127.0.0.1:${port}/api`, requests };
}

const reply = (
	/** @type {import("node:http").ServerResponse} */ res,
	/** @type {number} */ status,
	/** @type {string} */ body,
	/** @type {Record<string, string>} */ headers = {},
) => {
	res.writeHead(status, { "content-type": "application/json", ...headers });
	res.end(body);
};

/** @param {import("node:test").TestContext} t @param {string} upstream */
async function gatewayTo(t, upstream) {
	const gateway = await openGateway({ key: KEY, model: MODEL, upstream });
	t.after(() => gateway.close());
	return gateway;
}

const call = (
	/** @type {string} */ base,
	/** @type {string} */ path,
	/** @type {RequestInit} */ init = {},
) =>
	fetch(base + path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: init.method === "GET" ? undefined : JSON.stringify({ model: MODEL }),
		signal: AbortSignal.timeout(5000),
		...init,
	});

/**
 * A PrismaLens whose agent writes `clamp`; `over` answers a route itself.
 * @param {import("node:test").TestContext} t
 * @param {{ testFile?: string, status?: string, events?: any[], over?: Record<string, () => any> }} [p]
 */
function fakeApp(
	t,
	{ testFile = "", status = "completed", events = [], over = {} } = {},
) {
	const workspace = mkdtempSync(join(tmpdir(), "real-demo-or-test-"));
	t.after(() => rmSync(workspace, { recursive: true, force: true }));
	/** @type {string[]} */
	const calls = [];
	/** @type {any[]} */
	const bodies = [];
	/** @type {string[]} */
	let files = [];
	let head = "";
	const api = async (/** @type {string} */ path, /** @type {any} */ init) => {
		const command = init?.body?.command;
		const key = command
			? `git ${command.action}`
			: `${init?.method ?? "GET"} ${path.replace(ID, ":id")}`;
		calls.push(key);
		bodies.push(init?.body);
		if (over[key]) return over[key]();
		if (key === "POST /repositories/source") return { id: "repo" };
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
		if (key === "GET /threads/:id") return { status, error: "boom" };
		if (key === "git preview")
			return { preview: { files, revision: "r", base: "main" } };
		if (key === "git createPr") {
			head = command.head;
			return { url: "https://h/7" };
		}
		if (key === "GET /threads/:id/pull-requests")
			return { pullRequests: [{ number: 7 }] };
		if (key.startsWith("GET /threads/:id/events"))
			return { events, nextCursor: null };
		return {};
	};
	const host = {
		id: "github",
		cloneUrl: "https://h/demo-shop.git",
		prsFor: async (/** @type {string} */ branch) =>
			head === branch
				? [{ number: 7, url: "https://h/7", branch, state: "open" }]
				: [],
		closePr: async () => {},
		deleteBranch: async () => {},
	};
	return {
		calls,
		bodies,
		host: /** @type {any} */ (host),
		app: /** @type {any} */ ({
			workspace,
			runTimeoutMs: 10_000,
			api,
			stop: async () => {},
		}),
	};
}

const usageEvent = {
	kind: "turn_usage",
	usage: {
		inputTokens: 100,
		outputTokens: 10,
		cost: { amount: 0.5, currency: "USD" },
	},
};

test("OPENROUTER_MODEL is the pinned free Nemotron model", () => {
	assert.equal(OPENROUTER_MODEL, MODEL);
});

test("unavailable names a spent daily quota and a rate limit apart", () => {
	assert.equal(
		unavailable(429, "Rate limit exceeded: free-models-per-day", MODEL),
		DAILY,
	);
	assert.equal(
		unavailable(429, "Rate limit exceeded: free-models-per-min", MODEL),
		RATE,
	);
});

test("unavailable says a 404 or an invalid-model 400 means the model is no longer offered", () => {
	assert.deepEqual(
		[
			unavailable(404, "", MODEL),
			unavailable(400, "x is Not A Valid Model ID", MODEL),
		],
		[
			`${MODEL}: 404, OpenRouter no longer offers it`,
			`${MODEL}: 400, OpenRouter no longer offers it`,
		],
	);
});

test("unavailable says 502, 503 and a DEGRADED 400 are the provider down or degraded", () => {
	assert.deepEqual(
		[
			unavailable(502, "", MODEL),
			unavailable(503, "", MODEL),
			unavailable(400, "function is DEGRADED", MODEL),
		],
		[502, 503, 400].map(
			(s) => `${MODEL}: ${s}, its provider is down or degraded`,
		),
	);
});

test("unavailable gives no cause for 401, 402, 500 or another 400", () => {
	assert.deepEqual(
		[401, 402, 500, 400].map((s) =>
			unavailable(s, "bad request: max_tokens", MODEL),
		),
		[undefined, undefined, undefined, undefined],
	);
});

test("claudeEnv points every Claude Code model at the one model, with a blank API key, a placeholder token and few extra calls", () => {
	const env = claudeEnv("http://127.0.0.1:1", MODEL);
	assert.deepEqual(env, {
		ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
		ANTHROPIC_API_KEY: "",
		ANTHROPIC_AUTH_TOKEN: "held-by-the-demo-proxy",
		ANTHROPIC_DEFAULT_FABLE_MODEL: MODEL,
		ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL,
		ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL,
		ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
		ANTHROPIC_SMALL_FAST_MODEL: MODEL,
		CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
		CLAUDE_CODE_MAX_RETRIES: "2",
	});
});

test("openGateway rejects a model that is not free", async () => {
	await assert.rejects(
		openGateway({
			key: KEY,
			model: "anthropic/claude-haiku",
			upstream: "http://127.0.0.1:1",
		}).then((g) => g.close()),
		{ message: "anthropic/claude-haiku is not a free OpenRouter model" },
	);
});

test("the gateway forwards both message paths with the query, its own key, the same bytes and the anthropic headers", async (t) => {
	const upstream = await fakeUpstream(t, (res) => reply(res, 200, "{}"));
	const gateway = await gatewayTo(t, upstream.url);
	const body = Buffer.from(
		`{ "model" :  "${MODEL}",\n "messages":[{"role":"user","content":"é ✓"}] }`,
	);
	const paths = [
		"/v1/messages?beta=true",
		"/v1/messages/count_tokens?beta=true",
	];
	for (const path of paths)
		await (
			await call(gateway.url, path, {
				body,
				headers: {
					"content-type": "application/json",
					authorization: "Bearer client-token",
					"x-api-key": "client-key",
					"anthropic-version": "2023-06-01",
					"anthropic-beta": "tools-1",
				},
			})
		).text();
	assert.deepEqual(
		upstream.requests.map((r) => [
			r.method,
			r.url,
			r.headers.authorization,
			r.headers["x-api-key"],
			r.headers["anthropic-version"],
			r.headers["anthropic-beta"],
			r.body.equals(body),
		]),
		paths.map((path) => [
			"POST",
			`/api${path}`,
			`Bearer ${KEY}`,
			undefined,
			"2023-06-01",
			"tools-1",
			true,
		]),
	);
});

test("the gateway returns the upstream's status, body, content-type and retry-after", async (t) => {
	const upstream = await fakeUpstream(t, (res) =>
		reply(res, 429, '{"error":"slow down"}', {
			"content-type": "application/problem+json",
			"retry-after": "17",
		}),
	);
	const gateway = await gatewayTo(t, upstream.url);
	const res = await call(gateway.url, "/v1/messages");
	assert.deepEqual(
		[
			res.status,
			await res.text(),
			res.headers.get("content-type"),
			res.headers.get("retry-after"),
		],
		[429, '{"error":"slow down"}', "application/problem+json", "17"],
	);
});

test("the gateway streams a successful answer before the upstream ends it", async (t) => {
	/** @type {import("node:http").ServerResponse | undefined} */
	let open;
	const upstream = await fakeUpstream(t, (res) => {
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write("data: one\n\n");
		open = res;
	});
	const gateway = await gatewayTo(t, upstream.url);
	const res = await call(gateway.url, "/v1/messages");
	const reader = /** @type {ReadableStream<Uint8Array>} */ (
		res.body
	).getReader();
	const first = new TextDecoder().decode((await reader.read()).value);
	assert.equal(first, "data: one\n\n");
	assert.equal(res.headers.get("content-type"), "text/event-stream");
	open?.end("data: two\n\n");
	const second = new TextDecoder().decode((await reader.read()).value);
	assert.equal(second, "data: two\n\n");
});

test("the gateway answers 400 to a call for another model and forwards nothing", async (t) => {
	const upstream = await fakeUpstream(t, (res) => reply(res, 200, "{}"));
	const gateway = await gatewayTo(t, upstream.url);
	const statuses = [];
	for (const body of [
		{ model: "anthropic/claude-opus" },
		{ model: `${MODEL}-x` },
		{},
	])
		statuses.push(
			(
				await call(gateway.url, "/v1/messages", {
					body: JSON.stringify(body),
				})
			).status,
		);
	statuses.push(
		(
			await call(gateway.url, "/v1/messages/count_tokens", {
				body: JSON.stringify({ model: "other:free" }),
			})
		).status,
	);
	assert.deepEqual(statuses, [400, 400, 400, 400]);
	assert.equal(upstream.requests.length, 0);
});

test("the gateway answers 400 to a call that names other ways to route it, and forwards nothing", async (t) => {
	const upstream = await fakeUpstream(t, (res) => reply(res, 200, "{}"));
	const gateway = await gatewayTo(t, upstream.url);
	const answers = [];
	for (const extra of [
		{ fallbacks: [{ model: "anthropic/claude-haiku-4.5" }] },
		{ models: ["anthropic/claude-haiku-4.5"] },
		{ route: "fallback" },
		{ preset: "paid" },
		{ provider: { order: ["anthropic"] } },
		{ plugins: [{ id: "web" }] },
	]) {
		const res = await call(gateway.url, "/v1/messages", {
			body: JSON.stringify({ model: MODEL, ...extra }),
		});
		answers.push([res.status, (await res.json()).error.message]);
	}
	assert.deepEqual(
		answers,
		["fallbacks", "models", "route", "preset", "provider", "plugins"].map(
			(field) => [400, `the demo proxy takes no ${field}`],
		),
	);
	assert.equal(upstream.requests.length, 0);
});

test("the gateway answers 404 to any other path or method and forwards nothing", async (t) => {
	const upstream = await fakeUpstream(t, (res) => reply(res, 200, "{}"));
	const gateway = await gatewayTo(t, upstream.url);
	const statuses = [];
	for (const [method, path] of [
		["GET", "/v1/key"],
		["GET", "/v1/models"],
		["GET", "/v1/messages"],
		["POST", "/v1/complete"],
	])
		statuses.push((await call(gateway.url, path, { method })).status);
	assert.deepEqual(statuses, [404, 404, 404, 404]);
	assert.equal(upstream.requests.length, 0);
});

test("the gateway's cause follows the last forwarded model call", async (t) => {
	let next = { status: 200, body: "{}" };
	const upstream = await fakeUpstream(t, (res) =>
		reply(res, next.status, next.body),
	);
	const gateway = await gatewayTo(t, upstream.url);
	const after = async (
		/** @type {number} */ status,
		/** @type {string} */ body,
		path = "/v1/messages",
	) => {
		next = { status, body };
		const res = await call(gateway.url, path);
		assert.equal(await res.text(), body);
		return gateway.unavailable();
	};
	assert.equal(gateway.unavailable(), undefined);
	assert.equal(await after(429, "free-models-per-day"), DAILY);
	await call(gateway.url, "/v1/messages", { body: '{"model":"other"}' });
	assert.equal(gateway.unavailable(), DAILY);
	assert.equal(await after(200, '{"ok":1}'), undefined);
	assert.equal(
		await after(400, "DEGRADED function", "/v1/messages/count_tokens"),
		`${MODEL}: 400, its provider is down or degraded`,
	);
	assert.equal(await after(500, "oops"), undefined);
});

test("a call the upstream drops clears an earlier call's cause", async (t) => {
	let drop = false;
	const upstream = await fakeUpstream(t, (res) =>
		drop ? res.destroy() : reply(res, 429, "free-models-per-day"),
	);
	const gateway = await gatewayTo(t, upstream.url);
	await (await call(gateway.url, "/v1/messages")).text();
	assert.equal(gateway.unavailable(), DAILY);
	drop = true;
	assert.equal((await call(gateway.url, "/v1/messages")).status, 502);
	assert.equal(gateway.unavailable(), undefined);
});

test("a call answered after the next run starts gives that run no cause", async (t) => {
	/** @type {(res: import("node:http").ServerResponse) => void} */
	let arrived = () => {};
	const held = new Promise((r) => {
		arrived = r;
	});
	const upstream = await fakeUpstream(t, (res) => arrived(res));
	const gateway = await gatewayTo(t, upstream.url);
	gateway.startRun();
	const late = call(gateway.url, "/v1/messages");
	const res = await held;
	gateway.startRun();
	reply(res, 429, "free-models-per-day");
	assert.equal((await late).status, 429);
	assert.equal(gateway.unavailable(), undefined);
});

for (const [name, end] of /** @type {const} */ ([
	["the client goes away", (/** @type {any} */ p) => p.client.abort()],
	["the gateway closes", (/** @type {any} */ p) => p.gateway.close()],
]))
	test(`the gateway drops an open upstream answer when ${name}`, async (t) => {
		/** @type {() => void} */
		let dropped = () => {};
		const closed = new Promise((r) => {
			dropped = () => r("dropped");
		});
		const upstream = await fakeUpstream(t, (res) => {
			res.on("close", dropped);
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write("data: one\n\n");
		});
		const gateway = await gatewayTo(t, upstream.url);
		const client = new AbortController();
		const res = await call(gateway.url, "/v1/messages", {
			signal: client.signal,
		});
		const rest = res.text().catch(() => {});
		end({ client, gateway });
		assert.equal(
			await Promise.race([
				closed,
				new Promise((r) => setTimeout(() => r("still open"), 2000).unref()),
			]),
			"dropped",
		);
		await rest;
	});

test("spent reads the key's usage from GET /v1/key with the key", async (t) => {
	const upstream = await fakeUpstream(t, (res) =>
		reply(res, 200, '{"data":{"usage":0.125}}'),
	);
	const gateway = await gatewayTo(t, upstream.url);
	assert.equal(await gateway.spent(), 0.125);
	assert.deepEqual(
		upstream.requests.map((r) => [r.method, r.url, r.headers.authorization]),
		[["GET", "/api/v1/key", `Bearer ${KEY}`]],
	);
});

const NO_USAGE = "OpenRouter's key check names no usage";
for (const [name, status, body, message] of /** @type {const} */ ([
	[
		"a non-2xx answer",
		401,
		`{"error":"bad key ${KEY}","data":{"usage":0}}`,
		"OpenRouter's key check → 401",
	],
	["a missing usage", 200, `{"data":{"label":"${KEY}"}}`, NO_USAGE],
	[
		"a usage that is not a number",
		200,
		`{"data":{"usage":"${KEY}"}}`,
		NO_USAGE,
	],
]))
	test(`spent rejects on ${name}, without the key in its error`, async (t) => {
		const upstream = await fakeUpstream(t, (res) => reply(res, status, body));
		const gateway = await gatewayTo(t, upstream.url);
		const outcome = await gateway.spent().then(
			(value) => ({ resolved: value }),
			(error) => ({
				message: error.message,
				leaks:
					`${error.message}\n${error.stack}\n${JSON.stringify(error)}`.includes(
						KEY,
					),
			}),
		);
		assert.deepEqual(outcome, { message, leaks: false });
	});

test("close stops the gateway listening", async (t) => {
	const upstream = await fakeUpstream(t, (res) => reply(res, 200, "{}"));
	const gateway = await openGateway({
		key: KEY,
		model: MODEL,
		upstream: upstream.url,
	});
	await gateway.close();
	await assert.rejects(call(gateway.url, "/v1/messages"), {
		name: "TypeError",
		message: "fetch failed",
	});
});

test("agentsOf gives claude-openrouter the free model, two retries and GitHub alone", () => {
	assert.deepEqual(agentsOf({ REAL_DEMO_AGENTS: "claude-openrouter" }), [
		{
			id: "claude-openrouter",
			harness: "claude-code",
			model: MODEL,
			price: null,
			retries: 2,
			hosts: ["github"],
		},
	]);
});

test("agentsOf refuses claude and claude-openrouter together, in either order", () => {
	const message = "REAL_DEMO_AGENTS takes claude or claude-openrouter";
	assert.throws(
		() => agentsOf({ REAL_DEMO_AGENTS: "claude,claude-openrouter" }),
		{ message },
	);
	assert.throws(
		() => agentsOf({ REAL_DEMO_AGENTS: "claude-openrouter,claude" }),
		{ message },
	);
});

test("agentsOf gives opencode one retry and claude none", () => {
	assert.deepEqual(
		[agentNamed("opencode").retries, agentNamed("claude").retries],
		[1, 0],
	);
});

test("demo skips a failed run with the gateway's cause", async (t) => {
	const { app, host } = fakeApp(t, { status: "failed" });
	const row = await demo(app, gated({ cause: DAILY }), host, "repo");
	assert.deepEqual([row.ok, /** @type {any} */ (row).skipped], [false, DAILY]);
});

test("demo fails a failed run the gateway has no cause for", async (t) => {
	const { app, host } = fakeApp(t, { status: "failed" });
	const row = await demo(app, gated(), host, "repo");
	assert.deepEqual(
		[row.ok, /** @type {any} */ (row).skipped],
		[false, undefined],
	);
	// Node appends its own diff after the message.
	assert.match(row.error ?? "", /^the run ended failed: boom(\n|$)/);
});

test("demo fails, not skips, a completed run whose test fails though the gateway has a cause", async (t) => {
	const { app, host } = fakeApp(t, { testFile: "process.exit(1);" });
	const row = await demo(app, gated({ cause: DAILY }), host, "repo");
	assert.deepEqual(
		[row.ok, /** @type {any} */ (row).skipped, row.error],
		[false, undefined, "the agent's own test does not pass: exit 1"],
	);
});

test("demo takes its cost from the OpenRouter key, not the run's own USD figure", async (t) => {
	const { app, host } = fakeApp(t, { events: [usageEvent] });
	const row = await demo(app, gated(), host, "repo");
	assert.deepEqual(
		[row.ok, row.cost?.usd, row.cost?.source],
		[true, 0, "OpenRouter key"],
	);
});

for (const [name, status, cause] of /** @type {const} */ ([
	["a run that passed", "completed", undefined],
	["a run that would be skipped", "failed", DAILY],
])) {
	test(`demo fails ${name} when the key has spent money`, async (t) => {
		const { app, host } = fakeApp(t, { status });
		const agent = gated({ cause, spent: async () => 0.25 });
		const row = await demo(app, agent, host, "repo");
		assert.deepEqual(
			[row.ok, /** @type {any} */ (row).skipped, row.cost?.usd],
			[false, undefined, 0.25],
		);
		assert.match(row.error ?? "", /the free model's key has spent \$0\.25$/);
	});

	test(`demo fails ${name} when the key's spend cannot be read`, async (t) => {
		const { app, host } = fakeApp(t, { status });
		const agent = gated({
			cause,
			spent: async () => {
				throw new Error("key endpoint answered 500");
			},
		});
		const row = await demo(app, agent, host, "repo");
		assert.deepEqual(
			[row.ok, /** @type {any} */ (row).skipped],
			[false, undefined],
		);
		assert.match(row.error ?? "", /key endpoint answered 500/);
	});
}

for (const [name, spent] of /** @type {const} */ ([
	["has spent money", async () => 0.25],
	[
		"cannot be checked",
		async () => {
			throw new Error("key endpoint answered 500");
		},
	],
]))
	test(`no second thread is tried once the key ${name}, even if none was created`, async (t) => {
		const { app, host, calls } = fakeApp(t, {
			over: {
				"POST /threads": () => {
					throw new Error("threads are down");
				},
			},
		});
		const agent = gated({ spent });
		const row = await withRetry(agent, () => demo(app, agent, host, "repo"));
		assert.deepEqual([row.ok, row.mayHaveSpent], [false, true]);
		assert.equal(calls.filter((c) => c === "POST /threads").length, 1);
	});

test("demo fails, not skips, a run whose branch cannot be deleted", async (t) => {
	const { app, host } = fakeApp(t, { status: "failed" });
	host.deleteBranch = async () => {
		throw new Error("branch is protected");
	};
	const row = await demo(app, gated({ cause: DAILY }), host, "repo");
	assert.deepEqual(
		[row.ok, /** @type {any} */ (row).skipped, row.leftBranch],
		[false, undefined, true],
	);
});

test("demo fails a run that made no model call, whatever an earlier run's calls met", async (t) => {
	const upstream = await fakeUpstream(t, (res, seen) =>
		seen.method === "GET"
			? reply(res, 200, '{"data":{"usage":0}}')
			: reply(res, 429, "free-models-per-day"),
	);
	const gateway = await gatewayTo(t, upstream.url);
	await (await call(gateway.url, "/v1/messages")).text();
	assert.equal(gateway.unavailable(), DAILY);
	const { app, host } = fakeApp(t, { status: "failed" });
	const row = await demo(app, { ...gated(), gateway }, host, "repo");
	assert.deepEqual([row.ok, row.skipped], [false, undefined]);
});

/** Runs `withRetry` over the given rows, the last one repeating. */
async function retried(
	/** @type {any} */ agent,
	/** @type {object[]} */ ...rows
) {
	let attempts = 0;
	const row = await withRetry(agent, async () => ({
		agent: "a",
		host: "h",
		ok: false,
		...rows[Math.min(attempts++, rows.length - 1)],
	}));
	return { attempts, row };
}

const base = { agent: "a", host: "h", ok: false };

test("withRetry gives claude-openrouter two more tries at a failing run", async () => {
	assert.deepEqual(await retried(gated(), { error: "x" }), {
		attempts: 3,
		row: { ...base, error: "x", retried: true },
	});
});

test("withRetry retries skipped rows too", async () => {
	assert.deepEqual(await retried(gated(), { skipped: RATE }), {
		attempts: 3,
		row: { ...base, skipped: RATE, retried: true },
	});
});

test("withRetry stops at the first pass and marks it retried only after more than one attempt", async () => {
	assert.deepEqual(await retried(gated(), { ok: true }), {
		attempts: 1,
		row: { ...base, ok: true },
	});
	assert.deepEqual(
		await retried(gated(), { skipped: RATE }, { error: "x" }, { ok: true }),
		{ attempts: 3, row: { ...base, ok: true, retried: true } },
	);
});

test("withRetry gives claude no second try", async () => {
	assert.deepEqual(await retried(agentNamed("claude"), { error: "x" }), {
		attempts: 1,
		row: { ...base, error: "x" },
	});
});

for (const [name, extra] of /** @type {const} */ ([
	["left its branch", { leftBranch: true }],
	["stopped the app", { appStopped: true }],
	["may have spent money", { mayHaveSpent: true }],
]))
	test(`withRetry does not retry a run that ${name}`, async () => {
		assert.deepEqual(await retried(gated(), extra), {
			attempts: 1,
			row: { ...base, ...extra },
		});
	});

test("withRetry still retries a costed run of an agent with no gateway", async () => {
	const cost = { input: 0, output: 0, usd: 0.5, source: "agent" };
	assert.equal((await retried(agentNamed("opencode"), { cost })).attempts, 2);
});

test("withRetry keeps an earlier real failure over a later skip", async () => {
	const failure = { ...base, error: "real", retried: true };
	assert.deepEqual(
		await retried(gated(), { error: "real" }, { skipped: RATE }),
		{ attempts: 3, row: failure },
	);
	assert.deepEqual(
		await retried(
			gated(),
			{ skipped: DAILY },
			{ error: "real" },
			{ skipped: RATE },
		),
		{ attempts: 3, row: failure },
	);
});

test("runAll runs an agent with hosts on those hosts only", async (t) => {
	const { app, host, calls } = fakeApp(t);
	const rows = await runAll(
		app,
		[gated(), agentNamed("opencode")],
		[host, { ...host, id: "gitlab" }],
	);
	assert.deepEqual(
		rows.map((r) => [r.agent.split(" ")[0], r.host, r.ok]),
		[
			["claude-openrouter", "github", true],
			["opencode", "github", true],
			["opencode", "gitlab", true],
		],
	);
	assert.equal(
		calls.filter((c) => c === "POST /repositories/source").length,
		2,
	);
});

test("runAll does not clone a host no agent runs on", async (t) => {
	const { app, host, bodies } = fakeApp(t);
	const gitlab = {
		...host,
		id: "gitlab",
		cloneUrl: "https://gl/demo-shop.git",
	};
	const rows = await runAll(app, [gated()], [gitlab, host]);
	assert.deepEqual(
		rows.map((r) => r.host),
		["github"],
	);
	assert.deepEqual(
		bodies.flatMap((b) => (b?.source ? [b.source] : [])),
		["https://h/demo-shop.git"],
	);
});

const skippedRow = {
	agent: "claude-openrouter",
	host: "github",
	ok: false,
	skipped: RATE,
};
const passedRow = { agent: "opencode", host: "gitlab", ok: true };
const failedRow = {
	agent: "opencode",
	host: "bitbucket",
	ok: false,
	error: "no PR opened",
};

test("report shows a skipped row as skipped, under Skipped with its cause and not under Failures", () => {
	const md = report([skippedRow, passedRow]);
	assert.match(md, /^\| claude-openrouter \| github \| skipped[^|]*\|/m);
	assert.ok(
		md.includes(`### Skipped\n\n- claude-openrouter on github: ${RATE}\n`),
	);
	assert.equal(md.includes("### Failures"), false);
});

test("report keeps a skipped row out of the Failures beside a real one", () => {
	const md = report([skippedRow, failedRow]);
	const failures = md.split("### Failures")[1]?.split("### ")[0] ?? "";
	assert.deepEqual(
		failures.split("\n").filter((l) => l.startsWith("- ")),
		["- opencode on bitbucket: no PR opened"],
	);
});

test("verdict is OK when all passed, and counts skips beside a pass", () => {
	assert.equal(verdict([passedRow, passedRow]), "REAL DEMO OK");
	assert.equal(
		verdict([passedRow, skippedRow]),
		"REAL DEMO OK, 1 of 2 skipped",
	);
});

test("verdict throws on a failure that was not skipped", () => {
	const message = "1 of 2 demo runs failed";
	assert.throws(() => verdict([passedRow, failedRow]), { message });
	assert.throws(() => verdict([skippedRow, failedRow]), { message });
});

test("verdict does not read all-skipped or no runs as a pass", () => {
	assert.throws(() => verdict([skippedRow, skippedRow]), {
		message: "nothing was proven: every demo run was skipped",
	});
	assert.throws(() => verdict([]), {
		message: "nothing was proven: no demo run was started",
	});
});

test("the workflow gives the OpenRouter key to the demo step alone, which starts nothing but the demo", () => {
	const workflow = parse(
		readFileSync(
			join(import.meta.dirname, "..", ".github", "workflows", "real-demo.yml"),
			"utf8",
		),
	);
	const demoSteps = Object.values(workflow.jobs)
		.flatMap((j) => j.steps ?? [])
		.filter((s) => s.run?.includes("real-demo.mjs"));
	assert.equal(demoSteps.length, 1);
	assert.equal(
		demoSteps[0].env.E2E_OPENROUTER_API_KEY,
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression
		"${{ secrets.E2E_OPENROUTER_API_KEY }}",
	);
	assert.equal(
		demoSteps[0].run.trim(),
		'REAL_DEMO_REPORT="$GITHUB_STEP_SUMMARY" node scripts/real-demo.mjs "$RUNNER_TEMP/tarballs"',
	);
	assert.equal(
		JSON.stringify(workflow).split("secrets.E2E_OPENROUTER_API_KEY").length - 1,
		1,
	);
});

test("the key is in none of claudeEnv, a refused call's answer, or demo's row, requests and log", async (t) => {
	const upstream = await fakeUpstream(t, (res) =>
		reply(res, 401, `{"error":"bad key ${KEY}"}`),
	);
	const gateway = await gatewayTo(t, upstream.url);
	const env = claudeEnv(gateway.url, MODEL);
	assert.equal(Object.values(env).join("\n").includes(KEY), false);

	const answers = [];
	for (const res of [
		await call(gateway.url, "/v1/messages", { body: '{"model":"other"}' }),
		await call(gateway.url, "/v1/key", { method: "GET" }),
	])
		answers.push([
			res.status,
			`${JSON.stringify([...res.headers])}${await res.text()}`.includes(KEY),
		]);
	assert.deepEqual(answers, [
		[400, false],
		[404, false],
	]);

	const log = t.mock.method(console, "log", () => {});
	const { app, host, bodies } = fakeApp(t);
	const agent = { ...agentNamed("claude-openrouter"), gateway };
	const row = await demo(app, agent, host, "repo");
	const logged = log.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
	log.mock.restore();
	// The key endpoint refused, so the row carries the gateway's own error text.
	assert.equal(row.ok, false);
	assert.deepEqual(
		upstream.requests.map((r) => r.url),
		["/api/v1/key"],
	);
	assert.deepEqual(
		[row, bodies, logged].map((v) => JSON.stringify(v).includes(KEY)),
		[false, false, false],
	);
});
