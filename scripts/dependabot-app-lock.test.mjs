// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// dependabot-app-lock.yml: a Dependabot PR that changes a runtime range gets a regenerated
// packages/cli/npm-shrinkwrap.json pushed to its branch. `regen` runs the PR's code with no
// secret; `push` holds RELEASE_PAT and runs no repository code.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "..");
const LOCK_PATH = "packages/cli/npm-shrinkwrap.json";
const HEAD_SHA = "${{ github.event.pull_request.head.sha }}";
const BRANCH = "dependabot/npm_and_yarn/yaml-2.10.0";

const text = () =>
	readFileSync(
		join(ROOT, ".github", "workflows", "dependabot-app-lock.yml"),
		"utf8",
	);
const wf = () => parse(text());
const step = (job, id) => {
	const found = wf().jobs[job].steps.find((s) => s.id === id);
	assert.ok(found, `${job} has no step id ${id}`);
	return found;
};
/** An `if:` as its sorted `&&` clauses, without `${{ }}` or whitespace. */
const clauses = (expr) =>
	String(expr)
		.replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, "$1")
		.split("&&")
		.map((c) => c.replace(/\s+/g, ""))
		.sort();

/** Forward slashes: a Windows path reaches both Git Bash and node intact. */
const tempDir = (prefix) =>
	mkdtempSync(join(tmpdir(), prefix)).replaceAll("\\", "/");

const IDENTITY = [
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"EMAIL",
];

/** Git with no user identity, as on a fresh runner: a step that commits must set its own. */
function gitEnv() {
	const home = tempDir("pl-applock-home-");
	const global = `${home}/gitconfig`;
	writeFileSync(
		global,
		"[user]\n\tuseConfigOnly = true\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n",
	);
	const env = {
		...process.env,
		GIT_CONFIG_GLOBAL: global,
		GIT_CONFIG_NOSYSTEM: "1",
	};
	for (const name of IDENTITY) delete env[name];
	return env;
}

function sh(cmd, args, cwd, env) {
	const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
	assert.equal(r.status, 0, `${cmd} ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}

/** Fixture setup commits as a named author; the step under test never inherits it. */
const git = (cwd, env, ...args) =>
	sh(
		"git",
		[
			"-c",
			"user.name=fixture",
			"-c",
			"user.email=fixture@example.test",
			...args,
		],
		cwd,
		env,
	);

/** Runs a step's script the way Actions does on Linux: bash -eo pipefail. */
const runStep = (s, cwd, env) =>
	spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", s.run], {
		cwd,
		env,
		encoding: "utf8",
	});

const writeFile = (path, body) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, body);
};

const lockText = (lock) => `${JSON.stringify(lock, null, 2)}\n`;

const baseLock = () => ({
	name: "prismalens",
	version: "0.5.7",
	lockfileVersion: 3,
	requires: true,
	packages: {
		"": {
			name: "prismalens",
			version: "0.5.7",
			bundleDependencies: ["@prismalens/api"],
			license: "Apache-2.0",
			dependencies: { "@prismalens/api": "0.5.7", yaml: "^2.9.1" },
		},
		"node_modules/@prismalens/api": { version: "0.5.7", inBundle: true },
		"node_modules/yaml": {
			version: "2.9.1",
			resolved: "https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz",
			integrity: "sha512-AAAA",
			license: "ISC",
		},
	},
});

test("dependabot-app-lock.yml triggers only on pull_request for package.json, pnpm-lock.yaml and pnpm-workspace.yaml", () => {
	const w = wf();
	assert.deepEqual(Object.keys(w.on), ["pull_request"]);
	assert.deepEqual(w.on.pull_request.paths, [
		"**/package.json",
		"pnpm-lock.yaml",
		"pnpm-workspace.yaml",
	]);
	assert.equal(/pull_request_target/.test(text()), false);
});

test("dependabot-app-lock.yml grants the workflow only contents: read", () => {
	assert.deepEqual(wf().permissions, { contents: "read" });
});

test("regen runs only for a same-repo PR that dependabot[bot] opened and triggered", () => {
	assert.deepEqual(clauses(wf().jobs.regen.if), [
		"github.actor=='dependabot[bot]'",
		"github.event.pull_request.head.repo.full_name==github.repository",
		"github.event.pull_request.user.login=='dependabot[bot]'",
	]);
});

test("regen references no secret or token, reads caches only, and checks out the head sha without persisting credentials", () => {
	const job = wf().jobs.regen;
	assert.equal(/\bsecrets\b|github\.token/.test(JSON.stringify(job)), false);
	assert.equal(job["cache-mode"], "read");
	const checkouts = job.steps.filter((s) =>
		/^actions\/checkout@/.test(s.uses ?? ""),
	);
	assert.deepEqual(
		checkouts.map((s) => [s.with?.ref, s.with?.["persist-credentials"]]),
		[[HEAD_SHA, false]],
	);
});

test("regen runs pnpm lock:app after its install and build steps, then the stale step", () => {
	const steps = wf().jobs.regen.steps;
	const at = (re) => steps.findIndex((s) => re.test(s.run ?? ""));
	const lock = at(/\bpnpm\s+(run\s+)?lock:app\b/);
	const install = at(/\bpnpm\s+install\b/);
	const build = steps.findIndex(
		(s, i) => i !== lock && /\bbuild\b/.test(s.run ?? ""),
	);
	const stale = steps.findIndex((s) => s.id === "stale");
	assert.deepEqual(
		{
			install: install >= 0 && install < lock,
			build: build >= 0 && build < lock,
			stale: stale > lock,
		},
		{ install: true, build: true, stale: true },
	);
});

test("regen exposes outputs.stale from step stale and uploads packages/cli/npm-shrinkwrap.json as app-lock only when stale is 'true'", () => {
	const job = wf().jobs.regen;
	assert.equal(job.outputs?.stale, "${{ steps.stale.outputs.stale }}");
	const uploads = job.steps.filter((s) =>
		/^actions\/upload-artifact@/.test(s.uses ?? ""),
	);
	assert.deepEqual(
		uploads.map((s) => ({
			if: clauses(s.if),
			name: s.with?.name,
			path: s.with?.path,
		})),
		[
			{
				if: ["steps.stale.outputs.stale=='true'"],
				name: "app-lock",
				path: LOCK_PATH,
			},
		],
	);
});

/** A repo whose HEAD holds `committed` as the lock and whose working tree holds `working`. */
function staleRun(committed, working) {
	const env = gitEnv();
	const repo = tempDir("pl-applock-stale-");
	const runnerTemp = tempDir("pl-applock-rt-");
	sh("git", ["init", "-q"], repo, env);
	writeFile(`${repo}/${LOCK_PATH}`, lockText(committed));
	writeFile(
		`${repo}/scripts/lib/app-lock.mjs`,
		readFileSync(join(ROOT, "scripts", "lib", "app-lock.mjs")),
	);
	git(repo, env, "add", "-A");
	git(repo, env, "commit", "-q", "-m", "base");
	writeFile(`${repo}/${LOCK_PATH}`, lockText(working));
	const output = `${runnerTemp}/github_output`;
	writeFileSync(output, "prior=1\n");
	const r = runStep(step("regen", "stale"), repo, {
		...env,
		RUNNER_TEMP: runnerTemp,
		GITHUB_OUTPUT: output,
	});
	const lines = readFileSync(output, "utf8").split("\n").filter(Boolean);
	return {
		status: r.status,
		stderr: r.stderr,
		prior: lines[0],
		stale: lines.filter((l) => l.startsWith("stale=")),
	};
}

const STALE_CASES = [
	[
		"a root dependency range changed",
		(l) => {
			l.packages[""].dependencies.yaml = "^2.10.0";
		},
		"true",
	],
	[
		"a root dependency was added",
		(l) => {
			l.packages[""].dependencies.zod = "^4.1.0";
		},
		"true",
	],
	[
		"bundleDependencies gained an entry",
		(l) => {
			l.packages[""].bundleDependencies.push("@prismalens/config");
		},
		"true",
	],
	[
		"only a transitive pin changed",
		(l) => {
			Object.assign(l.packages["node_modules/yaml"], {
				version: "2.9.2",
				resolved: "https://registry.npmjs.org/yaml/-/yaml-2.9.2.tgz",
				integrity: "sha512-BBBB",
			});
		},
		"false",
	],
	[
		"only the root version changed",
		(l) => {
			l.version = "0.5.8";
			l.packages[""].version = "0.5.8";
		},
		"false",
	],
	["nothing changed", () => {}, "false"],
];

for (const [when, change, expected] of STALE_CASES) {
	test(`stale step appends stale=${expected} to GITHUB_OUTPUT and exits 0 when ${when} against the HEAD lock`, () => {
		const working = baseLock();
		change(working);
		const r = staleRun(baseLock(), working);
		assert.deepEqual(
			{ status: r.status, prior: r.prior, stale: r.stale },
			{ status: 0, prior: "prior=1", stale: [`stale=${expected}`] },
			r.stderr,
		);
	});
}

test("push needs regen and runs only when regen's stale output is 'true'", () => {
	const job = wf().jobs.push;
	assert.deepEqual([job.needs].flat(), ["regen"]);
	assert.deepEqual(clauses(job.if), ["needs.regen.outputs.stale=='true'"]);
});

test("push runs exactly: token check, checkout of the head sha with RELEASE_PAT, download of app-lock to runner.temp/app-lock, commit", () => {
	const steps = wf().jobs.push.steps;
	assert.deepEqual(
		steps.map((s) => ({
			id: s.id,
			uses: s.uses?.replace(/@.*/, ""),
			with: s.with,
		})),
		[
			{ id: "token", uses: undefined, with: undefined },
			{
				id: steps[1].id,
				uses: "actions/checkout",
				with: { ref: HEAD_SHA, token: "${{ secrets.RELEASE_PAT }}" },
			},
			{
				id: steps[2].id,
				uses: "actions/download-artifact",
				with: { name: "app-lock", path: "${{ runner.temp }}/app-lock" },
			},
			{ id: "commit", uses: undefined, with: undefined },
		],
	);
});

test("push runs no node, pnpm, npm, npx, corepack or repository script", () => {
	const runs = wf()
		.jobs.push.steps.map((s) => s.run ?? "")
		.filter((r) =>
			/(^|[\s;&|(`$])(node|pnpm|npm|npx|corepack|bash|sh)(\s|$)|scripts\/|\.\/[\w.-]+\.(sh|mjs|js)\b/m.test(
				r,
			),
		);
	assert.deepEqual(runs, []);
});

test("token step reads only TOKEN from secrets.RELEASE_PAT", () => {
	assert.deepEqual(step("push", "token").env, {
		TOKEN: "${{ secrets.RELEASE_PAT }}",
	});
});

test("token step fails with an ::error:: naming RELEASE_PAT as a Dependabot secret when TOKEN is empty", () => {
	const r = runStep(step("push", "token"), tmpdir(), {
		...process.env,
		TOKEN: "",
	});
	assert.notEqual(r.status, 0);
	assert.match(
		r.stdout + r.stderr,
		/::error::[^\n]*RELEASE_PAT[^\n]*Dependabot secret|::error::[^\n]*Dependabot secret[^\n]*RELEASE_PAT/,
	);
});

test("token step exits 0 and prints no ::error:: when TOKEN is set", () => {
	const r = runStep(step("push", "token"), tmpdir(), {
		...process.env,
		TOKEN: "ghp_x",
	});
	assert.deepEqual(
		{ status: r.status, error: /::error::/.test(r.stdout + r.stderr) },
		{ status: 0, error: false },
	);
});

test("commit step takes HEAD_REF from the PR head ref through env and interpolates no expression into its script", () => {
	const s = step("push", "commit");
	assert.equal(s.env?.HEAD_REF, "${{ github.event.pull_request.head.ref }}");
	assert.equal(s.run.includes("${{"), false);
});

/** An origin with Dependabot's branch, and a detached checkout of its head with a dirty file and the downloaded lock. */
function pushFixture() {
	const env = gitEnv();
	const root = tempDir("pl-applock-push-");
	const origin = `${root}/origin.git`;
	sh("git", ["init", "-q", "--bare", origin], root, env);
	const seed = `${root}/seed`;
	sh("git", ["clone", "-q", origin, seed], root, env);
	writeFile(`${seed}/${LOCK_PATH}`, lockText(baseLock()));
	writeFile(`${seed}/README.md`, "readme\n");
	git(seed, env, "add", "-A");
	git(seed, env, "commit", "-q", "-m", "base");
	git(seed, env, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(seed, env, "checkout", "-q", "-b", BRANCH);
	writeFile(
		`${seed}/packages/cli/package.json`,
		'{"dependencies":{"yaml":"^2.10.0"}}\n',
	);
	git(seed, env, "add", "-A");
	git(seed, env, "commit", "-q", "-m", "build(deps): bump yaml");
	git(seed, env, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
	const head = git(seed, env, "rev-parse", "HEAD");
	const work = `${root}/work`;
	sh("git", ["clone", "-q", origin, work], root, env);
	sh("git", ["checkout", "-q", "--detach", head], work, env);
	writeFileSync(`${work}/README.md`, "dirty, not to be committed\n");
	const runnerTemp = `${root}/runner-temp`;
	const regenerated = baseLock();
	regenerated.packages[""].dependencies.yaml = "^2.10.0";
	const lock = lockText(regenerated);
	writeFile(`${runnerTemp}/app-lock/npm-shrinkwrap.json`, lock);
	writeFileSync(`${runnerTemp}/github_output`, "");
	const run = () =>
		runStep(step("push", "commit"), work, {
			...env,
			HEAD_REF: BRANCH,
			RUNNER_TEMP: runnerTemp,
			GITHUB_OUTPUT: `${runnerTemp}/github_output`,
		});
	const tip = () =>
		sh("git", ["rev-parse", `refs/heads/${BRANCH}`], origin, env);
	return { env, origin, seed, head, lock, run, tip };
}

test("commit step pushes one commit onto the head branch that changes only the lock to the downloaded bytes, with [dependabot skip] in its message", () => {
	const f = pushFixture();
	const r = f.run();
	assert.equal(r.status, 0, r.stderr);
	const tip = f.tip();
	const at = (...args) => sh("git", args, f.origin, f.env);
	assert.deepEqual(
		{
			parent: at("rev-parse", `${tip}^`),
			files: at("diff-tree", "--no-commit-id", "--name-only", "-r", tip),
			lock: `${at("show", `${tip}:${LOCK_PATH}`)}\n`,
		},
		{ parent: f.head, files: LOCK_PATH, lock: f.lock },
	);
	assert.match(at("log", "-1", "--format=%B", tip), /\[dependabot skip\]/);
});

test("commit step fails and leaves the branch where it was when the branch moved after checkout", () => {
	const f = pushFixture();
	writeFile(`${f.seed}/CHANGELOG.md`, "moved\n");
	git(f.seed, f.env, "add", "-A");
	git(f.seed, f.env, "commit", "-q", "-m", "dependabot rebased");
	git(f.seed, f.env, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
	const moved = git(f.seed, f.env, "rev-parse", "HEAD");
	const r = f.run();
	assert.deepEqual(
		{ failed: r.status !== 0, tip: f.tip() },
		{ failed: true, tip: moved },
	);
});
