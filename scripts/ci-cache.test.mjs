// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Actions cache budget: only ci.yml's `build` writes caches, turbo entries are capped and
// pruned per ref, Playwright browsers are cached once and restored, and a push to main never
// cancels an older main run's e2e shards.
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

test("e2e-browser.yml keys concurrency on the SHA for pushes and the ref otherwise", () => {
	assert.equal(
		workflow("e2e-browser.yml").concurrency.group,
		"e2e-${{ github.workflow }}-${{ github.event_name == 'push' && github.sha || github.ref }}",
	);
});

test("pull requests skip macos-tests and macOS/Windows gate-side-checks in proofs.yml while ci.yml passes pull_request and nightly.yml keeps the default false", () => {
	const proofs = workflow("proofs.yml");
	const prInput = proofs.on.workflow_call.inputs.pull_request;
	assert.equal(prInput.type, "boolean");
	assert.equal(prInput.required, false);
	assert.equal(prInput.default, false);

	assert.equal(
		proofs.jobs["macos-tests"].if,
		"(inputs.full || inputs.code) && !inputs.pull_request",
	);

	const sideChecks = proofs.jobs["gate-side-checks"];
	assert.equal(
		sideChecks.if,
		"inputs.full || (inputs.code && !inputs.pull_request)",
	);
	assert.equal(sideChecks.strategy["fail-fast"], false);
	assert.equal(
		sideChecks.strategy.matrix.os,
		'${{ fromJSON(inputs.pull_request && \'["ubuntu-latest"]\' || \'["ubuntu-latest","macos-latest","windows-latest"]\') }}',
	);

	assert.deepEqual(ci().jobs.proofs.with, {
		full: "${{ needs.changes.outputs.full == 'true' }}",
		agents: "${{ needs.changes.outputs.agents == 'true' }}",
		code: "${{ needs.changes.outputs.code == 'true' && needs.changes.outputs.draft != 'true' }}",
		pull_request: "${{ github.event_name == 'pull_request' }}",
		scan: "${{ needs.changes.outputs.scan == 'true' }}",
		windows_import: "${{ needs.changes.outputs.windows_import == 'true' }}",
	});

	const nightlyProofs = workflow("nightly.yml").jobs.proofs;
	assert.equal(nightlyProofs.uses, "./.github/workflows/proofs.yml");
	assert.equal(Object.hasOwn(nightlyProofs.with, "pull_request"), false);
});

test("proofs.yml runs import-scan-trace only when its scan input is true, defaulting to true for nightly, and ci.yml calls proofs when the plan says scan", () => {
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
		"(needs.changes.outputs.draft != 'true' && (needs.changes.outputs.full == 'true' || needs.changes.outputs.agents == 'true' || needs.changes.outputs.code == 'true' || needs.changes.outputs.scan == 'true')) || needs.changes.outputs.windows_import == 'true'",
	);
	assert.equal(
		ciProofs.with.scan,
		"${{ needs.changes.outputs.scan == 'true' }}",
	);
});

test("proofs.yml runs windows-tests beside macos-tests on main only, packed-service-launchd on full main runs, and upgrade-chain on the side-checks OS matrix", () => {
	const { jobs } = workflow("proofs.yml");

	const win = jobs["windows-tests"];
	assert.equal(win["runs-on"], "windows-latest");
	assert.equal(win.if, jobs["macos-tests"].if);
	assert.equal(win.if, "(inputs.full || inputs.code) && !inputs.pull_request");
	assert.equal(win["timeout-minutes"], 60);
	assert.equal(jobs["macos-tests"]["timeout-minutes"], 30);
	const install = win.steps.findIndex(
		(st) => st.run === "pnpm install --frozen-lockfile",
	);
	const test = win.steps.findIndex(
		(st) =>
			st.run ===
			"pnpm turbo run test --continue --log-order=stream --concurrency=2",
	);
	assert.equal(install >= 0 && test > install, true);
	assert.deepEqual(win.steps[test].env, {
		TEMP: "${{ runner.temp }}",
		TMP: "${{ runner.temp }}",
	});
	assert.equal(
		jobs["macos-tests"].steps.find((st) => st.name === "Test").env,
		undefined,
	);
	assert.equal(
		jobs["macos-tests"].steps.some(
			(st) => st.run === "pnpm turbo run test --concurrency=2",
		),
		true,
	);

	const launchd = jobs["packed-service-launchd"];
	assert.equal(launchd["runs-on"], "macos-latest");
	assert.equal(launchd.needs, "pack");
	assert.equal(launchd.if, "inputs.full && !inputs.pull_request");
	assert.equal(
		launchd.steps.some(
			(st) => st.run === "node scripts/lib/service-proof-launchd.mjs tarballs",
		),
		true,
	);
	assert.equal(
		existsSync(join(dir, "..", "..", "scripts/lib/service-proof-launchd.mjs")),
		true,
	);

	const chain = jobs["upgrade-chain"];
	assert.equal(chain.if, "inputs.full");
	assert.equal(chain["runs-on"], "${{ matrix.os }}");
	assert.equal(chain.strategy["fail-fast"], false);
	assert.equal(
		chain.strategy.matrix.os,
		jobs["gate-side-checks"].strategy.matrix.os,
	);
	assert.equal(chain.defaults.run.shell, "bash");
	assert.equal(
		chain.name,
		"Tarball: every published release upgrades to it (${{ matrix.os }})",
	);
	assert.equal(
		chain.steps.some(
			(st) => st.run === "node scripts/packed-upgrade-chain.mjs tarballs",
		),
		true,
	);
});

test("proofs.yml's windows-import job runs only the project-import specs on Windows when its windows_import input is true, which nightly never passes", () => {
	const proofs = workflow("proofs.yml");
	const input = proofs.on.workflow_call.inputs.windows_import;
	assert.equal(input.type, "boolean");
	assert.equal(input.required, false);
	assert.equal(input.default, false);

	const job = proofs.jobs["windows-import"];
	assert.equal(job.name, "Import specs (windows-latest)");
	assert.equal(job.if, "inputs.windows_import");
	assert.equal(job["runs-on"], "windows-latest");
	const last = job.steps.at(-1);
	assert.deepEqual(last.env, {
		TEMP: "${{ runner.temp }}",
		TMP: "${{ runner.temp }}",
	});
	assert.equal(
		last.run,
		"pnpm turbo run test --filter=@prismalens/api --log-order=stream -- src/modules/repositories/import",
	);

	const nightlyProofs = workflow("nightly.yml").jobs.proofs;
	assert.equal(Object.hasOwn(nightlyProofs.with, "windows_import"), false);
});

/** Runs the `CI gate` assertion over a `needs` object and returns its exit status and what it printed. */
function runGate(results, outputs) {
	const step = ci().jobs["ci-gate"].steps.find(
		(s) => s.name === "Assert every required job succeeded",
	);
	const needs = Object.fromEntries(
		Object.entries(results).map(([k, result]) => [k, { result }]),
	);
	needs.changes.outputs = outputs;
	const tmp = mkdtempSync(join(tmpdir(), "pl-gate-"));
	const bin = join(tmp, "bin");
	mkdirSync(bin);
	// The failed-job report calls the API; the assertion under test is the jq above it.
	writeFileSync(join(bin, "node"), "#!/usr/bin/env bash\nexit 0\n");
	chmodSync(join(bin, "node"), 0o755);
	const r = spawnSync("bash", ["-c", step.run], {
		encoding: "utf8",
		env: {
			...process.env,
			NEEDS_JSON: JSON.stringify(needs),
			PATH: `${bin}${delimiter}${process.env.PATH}`,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const GATE_RESULTS = {
	changes: "success",
	build: "success",
	test: "success",
	"test-later": "success",
	pack: "success",
	"packed-smoke": "success",
	"packed-intake": "skipped",
	"packed-upgrade-smoke": "skipped",
	lint: "success",
	e2e: "skipped",
	installer: "skipped",
	proofs: "skipped",
};
const GATE_PLAN = {
	skip: "false",
	code: "false",
	e2e: "false",
	intake: "false",
	full: "false",
	agents: "false",
	scan: "false",
	windows_import: "false",
	installer: "false",
	defer: "false",
	draft: "false",
};

test("CI gate lets `proofs` be skipped only while the plan says windows_import is false", () => {
	const none = runGate(GATE_RESULTS, GATE_PLAN);
	assert.equal(none.status, 0, none.out);
	for (const windows_import of ["true", "", undefined]) {
		const r = runGate(GATE_RESULTS, { ...GATE_PLAN, windows_import });
		assert.equal(r.status, 1, String(windows_import));
		assert.match(r.out, /did not succeed: proofs=skipped\n/);
	}
	const withoutKey = { ...GATE_PLAN };
	delete withoutKey.windows_import;
	const absent = runGate(GATE_RESULTS, withoutKey);
	assert.equal(absent.status, 1, absent.out);
	assert.match(absent.out, /did not succeed: proofs=skipped\n/);
});

test("CI gate accepts a draft's skipped `proofs` only with windows_import false, and a ran-and-green one with it true", () => {
	const draft = { ...GATE_PLAN, code: "true", draft: "true" };
	const results = {
		...GATE_RESULTS,
		"test-later": "skipped",
		pack: "skipped",
		"packed-smoke": "skipped",
	};
	const ok = runGate(results, { ...draft, windows_import: "false" });
	assert.equal(ok.status, 0, ok.out);
	const red = runGate(results, { ...draft, windows_import: "true" });
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /did not succeed: proofs=skipped\n/);
	const ran = runGate(
		{ ...results, proofs: "success" },
		{ ...draft, windows_import: "true" },
	);
	assert.equal(ran.status, 0, ran.out);
	const failed = runGate(
		{ ...results, proofs: "failure" },
		{ ...draft, windows_import: "true" },
	);
	assert.equal(failed.status, 1, failed.out);
	assert.match(failed.out, /did not succeed: proofs=failure\n/);
});
