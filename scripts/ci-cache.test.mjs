// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Actions cache budget: only ci.yml's `build` writes caches, turbo entries are capped and
// pruned per ref, Playwright browsers are cached once and restored, and a push to main never
// cancels an older main run's e2e shards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const dir = join(import.meta.dirname, "..", ".github", "workflows");
const workflow = (name) => parse(readFileSync(join(dir, name), "utf8"));
const ci = () => workflow("ci.yml");

const MAIN = "${{ github.ref == 'refs/heads/main' && 3 || 1 }}";
const BROWSER_KEY =
	"playwright-chromium-${{ runner.os }}-${{ steps.playwright.outputs.version }}";

/** Runs a step's script under bash with stub commands; returns status, stdout, stderr and the stub call log. */
function runStep(step, env, stubs) {
	const root = mkdtempSync(join(tmpdir(), "pl-cache-"));
	const bin = join(root, "bin");
	mkdirSync(bin);
	const log = join(root, "calls.log");
	writeFileSync(log, "");
	for (const [name, script] of Object.entries(stubs)) {
		writeFileSync(
			join(bin, name),
			`#!/usr/bin/env bash\necho "${name} $*" >> "$CALL_LOG"\n${script}\n`,
		);
		chmodSync(join(bin, name), 0o755);
	}
	const r = spawnSync("bash", ["-e", "-c", step.run], {
		encoding: "utf8",
		env: {
			...process.env,
			...env,
			CALL_LOG: log,
			PATH: `${bin}${delimiter}${process.env.PATH}`,
		},
	});
	const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
	return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

test("ci.yml caps turbo's local cache at TURBO_CACHE_MAX_SIZE 50MB", () => {
	assert.equal(ci().env?.TURBO_CACHE_MAX_SIZE, "50MB");
});

test("prune-turbo-caches needs build, holds only actions: write, runs no uses: step and is outside ci-gate", () => {
	const { jobs } = ci();
	const job = jobs["prune-turbo-caches"];
	assert.ok(job, "ci.yml has no prune-turbo-caches job");
	assert.deepEqual([job.needs].flat(), ["build"]);
	assert.deepEqual(job.permissions, { actions: "write" });
	assert.deepEqual(
		job.steps.filter((s) => s.uses).map((s) => s.uses),
		[],
	);
	assert.equal(job.steps.filter((s) => s.run).length, 1);
	assert.equal(
		[jobs["ci-gate"].needs].flat().includes("prune-turbo-caches"),
		false,
	);
});

test("prune-turbo-caches keeps 3 turbo entries on main and 1 elsewhere, reading GH_TOKEN, REPO and REF", () => {
	const step = ci().jobs["prune-turbo-caches"].steps.find((s) => s.run);
	assert.equal(step.env.KEEP, MAIN);
	assert.deepEqual(Object.keys(step.env).sort(), [
		"GH_TOKEN",
		"KEEP",
		"REF",
		"REPO",
	]);
});

test("prune-turbo-caches lists the ref's newest 100 turbo- entries past KEEP and deletes each, warning on a failed delete and exiting 0", () => {
	const step = ci().jobs["prune-turbo-caches"].steps.find((s) => s.run);
	const r = runStep(
		step,
		{
			GH_TOKEN: "t",
			REPO: "prismalens/prismalens",
			REF: "refs/pull/7/merge",
			KEEP: "1",
		},
		{
			gh: `if [ "$1 $2" = "cache list" ]; then printf '11\\n12\\n13\\n'; fi
if [ "$1 $2 $3" = "cache delete 12" ]; then echo "HTTP 404" >&2; exit 1; fi`,
		},
	);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		"gh cache list -R prismalens/prismalens --ref refs/pull/7/merge --key turbo- --sort created_at --order desc --limit 100 --json id --jq .[1:] | .[].id",
		"gh cache delete 11 -R prismalens/prismalens",
		"gh cache delete 12 -R prismalens/prismalens",
		"gh cache delete 13 -R prismalens/prismalens",
	]);
	assert.match(r.stdout + r.stderr, /::warning::[^\n]*12/);
});

const READ_JOBS = [
	"changes",
	"test",
	"test-later",
	"pack",
	"packed-upgrade-smoke",
	"lint",
	"e2e",
	"proofs",
];

test("ci.yml's cache-reading jobs declare cache-mode: read and build declares no read cap", () => {
	const { jobs } = ci();
	assert.deepEqual(
		Object.fromEntries(READ_JOBS.map((id) => [id, jobs[id]?.["cache-mode"]])),
		Object.fromEntries(READ_JOBS.map((id) => [id, "read"])),
	);
	assert.equal(jobs.build["cache-mode"], undefined);
});

test("every ci.yml job but build that caches or calls a reusable workflow declares cache-mode: read", () => {
	const { jobs } = ci();
	const touches = (job) =>
		typeof job.uses === "string" ||
		(job.steps ?? []).some(
			(s) =>
				/^actions\/cache(\/|@)/.test(s.uses ?? "") ||
				(/^actions\/setup-node@/.test(s.uses ?? "") &&
					s.with?.cache !== undefined),
		);
	const unread = Object.entries(jobs)
		.filter(
			([id, job]) =>
				id !== "build" && touches(job) && job["cache-mode"] !== "read",
		)
		.map(([id]) => id);
	assert.deepEqual(unread, []);
});

test("registry-guard.yml and sim-report.yml declare workflow-level cache-mode: read", () => {
	assert.deepEqual(
		["registry-guard.yml", "sim-report.yml"].map(
			(f) => workflow(f)["cache-mode"],
		),
		["read", "read"],
	);
});

test("no workflow sets cache-mode from an expression", () => {
	const found = [];
	for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)))
		readFileSync(join(dir, file), "utf8")
			.split("\n")
			.forEach((line, i) => {
				if (/^\s*cache-mode:.*\$\{\{/.test(line))
					found.push(`${file}:${i + 1}`);
			});
	assert.deepEqual(found, []);
});

test("build saves the pnpm store only on main and restores it elsewhere from pnpm store path", () => {
	const steps = ci().jobs.build.steps;
	const node = steps.find((s) => /^actions\/setup-node@/.test(s.uses ?? ""));
	assert.equal(
		node.with.cache,
		"${{ github.ref == 'refs/heads/main' && 'pnpm' || '' }}",
	);
	const restore = steps.find(
		(s) =>
			/^actions\/cache\/restore@/.test(s.uses ?? "") &&
			/pnpm/.test(s.with?.key ?? ""),
	);
	assert.ok(restore, "build has no pnpm store restore step");
	assert.equal(restore.if, "github.ref != 'refs/heads/main'");
	assert.equal(
		restore.with.key,
		"node-cache-${{ runner.os }}-x64-pnpm-${{ hashFiles('pnpm-lock.yaml') }}",
	);
	assert.equal(
		restore.with["restore-keys"].trim(),
		"node-cache-${{ runner.os }}-x64-pnpm-",
	);
	const pathStep = steps.find((s) =>
		/pnpm store path --silent/.test(s.run ?? ""),
	);
	assert.ok(pathStep, "build never runs pnpm store path --silent");
	assert.equal(pathStep.if, "github.ref != 'refs/heads/main'");
	assert.match(
		restore.with.path,
		new RegExp(`steps\\.${pathStep.id}\\.outputs\\.`),
	);
	assert.deepEqual(
		steps.filter(
			(s) =>
				/^actions\/cache(\/save)?@/.test(s.uses ?? "") &&
				/pnpm/.test(s.with?.key ?? ""),
		),
		[],
	);
});

const versionStep = (steps) => steps.find((s) => s.id === "playwright");

test("build caches Playwright Chromium under its resolved version and installs only on a miss", () => {
	const steps = ci().jobs.build.steps;
	assert.ok(versionStep(steps), "build has no step id playwright");
	assert.match(versionStep(steps).run, /@playwright\/test/);
	const cache = steps.find(
		(s) => /^actions\/cache@/.test(s.uses ?? "") && s.with?.key === BROWSER_KEY,
	);
	assert.ok(cache, "build has no saving browser cache");
	assert.equal(cache.with.path, "~/.cache/ms-playwright");
	const install = steps.find((s) =>
		/playwright install chromium/.test(s.run ?? ""),
	);
	assert.ok(install, "build never installs chromium");
	assert.equal(install.if, `steps.${cache.id}.outputs.cache-hit != 'true'`);
});

const RESTORERS = [
	["e2e-browser.yml", "e2e"],
	["e2e-browser-mobile.yml", "responsive"],
	["proofs.yml", "sim-specs"],
];

for (const [file, jobId] of RESTORERS) {
	const steps = () => workflow(file).jobs[jobId].steps;
	const installStep = () =>
		steps().find((s) => /playwright install chromium/.test(s.run ?? ""));

	test(`${file} ${jobId} restores browsers (id browsers) under the build's key and passes cache-hit as BROWSERS_CACHED`, () => {
		const browsers = steps().find((s) => s.id === "browsers");
		assert.ok(browsers, "no step id browsers");
		assert.match(browsers.uses, /^actions\/cache\/restore@/);
		assert.equal(browsers.with.key, BROWSER_KEY);
		assert.equal(browsers.with.path, "~/.cache/ms-playwright");
		assert.match(versionStep(steps()).run, /@playwright\/test/);
		assert.equal(
			installStep().env?.BROWSERS_CACHED,
			"${{ steps.browsers.outputs.cache-hit }}",
		);
	});

	// fake node: exit 0 means chromium launches.
	const install = (cached, launches) =>
		runStep(
			installStep(),
			{ BROWSERS_CACHED: cached },
			{ pnpm: "exit 0", node: `exit ${launches ? 0 : 1}` },
		).calls.filter((c) => c.startsWith("pnpm "));

	test(`${file} ${jobId} skips the chromium download and apt when the cache hit and chromium launches`, () => {
		assert.deepEqual(
			install("true", true).filter((c) => !/msedge/.test(c)),
			[],
		);
	});

	test(`${file} ${jobId} downloads chromium on a cache miss and runs no apt when it launches`, () => {
		assert.deepEqual(
			install("", true).filter((c) => !/msedge/.test(c)),
			["pnpm exec playwright install chromium"],
		);
	});

	test(`${file} ${jobId} runs install-deps only when chromium fails to launch`, () => {
		assert.deepEqual(
			install("true", false).filter((c) => !/msedge/.test(c)),
			["pnpm exec playwright install-deps chromium"],
		);
	});
}

test("proofs.yml sim-specs still installs msedge when Edge fails to launch", () => {
	const step = workflow("proofs.yml").jobs["sim-specs"].steps.find((s) =>
		/playwright install msedge/.test(s.run ?? ""),
	);
	assert.ok(step, "sim-specs no longer installs msedge");
	const r = runStep(
		step,
		{ BROWSERS_CACHED: "true" },
		{ pnpm: "exit 0", node: "exit 1" },
	);
	assert.equal(r.calls.includes("pnpm exec playwright install msedge"), true);
});

test("e2e-browser.yml keys concurrency on the SHA for pushes and the ref otherwise", () => {
	assert.equal(
		workflow("e2e-browser.yml").concurrency.group,
		"e2e-${{ github.workflow }}-${{ github.event_name == 'push' && github.sha || github.ref }}",
	);
});

test("proofs.yml runs macOS tests on full or non-PR code runs while sim-specs and pack keep full or code", () => {
	const { jobs } = workflow("proofs.yml");
	assert.equal(
		jobs["macos-tests"].if,
		"inputs.full || (inputs.code && github.event_name != 'pull_request')",
	);
	assert.equal(jobs["sim-specs"].if, "inputs.full || inputs.code");
	assert.equal(jobs.pack.if, "inputs.full || inputs.code");
});

test("ci.yml's proofs job condition is unchanged, so a push to main still runs macOS", () => {
	assert.equal(
		ci().jobs.proofs.if,
		"needs.changes.outputs.draft != 'true' && (needs.changes.outputs.full == 'true' || needs.changes.outputs.agents == 'true' || needs.changes.outputs.code == 'true')",
	);
});
