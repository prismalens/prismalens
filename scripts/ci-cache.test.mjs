// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Actions cache budget: only ci.yml's `build` writes caches, turbo entries are capped and
// pruned per ref, Playwright browsers are cached once and restored, and a push to main never
// cancels an older main run's e2e shards.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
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
	assert.deepEqual(step.env, {
		GH_TOKEN: "${{ github.token }}",
		KEEP: MAIN,
		REF: "${{ github.ref }}",
		REPO: "${{ github.repository }}",
	});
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

/** A proofs.yml job that reads the tarball runs on its own pack's or on the caller's. */
const PACKED =
	"(needs.pack.result == 'success' || (needs.pack.result == 'skipped' && inputs.tarballs != '' && inputs.ref == ''))";
const packedIf = (/** @type {string} */ cond) =>
	"${{ !cancelled() && " + PACKED + " && " + cond + " }}";

const READ_JOBS = [
	"changes",
	"test",
	"test-later",
	"pack",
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

test("registry-guard.yml declares workflow-level cache-mode: read", () => {
	assert.equal(workflow("registry-guard.yml")["cache-mode"], "read");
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

const runs = (/** @type {string} */ job) =>
	ci()
		.jobs[job].steps.map((/** @type {any} */ s) => s.run ?? "")
		.join("\n")
		.split("\n");

test("build runs the build and the typecheck of every package as one turbo graph, under the build's warnings gate", () => {
	assert.deepEqual(
		runs("build").filter((l) => /pnpm (build|typecheck|turbo)\b/.test(l)),
		["node scripts/warnings-gate.mjs build -- pnpm build typecheck"],
	);
	// pnpm appends the extra task to the script, so `build` has to end in turbo's task list.
	const { scripts } = JSON.parse(
		readFileSync(join(dir, "..", "..", "package.json"), "utf8"),
	);
	assert.equal(scripts.build, "node scripts/clean-dist.mjs && turbo run build");
});

test("pack replays the build once, before anything reads dist, and packs the app twice from it to compare the bytes", () => {
	const lines = runs("pack").map((l) => l.trim());
	const at = (/** @type {string} */ line) => {
		const found = lines.flatMap((l, i) => (l === line ? [i] : []));
		assert.equal(found.length, 1, line);
		return found[0];
	};
	const order = [
		"pnpm build",
		"node --test packages/agent-adapters/scripts/{pack,bundle,release}.test.mjs",
		"node scripts/pack-cli.mjs --skip-build --out /tmp/tarballs",
		"node packages/agent-adapters/scripts/pack.mjs",
		"node scripts/pack-cli.mjs --skip-build --out /tmp/tarballs-2",
		"cmp /tmp/tarballs/prismalens-*.tgz /tmp/tarballs-2/prismalens-*.tgz",
		"pnpm publint:packed",
	].map(at);
	assert.deepEqual(
		order,
		[...order].sort((a, b) => a - b),
	);
	assert.deepEqual(
		lines.filter((l) => /\bbuild$|pack-cli\.mjs(?!.*--skip-build)/.test(l)),
		["pnpm build"],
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
	const install = (cached, launches) => {
		const r = runStep(
			installStep(),
			{ BROWSERS_CACHED: cached },
			{ pnpm: "exit 0", node: `exit ${launches ? 0 : 1}` },
		);
		assert.equal(r.status, 0, r.stderr);
		return r.calls.filter((c) => c.startsWith("pnpm "));
	};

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

test("a proofs job that builds from source for ci.yml restores that run's build first, and the nightly builds its own", () => {
	const { jobs } = workflow("proofs.yml");
	for (const [id, build] of [
		["update-ownership", "pnpm build"],
		["harness-admission", "pnpm turbo run build --filter=prismalens..."],
		["import-scan-trace", "pnpm turbo run build --filter=prismalens..."],
	]) {
		const { steps } = jobs[id];
		const at = steps.findIndex((s) => s.run === build);
		assert.notEqual(at, -1, `${id} no longer runs ${build}`);
		const { uses, if: when, with: input } = steps[at - 1];
		assert.match(uses, /^actions\/cache\/restore@/, id);
		assert.equal(when, "inputs.ci", id);
		assert.deepEqual(input, {
			path: ".turbo-cache",
			key: "turbo-${{ runner.os }}-${{ github.sha }}",
			"restore-keys": "turbo-${{ runner.os }}-",
		});
	}
});

test("lint restores the build job's turbo cache before it builds the CLI", () => {
	const { steps } = workflow("ci.yml").jobs.lint;
	const at = steps.findIndex((s) =>
		/^pnpm turbo run build --filter=prismalens\.\.\.$/m.test(s.run ?? ""),
	);
	assert.notEqual(at, -1, "lint no longer builds the CLI");
	const { uses, with: input } = steps[at - 1];
	assert.match(uses, /^actions\/cache\/restore@/);
	assert.deepEqual(input, {
		path: ".turbo-cache",
		key: "turbo-${{ runner.os }}-${{ github.sha }}",
		"restore-keys": "turbo-${{ runner.os }}-",
	});
});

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
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.calls.includes("pnpm exec playwright install msedge"), true);
});

test("e2e-browser.yml keys concurrency on the SHA for pushes and the ref otherwise, with a -macos suffix for a call that names macOS legs", () => {
	assert.equal(
		workflow("e2e-browser.yml").concurrency.group,
		"e2e-${{ github.workflow }}-${{ github.event_name == 'push' && github.sha || github.ref }}${{ inputs.macos != '' && inputs.macos != '[]' && '-macos' || '' }}",
	);
	assert.equal(
		workflow("e2e-browser.yml").concurrency["cancel-in-progress"],
		true,
	);
	const nightly = workflow("nightly.yml").jobs;
	assert.deepEqual(
		[
			nightly["windows-journeys"].with.macos,
			nightly["macos-journeys"].with.macos,
		],
		[undefined, "[1, 2]"],
	);
});

test("a ci.yml run, PR or main, leaves macos-tests and macOS/Windows gate-side-checks to the nightly: ci.yml passes ci and nightly.yml keeps the default false", () => {
	const proofs = workflow("proofs.yml");
	const prInput = proofs.on.workflow_call.inputs.ci;
	assert.equal(prInput.type, "boolean");
	assert.equal(prInput.required, false);
	assert.equal(prInput.default, false);

	assert.equal(
		proofs.jobs["macos-tests"].if,
		"inputs.suite == 'macos-tests' || ((inputs.full || inputs.code) && !inputs.ci)",
	);

	const sideChecks = proofs.jobs["gate-side-checks"];
	assert.equal(
		sideChecks.if,
		packedIf("(inputs.full || (inputs.code && !inputs.ci))"),
	);
	assert.equal(sideChecks.strategy["fail-fast"], false);
	assert.equal(
		sideChecks.strategy.matrix.os,
		'${{ fromJSON(inputs.ci && \'["ubuntu-latest"]\' || \'["ubuntu-latest","macos-latest","windows-latest"]\') }}',
	);

	assert.deepEqual(ci().jobs.proofs.with, {
		full: "${{ needs.changes.outputs.full == 'true' }}",
		agents: "${{ needs.changes.outputs.agents == 'true' }}",
		code: "${{ needs.changes.outputs.code == 'true' }}",
		ci: true,
		scan: "${{ needs.changes.outputs.scan == 'true' }}",
		ownership: "${{ needs.changes.outputs.ownership == 'true' }}",
		sim: "${{ needs.changes.outputs.sim == 'true' }}",
		ownership_os: '["ubuntu-latest"]',
		tarballs: "${{ needs.pack.result == 'success' && 'npm-tarballs' || '' }}",
	});

	const nightlyProofs = workflow("nightly.yml").jobs.proofs;
	assert.equal(nightlyProofs.uses, "./.github/workflows/proofs.yml");
	assert.equal(Object.hasOwn(nightlyProofs.with, "ci"), false);
});

test("proofs.yml runs import-scan-trace only when its scan input is true, defaulting to true for nightly, and ci.yml calls proofs when the plan says a proof runs", () => {
	const proofs = workflow("proofs.yml");
	const scanInput = proofs.on.workflow_call.inputs.scan;
	assert.equal(scanInput.type, "boolean");
	assert.equal(scanInput.required, false);
	assert.equal(scanInput.default, true);
	assert.equal(proofs.jobs["import-scan-trace"].if, "inputs.scan");

	const nightlyProofs = workflow("nightly.yml").jobs.proofs;
	assert.equal(nightlyProofs.uses, "./.github/workflows/proofs.yml");
	assert.deepEqual(nightlyProofs.with, { ref: "${{ inputs.ref }}" });

	const ciProofs = ci().jobs.proofs;
	assert.equal(
		ciProofs.if,
		"${{ !cancelled() && needs.changes.outputs.proofs == 'true' }}",
	);
	assert.deepEqual(ciProofs.needs, ["changes", "pack"]);
	assert.equal(
		ciProofs.with.scan,
		"${{ needs.changes.outputs.scan == 'true' }}",
	);
});

test("proofs.yml runs windows-tests beside macos-tests nightly with the api alone on the runner, and the launchd proof as a macOS step of gate-side-checks on full nightly runs", () => {
	const proofs = workflow("proofs.yml");
	const { jobs } = proofs;

	const win = jobs["windows-tests"];
	assert.equal(win["runs-on"], "windows-latest");
	assert.equal(
		win.if,
		"inputs.suite == 'windows-tests' || ((inputs.full || inputs.code) && !inputs.ci)",
	);
	assert.equal(
		jobs["macos-tests"].if,
		"inputs.suite == 'macos-tests' || ((inputs.full || inputs.code) && !inputs.ci)",
	);
	// Only these are manual suite picks; workflow_call has no suite.
	assert.deepEqual(proofs.on.workflow_dispatch.inputs.suite, {
		description: proofs.on.workflow_dispatch.inputs.suite.description,
		type: "choice",
		options: ["windows-tests", "macos-tests", "api-repeat", "launchd-update"],
		default: "windows-tests",
		required: true,
	});
	assert.deepEqual(
		Object.entries(jobs)
			.filter(([, job]) => JSON.stringify(job).includes("inputs.suite"))
			.map(([name]) => name),
		["pack", "macos-tests", "windows-tests", "api-repeat", "launchd-update"],
	);
	assert.equal(jobs["api-repeat"].if, "inputs.suite == 'api-repeat'");
	assert.equal(
		jobs["launchd-update"].if,
		"${{ !cancelled() && needs.pack.result == 'success' && (inputs.suite == 'launchd-update' || (inputs.full && !inputs.ci)) }}",
	);
	assert.deepEqual(jobs["api-repeat"].strategy.matrix.run, [1, 2, 3]);
	assert.equal(Object.hasOwn(proofs.on.workflow_call.inputs, "suite"), false);
	assert.equal(win["timeout-minutes"], 60);
	assert.equal(jobs["macos-tests"]["timeout-minutes"], 75);
	assert.equal(jobs["macos-tests"]["runs-on"], "macos-26-intel");
	assert.equal(
		workflow("e2e-browser.yml").jobs["e2e-macos"]["runs-on"],
		"macos-26-intel",
	);
	const install = win.steps.findIndex(
		(st) => st.run === "pnpm install --frozen-lockfile",
	);
	const test = win.steps.findIndex(
		(st) =>
			st.run ===
			"pnpm turbo run test --continue --log-order=stream --concurrency=2 --filter=!prismalens",
	);
	assert.equal(install >= 0 && test > install, true);
	const temp = { TEMP: "${{ runner.temp }}", TMP: "${{ runner.temp }}" };
	assert.deepEqual(win.steps[test].env, temp);
	// The registry kernel is no workspace package, so turbo's test run does not reach it.
	assert.deepEqual(win.steps[test + 1], {
		name: "Test the registry kernel",
		if: "${{ !cancelled() }}",
		env: temp,
		run: "pnpm test:registry",
	});
	// The api's suite runs after the rest, alone, even when the rest failed.
	assert.deepEqual(win.steps[test + 2], {
		name: "Test the api, alone on the runner",
		if: "${{ !cancelled() }}",
		env: temp,
		run: "pnpm turbo run test --log-order=stream --filter=prismalens",
	});
	assert.equal(
		jobs["macos-tests"].steps.find((st) => st.name === "Test").env,
		undefined,
	);
	assert.equal(
		jobs["macos-tests"].steps.some(
			(st) =>
				st.run ===
				"pnpm turbo run test --continue --concurrency=2 --filter=!prismalens",
		),
		true,
	);
	assert.deepEqual(jobs["macos-tests"].steps.at(-2), {
		name: "Test the registry kernel",
		if: "${{ !cancelled() }}",
		run: "pnpm test:registry",
	});
	assert.deepEqual(jobs["macos-tests"].steps.at(-1), {
		name: "Test the api, alone on the runner",
		if: "${{ !cancelled() }}",
		run: "pnpm turbo run test --filter=prismalens",
	});

	// No separate launchd job: its command is a macOS-only step of the side checks' own matrix leg.
	assert.equal(Object.hasOwn(jobs, "packed-service-launchd"), false);
	const sideChecks = jobs["gate-side-checks"];
	const launchdCommand = "node scripts/lib/service-proof-launchd.mjs tarballs";
	const launchd = sideChecks.steps.filter((st) => st.run === launchdCommand);
	assert.equal(launchd.length, 1);
	assert.equal(
		launchd[0].if,
		"${{ !cancelled() && runner.os == 'macOS' && inputs.full && !inputs.ci }}",
	);
	const schtasks = sideChecks.steps.filter(
		(st) => st.run === "node scripts/lib/service-proof-schtasks.mjs tarballs",
	);
	assert.equal(schtasks.length, 1);
	assert.equal(
		schtasks[0].if,
		"${{ !cancelled() && runner.os == 'Windows' && inputs.full && !inputs.ci }}",
	);
	// The real side checks still run on every leg, unconditionally, and before the launchd step.
	const real = sideChecks.steps.findIndex((st) =>
		st.run?.includes(
			'node scripts/gate-side-checks.mjs --no-skip --tarball "$(ls tarballs/prismalens-[0-9]*.tgz | head -1)"',
		),
	);
	assert.equal(real >= 0, true);
	assert.equal(sideChecks.steps[real].if, undefined);
	assert.equal(sideChecks.steps.indexOf(launchd[0]) > real, true);

	// macos-tests (Intel) blocks the nightly draft through proofs; the macOS journeys only report.
	const night = workflow("nightly.yml").jobs;
	assert.equal(night["nightly-draft"].needs, "proofs");
	assert.match(
		night["nightly-draft"].if,
		/^needs\.proofs\.result == 'success' && \(/,
	);
	assert.equal(
		workflow("e2e-browser.yml").jobs["e2e-macos"].strategy["max-parallel"],
		1,
	);
	assert.equal(
		workflow("e2e-browser.yml").jobs["e2e-macos"].strategy["fail-fast"],
		false,
	);
	assert.equal(
		existsSync(join(dir, "..", "..", "scripts/lib/service-proof-launchd.mjs")),
		true,
	);
});
