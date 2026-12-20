#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The demo path, nightly, with nothing faked: the packed tarball, a real agent and the real test
 * accounts. On each of GitHub, GitLab and Bitbucket it saves the host token, clones demo-shop, has
 * the agent write a change and its test, then commits, pushes and opens a pull request with the
 * app's own git actions. Each request and branch it opened is closed and deleted before it exits.
 *
 * Usage: real-demo.mjs <dir-with-tarball>   (the tarball from `node scripts/pack-cli.mjs`)
 * Env: E2E_GITHUB_TOKEN, E2E_GITHUB_ORG, E2E_GITLAB_TOKEN, E2E_GITLAB_GROUP, E2E_BITBUCKET_TOKEN,
 *   E2E_BITBUCKET_EMAIL, E2E_BITBUCKET_WORKSPACE; REAL_DEMO_AGENTS (default "opencode"; "claude" spends API credits);
 *   FREE_MODEL for OpenCode; E2E_ANTHROPIC_API_KEY for Claude, which the app hands to Claude Code
 *   as ANTHROPIC_API_KEY. REAL_DEMO_HOSTS narrows the hosts; REAL_DEMO_REPORT names the Markdown
 *   report (the job summary). REAL_DEMO_PORT (default 3111).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ended, eventsOf, eventually } from "./journeys/lib.mjs";
import { findTarball, openPackedTarget } from "./journeys/targets/packed.mjs";
import { targetGuard } from "./lib/target-guard.mjs";
import { threadPath } from "./lib/thread-paths.mjs";
import {
	bitbucket,
	branchName,
	github,
	gitlab,
	isStale,
	removeBranch,
} from "./real-demo/hosts.mjs";

/** @import { Target } from "./journeys/types.mjs" */
/** @import { Host } from "./real-demo/hosts.mjs" */

/** API list price, USD per million tokens, prompts under 100k: platform.claude.com/docs/en/about-claude/pricing. */
export const HAIKU_PRICE = { input: 0.1, output: 0.5 };

/** @typedef {{ id: "opencode" | "claude", harness: string, model: string, price: { input: number, output: number } | null }} Agent */

/** @param {NodeJS.ProcessEnv} env @returns {Agent[]} */
export function agentsOf(env) {
	/** @type {Record<string, Agent>} */
	const known = {
		opencode: {
			id: "opencode",
			harness: "opencode",
			model: env.FREE_MODEL ?? "opencode/deepseek-v4.1-flash-free",
			price: null,
		},
		claude: {
			id: "claude",
			harness: "claude-code",
			model: env.REAL_DEMO_CLAUDE_MODEL ?? "haiku",
			price: HAIKU_PRICE,
		},
	};
	return (env.REAL_DEMO_AGENTS ?? "opencode")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((id) => {
			const agent = known[id];
			if (!agent) throw new Error(`REAL_DEMO_AGENTS names no agent ${id}`);
			return agent;
		});
}

/** @param {NodeJS.ProcessEnv} env @returns {Host[]} */
export function hostsOf(env) {
	const need = (/** @type {string} */ name) => {
		const v = env[name]?.trim();
		if (!v) throw new Error(`${name} is not set`);
		return v;
	};
	/** @type {Record<string, () => Host>} */
	const make = {
		github: () =>
			github({
				token: need("E2E_GITHUB_TOKEN"),
				owner: need("E2E_GITHUB_ORG"),
			}),
		gitlab: () =>
			gitlab({
				token: need("E2E_GITLAB_TOKEN"),
				group: need("E2E_GITLAB_GROUP"),
			}),
		bitbucket: () =>
			bitbucket({
				token: need("E2E_BITBUCKET_TOKEN"),
				email: need("E2E_BITBUCKET_EMAIL"),
				workspace: need("E2E_BITBUCKET_WORKSPACE"),
			}),
	};
	return (env.REAL_DEMO_HOSTS ?? "github,gitlab,bitbucket")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((id) => {
			if (!make[id]) throw new Error(`REAL_DEMO_HOSTS names no host ${id}`);
			return make[id]();
		});
}

/**
 * What one run's turns cost: the agent's own figure where it gives one, else tokens at `price`.
 * @param {any[]} events @param {{ input: number, output: number } | null} price
 */
export function costOf(events, price) {
	let input = 0;
	let output = 0;
	let reported = 0;
	let reportedAny = false;
	for (const e of events) {
		if (e.kind !== "turn_usage") continue;
		input += e.usage.inputTokens ?? 0;
		output += e.usage.outputTokens ?? 0;
		if (e.usage.cost?.currency === "USD") {
			reported += e.usage.cost.amount;
			reportedAny = true;
		}
	}
	const usd = reportedAny
		? reported
		: price
			? (input * price.input + output * price.output) / 1e6
			: 0;
	return {
		input,
		output,
		usd,
		source: reportedAny ? "agent" : price ? "tokens" : "free",
	};
}

/** @param {{ agent: string, host: string, ok: boolean, retried?: boolean, pr?: string, approvals?: number, seconds?: number, cost?: ReturnType<typeof costOf>, error?: string }[]} rows */
export function report(rows) {
	const total = rows.reduce((s, r) => s + (r.cost?.usd ?? 0), 0);
	const lines = [
		"## Nightly demo path",
		"",
		"| Agent | Host | Result | Pull request | Approvals | Time | Tokens in / out | Cost (USD) |",
		"| :-- | :-- | :-: | :-- | --: | --: | --: | --: |",
		...rows.map(
			(r) =>
				`| ${r.agent} | ${r.host} | ${r.ok ? "passed" : "failed"}${r.retried ? " (2nd try)" : ""} | ${r.pr ?? "-"} | ${r.approvals ?? "-"} | ${r.seconds === undefined ? "-" : `${r.seconds}s`} | ${r.cost ? `${r.cost.input} / ${r.cost.output}` : "-"} | ${r.cost ? `${r.cost.usd.toFixed(4)} (${r.cost.source})` : "-"} |`,
		),
		"",
		`Total cost this run: **$${total.toFixed(4)}**. Claude's credits are prepaid with auto-reload off, so the balance is the ceiling.`,
	];
	const failures = rows.filter((r) => !r.ok);
	if (failures.length) {
		lines.push("", "### Failures", "");
		for (const f of failures)
			lines.push(
				`- ${f.agent} on ${f.host}: ${(f.error ?? "").replace(/\s+/g, " ").slice(0, 300)}`,
			);
	}
	return `${lines.join("\n")}\n`;
}

const log = (/** @type {string} */ m) => console.log(`[real-demo] ${m}`);

/** Saves each host's token the way Settings → Sources does, and checks it sees demo-shop. @param {Target} app @param {Host[]} hosts */
async function connectHosts(app, hosts) {
	for (const host of hosts) {
		const saved = await app.api("/sources/connect", {
			method: "POST",
			body: { ...host.source, label: `${host.id} test account` },
		});
		assert.ok(
			saved.connectionId && saved.report.ok,
			`${host.id} token check failed: ${JSON.stringify(saved.report.probes.map((/** @type {any} */ p) => [p.id, p.ok, p.detail]))}`,
		);
		log(`OK   ${host.id} token saved and checked`);
	}
}

/**
 * Lets the run go on: approves each permission ask the thread raises, once, until it ends. A run it
 * can't follow to its end is stopped first; `counts.running` says the stop could not be confirmed.
 * @param {Target} app @param {string} id @param {{ approvals: number, running: boolean }} counts
 */
async function runToEnd(app, id, counts) {
	const run = await eventually(
		async () => {
			const { asks } = await app.api("/threads/asks");
			for (const { ask, ended: over } of asks) {
				if (over || ask.threadId !== id || ask.kind !== "permission") continue;
				await app
					.api(`${threadPath(id)}/asks/${ask.askId}`, {
						method: "POST",
						body: {
							askId: ask.askId,
							answer: {
								kind: "permission",
								decision: "approve",
								scope: "once",
							},
						},
					})
					.then(
						() => counts.approvals++,
						(e) => log(`ask ${ask.askId} not answered: ${e.message}`),
					);
			}
			return app.api(threadPath(id));
		},
		ended,
		`thread ${id} to end`,
		app.runTimeoutMs,
	).catch(async (error) => {
		counts.running = !(await stopRun(app, id));
		// The timeout's own message carries the whole thread record.
		throw error.message.startsWith("timed out after")
			? new Error(
					`the run did not end within ${app.runTimeoutMs / 60_000} minutes`,
				)
			: error;
	});
	return run;
}

/** A cancel can answer while the run is still stopping, so this waits for the end and says whether it came. @param {Target} app @param {string} id */
async function stopRun(app, id) {
	try {
		await app.api(`${threadPath(id)}/cancel`, { method: "POST" });
		await eventually(
			() => app.api(threadPath(id)),
			ended,
			`thread ${id} to stop`,
			60_000,
		);
		return true;
	} catch (error) {
		log(`thread ${id} may still be running: ${error.message.slice(0, 200)}`);
		return false;
	}
}

/**
 * Runs the agent's test itself: a completed thread doesn't say the test passed. The agent wrote this
 * code, so it gets no environment beyond what Node needs.
 * @param {Target} app @param {string} id @param {string} file
 */
function runAgentTest(app, id, file) {
	assert.ok(app.workspace, "the target names no workspace");
	const { PATH, SystemRoot } = process.env;
	const ran = spawnSync(process.execPath, ["--test", file], {
		cwd: join(app.workspace, "worktrees", `pl-${id}`),
		env: { PATH, ...(SystemRoot ? { SystemRoot } : {}) },
		timeout: 60_000,
		stdio: "ignore",
	});
	if (ran.status !== 0)
		throw new Error(
			`the agent's own test does not pass: ${ran.error?.message ?? `exit ${ran.status}`}`,
		);
}

/** @param {Target} app @param {string} id @param {any} command */
async function git(app, id, command) {
	const res = await app.api(`${threadPath(id)}/git`, {
		method: "POST",
		body: { command },
	});
	assert.ok(!res.error, `git ${command.action}: ${res.message}`);
	return res;
}

/**
 * One agent on one host: thread, change and test, commit, push, pull request, then cleanup.
 * @param {Target} app @param {Agent} agent @param {Host} host @param {string} repositoryId
 */
export async function demo(app, agent, host, repositoryId) {
	const started = Date.now();
	const branch = branchName(started, agent.id, host.id);
	const stem = `nightly/${branch.split("/")[1]}`;
	/** @type {{ agent: string, host: string, ok: boolean, pr?: string, approvals?: number, seconds?: number, cost?: ReturnType<typeof costOf>, error?: string, leftBranch?: boolean, appStopped?: boolean }} */
	const row = {
		agent: `${agent.id} (${agent.model})`,
		host: host.id,
		ok: false,
	};
	const counts = { approvals: 0, running: false };
	/** @type {string | undefined} */
	let threadId;
	try {
		const { investigationId: id } = await app.api("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId },
				workIn: "worktree",
				harness: agent.harness,
				model: agent.model,
				accessLevel: "auto",
				text:
					`Create ${stem}.js exporting a function clamp(n, min, max) that returns n limited to the range, ` +
					`and ${stem}.test.js that tests it with node:test. Run \`node --test ${stem}.test.js\` and make it pass. ` +
					"Do not commit, push or open a pull request; just report the test result.",
			},
		});
		threadId = id;
		log(`${agent.id}/${host.id}: thread ${id}`);
		const run = await runToEnd(app, id, counts);
		assert.equal(
			run.status,
			"completed",
			`the run ended ${run.status}: ${run.error ?? ""}`,
		);

		const { preview } = await git(app, id, {
			action: "preview",
			createPr: true,
		});
		const files = preview.files.filter((/** @type {string} */ f) =>
			f.startsWith(stem),
		);
		assert.deepEqual(
			[...files].sort(),
			[`${stem}.js`, `${stem}.test.js`],
			`the agent's change holds ${JSON.stringify(preview.files)}`,
		);
		runAgentTest(app, id, `${stem}.test.js`);
		await git(app, id, { action: "branch", branch, push: false });
		// The revision names the branch too, so the commit reviews the files again on the new one.
		const { preview: onBranch } = await git(app, id, {
			action: "preview",
			createPr: true,
		});
		await git(app, id, {
			action: "commit",
			files,
			revision: onBranch.revision,
			message: `Add clamp and its test (nightly ${agent.id})`,
		});
		const opened = await git(app, id, {
			action: "createPr",
			title: `Nightly demo: clamp (${agent.id})`,
			body: "Opened by the PrismaLens nightly demo; it closes this request and deletes the branch when it ends.",
			base: preview.base,
			head: branch,
			labels: [],
		});
		row.pr = opened.url;
		const onHost = await host.prsFor(branch);
		assert.equal(
			onHost.length,
			1,
			`${host.id} lists ${onHost.length} requests from ${branch}`,
		);
		assert.equal(onHost[0].url, opened.url);
		const { pullRequests } = await app.api(`${threadPath(id)}/pull-requests`);
		assert.ok(
			pullRequests.some(
				(/** @type {any} */ p) => p.number === onHost[0].number,
			),
			`the thread does not list request ${onHost[0].number}`,
		);
		row.ok = true;
		log(`OK   ${agent.id}/${host.id}: ${opened.url}`);
	} catch (error) {
		row.error = error instanceof Error ? error.message : String(error);
		log(`FAIL ${agent.id}/${host.id}: ${row.error}`);
		if (threadId) explain(app, threadId);
	} finally {
		row.seconds = Math.round((Date.now() - started) / 1000);
		row.approvals = counts.approvals;
		if (threadId)
			row.cost = costOf(
				await eventsOf(app, threadId).catch(() => []),
				agent.price,
			);
		// The agent may still push, so it goes down with the app before its branch is deleted.
		if (counts.running) {
			assert.ok(app.stop, "the target cannot be stopped");
			await app.stop();
			row.appStopped = true;
		}
		await removeBranch(host, branch).then(
			(closed) => log(`cleaned ${host.id} ${branch} (closed ${closed.length})`),
			(e) => {
				row.ok = false;
				row.leftBranch = true;
				row.error = `${row.error ?? ""} cleanup failed: ${e.message}`.trim();
			},
		);
	}
	return row;
}

/**
 * One wire line as a failure log shows it: what happened, never text. Workflow logs are public, and
 * the wire holds a private repository's source and the agent's output.
 * @param {string} line
 */
export function wireLine(line) {
	try {
		const { t, d, m } = JSON.parse(line);
		const { method, params, error } = JSON.parse(m);
		const u = params?.update ?? params?.toolCall;
		return [
			t,
			d,
			method ?? "response",
			u?.sessionUpdate,
			u?.kind,
			u?.status,
			error && `error ${error.code}`,
		]
			.filter((v) => v !== undefined)
			.join(" ");
	} catch {
		return "unreadable line";
	}
}

/** The end of a failed run's ACP wire, so the log names what the agent last did. @param {Target} app @param {string} id */
function explain(app, id) {
	const wire = app.workspace
		? join(app.workspace, "data", "runs", id, "transcript.jsonl")
		: "";
	if (!wire || !existsSync(wire)) return;
	const lines = readFileSync(wire, "utf8").trimEnd().split("\n");
	log(`its ACP wire: ${lines.length} lines; last 12:`);
	for (const l of lines.slice(-12)) log(`  ${wireLine(l)}`);
}

/**
 * A free model can go silent mid-turn; one fresh thread is its second chance. An attempt that left its
 * branch behind gets none, so the report still says so, and neither does one that took the app down.
 * @param {Agent} agent @param {() => ReturnType<typeof demo>} attempt
 */
export async function withRetry(agent, attempt) {
	const row = await attempt();
	if (row.ok || row.leftBranch || row.appStopped || agent.price !== null)
		return row;
	log(`retrying ${agent.id}/${row.host} once`);
	return { ...(await attempt()), retried: true };
}

/**
 * Takes the test accounts' secrets out of `env`, which the app and its agents inherit.
 * @param {NodeJS.ProcessEnv} env
 */
export function dropCredentials(env) {
	for (const name of Object.keys(env))
		if (name.startsWith("E2E_")) delete env[name];
}

/** Closes and deletes what a run that died left behind. @param {Host[]} hosts */
async function sweep(hosts) {
	const now = Date.now();
	for (const host of hosts) {
		for (const name of (await host.branches()).filter((b) => isStale(b, now))) {
			await removeBranch(host, name);
			log(`swept ${host.id} ${name}`);
		}
	}
}

/** @param {Agent} agent @param {Host} host */
const notRun = (agent, host) => ({
	agent: `${agent.id} (${agent.model})`,
	host: host.id,
	ok: false,
	error: "not run: an earlier run could not be stopped",
});

/**
 * Every agent on every host, one at a time. A run that could not be stopped took the app down with it,
 * so the rest are reported as not run.
 * @param {Target} app @param {Agent[]} agents @param {Host[]} hosts
 */
export async function runAll(app, agents, hosts) {
	/** @type {(Awaited<ReturnType<typeof demo>> & { retried?: boolean })[]} */
	const rows = [];
	for (const host of hosts) {
		if (rows.some((r) => r.appStopped)) {
			for (const agent of agents) rows.push(notRun(agent, host));
			continue;
		}
		const repo = await app.api("/repositories/source", {
			method: "POST",
			body: { source: host.cloneUrl },
		});
		log(`OK   ${host.id}: demo-shop cloned as ${repo.id}`);
		for (const agent of agents)
			rows.push(
				rows.some((r) => r.appStopped)
					? notRun(agent, host)
					: await withRetry(agent, () => demo(app, agent, host, repo.id)),
			);
	}
	return rows;
}

/** @param {{ env?: NodeJS.ProcessEnv, argv?: string[], guard: ReturnType<typeof targetGuard> }} p */
export async function main({ env = process.env, argv = process.argv, guard }) {
	const agents = agentsOf(env);
	const hosts = hostsOf(env);
	if (agents.some((a) => a.id === "claude")) {
		const key = env.E2E_ANTHROPIC_API_KEY?.trim();
		if (!key) throw new Error("E2E_ANTHROPIC_API_KEY is not set");
		process.env.ANTHROPIC_API_KEY = key;
	}
	dropCredentials(process.env);
	await sweep(hosts);
	// The app's git sees only this config: a commit identity and no credential helper, so every
	// push and request authenticates with the token saved in Sources, as on a fresh machine.
	const gitHome = mkdtempSync(join(tmpdir(), "real-demo-git-"));
	writeFileSync(
		join(gitHome, "gitconfig"),
		"[user]\n\tname = PrismaLens nightly\n\temail = nightly@prismalens.invalid\n[credential]\n\thelper =\n",
	);
	Object.assign(process.env, {
		GIT_CONFIG_GLOBAL: join(gitHome, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	});

	const app = await guard.adopt(
		await openPackedTarget(
			{
				name: "live",
				agent: "real",
				port: env.REAL_DEMO_PORT ?? "3111",
				model: undefined,
				journeys: undefined,
				eventsOut: undefined,
				tgz: findTarball(argv[2], env),
				fetchTimeoutMs: 120_000,
				operator: true,
			},
			log,
		),
	);
	await connectHosts(app, hosts);
	const rows = await runAll(app, agents, hosts);
	const md = report(rows);
	console.log(md);
	if (env.REAL_DEMO_REPORT) {
		mkdirSync(dirname(env.REAL_DEMO_REPORT), { recursive: true });
		appendFileSync(env.REAL_DEMO_REPORT, md);
	}
	if (env.REAL_DEMO_JSON)
		writeFileSync(env.REAL_DEMO_JSON, JSON.stringify(rows, null, 2));
	const failed = rows.filter((r) => !r.ok);
	if (failed.length)
		throw new Error(`${failed.length} of ${rows.length} demo runs failed`);
	log("REAL DEMO OK");
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const guard = targetGuard();
	process.on("SIGINT", () => void guard.cleanup(130));
	process.on("SIGTERM", () => void guard.cleanup(143));
	main({ guard })
		.then(() => guard.cleanup(0))
		.catch((error) => {
			console.error(`REAL DEMO FAIL: ${error?.stack ?? error}`);
			return guard.cleanup(1);
		});
}
