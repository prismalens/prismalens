// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release and nightly workflows' decision scripts, run as bash with gh, npm and node
// stubbed: what a cancelled nightly stage reports, which release takes `latest`, and that two
// overlapping releases never hand npm's `latest` back to the older one (#717).
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, matchesGlob } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import {
	attachedNames,
	desktopNames,
	NIGHTLY_NATIVE_NOTE,
	payloadNames,
} from "./release-artifacts.mjs";
import { formatReleaseNotes } from "./release-notes.mjs";
import {
	publishingJobs,
	unexpectedPublishers,
} from "./workflow-publishers.mjs";

const workflow = (name) =>
	parse(
		readFileSync(
			new URL(`../.github/workflows/${name}`, import.meta.url),
			"utf8",
		),
	);

test("scheduled and manual publishing nightlies share a queued workflow group", () => {
	assert.deepEqual(workflow("nightly.yml").concurrency, {
		group:
			"${{ github.event_name == 'workflow_dispatch' && !inputs.publish && format('nightly-{0}', inputs.ref || github.ref) || 'nightly' }}",
		"cancel-in-progress": false,
		queue: "max",
	});
});

/** Runs one step's script with `env` and stub commands; returns its GITHUB_OUTPUT and stdout. */
function runStep(step, env, stubs = {}, cwd = undefined) {
	const dir = mkdtempSync(join(tmpdir(), "pl-step-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	for (const [name, script] of Object.entries(stubs)) {
		writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const output = join(dir, "output");
	writeFileSync(output, "");
	// Git for Windows' bin\bash.exe puts /usr/bin first, which would outrank a stub named
	// like a tool there (sh, uname), so the stubs go first again inside bash.
	const r = spawnSync(
		"bash",
		["-e", "-c", `PATH="$(cd "$STEP_STUBS" && pwd):$PATH"\n${step.run}`],
		{
			cwd,
			encoding: "utf8",
			env: {
				...process.env,
				...env,
				GITHUB_OUTPUT: output,
				GITHUB_REPOSITORY: "prismalens/prismalens",
				PATH: `${bin}${delimiter}${process.env.PATH}`,
				STEP_STUBS: bin,
			},
		},
	);
	assert.equal(r.status, 0, r.stderr);
	return { out: readFileSync(output, "utf8"), stdout: r.stdout };
}

test("a cancelled or failed nightly stage is the publish result the tracking issue reads", () => {
	const step = workflow("nightly.yml").jobs.report.steps.find(
		(s) => s.id === "publication",
	);
	const result = (stages, publish) =>
		runStep(step, { STAGES: stages, PUBLISH: publish }).out.trim();
	assert.equal(
		result("success cancelled skipped", "skipped"),
		"result=cancelled",
	);
	assert.equal(result("success success failure", "skipped"), "result=failure");
	assert.equal(
		result("cancelled failure skipped", "skipped"),
		"result=cancelled",
	);
	assert.equal(result("success success success", "success"), "result=success");
	assert.equal(result("skipped skipped skipped", "skipped"), "result=skipped");
});

// A failed `live-pack` skips `packed-intake-live`; `report` must still see the failure (#1197 review).
test("the tracking issue waits on every live job and stays open when one failed", () => {
	const { jobs } = workflow("nightly.yml");
	const live = Object.keys(jobs).filter((k) =>
		String(jobs[k].name).startsWith("Live:"),
	);
	assert.deepEqual(live.sort(), [
		"harness-admission-live",
		"live-pack",
		"packed-intake-live",
	]);
	const step = jobs.report.steps.find((s) => s.id === "night");
	for (const job of live) {
		assert.ok(jobs.report.needs.includes(job), `report.needs lacks ${job}`);
		assert.ok(
			step.env.LIVE.includes(`needs.${job}.result`),
			`LIVE lacks ${job}`,
		);
	}
	// The pack job failed, its dependant was skipped, the rest passed: the issue is not closed.
	const dir = mkdtempSync(join(tmpdir(), "pl-report-"));
	const run = (liveResults) =>
		runStep(
			step,
			{
				PROOFS: "success",
				WINDOWS: "success",
				PUBLISH: "skipped",
				LIVE: liveResults,
				RUNNER_TEMP: dir,
				REPO: "prismalens/prismalens",
				RUN_URL: "u",
				RUN_ID: "1",
			},
			{ gh: "true" },
		).out;
	assert.match(run("failure skipped success"), /^ok=false$/m);
	assert.match(run("success success success"), /^ok=true$/m);
});

// #1334 L3-06: a night counts toward the 10 Windows nights only when its Windows journeys ran green.
test("nightly runs the Windows basic journeys and the crash-reopen journey at its ref, and a red Windows leg keeps the issue open", () => {
	const { jobs } = workflow("nightly.yml");
	const win = jobs["windows-journeys"];
	assert.equal(win.uses, "./.github/workflows/e2e-browser.yml");
	assert.equal(win.if, jobs.proofs.if);
	assert.deepEqual(win.with, {
		ref: "${{ inputs.ref }}",
		linux: "[]",
		windows: "[1, 2, 3, 4]",
		windows_specs: "e2e/journeys/restart-reopen.spec.ts",
	});
	const called = workflow("e2e-browser.yml");
	for (const input of Object.keys(win.with))
		assert.ok(
			Object.hasOwn(called.on.workflow_call.inputs, input),
			`e2e-browser.yml takes no ${input}`,
		);
	const checkout = called.jobs["e2e-windows"].steps.find((s) =>
		String(s.uses).startsWith("actions/checkout@"),
	);
	assert.deepEqual(checkout.with, { ref: "${{ inputs.ref }}" });
	const journeys = called.jobs["e2e-windows"].steps.find(
		(s) => s.name === "Run the basic journeys",
	);
	assert.equal(journeys.env.ALSO, "${{ inputs.windows_specs }}");
	// The basic journeys run on every leg; the chromium project excludes their spec.
	assert.match(journeys.run, /test:e2e --project=basic-journeys \$\{ALSO:\+/);
	assert.match(
		journeys.run,
		/\$\{ALSO:\+--project=chromium e2e\/journeys\/basic-journeys\.spec\.ts \$ALSO\}/,
	);

	assert.ok(jobs.report.needs.includes("windows-journeys"));
	const step = jobs.report.steps.find((s) => s.id === "night");
	assert.equal(step.env.WINDOWS, "${{ needs.windows-journeys.result }}");
	const dir = mkdtempSync(join(tmpdir(), "pl-report-"));
	const run = (windows) =>
		runStep(
			step,
			{
				PROOFS: "success",
				WINDOWS: windows,
				PUBLISH: "skipped",
				LIVE: "success success success",
				RUNNER_TEMP: dir,
				REPO: "prismalens/prismalens",
				RUN_URL: "u",
				RUN_ID: "1",
			},
			{ gh: "true" },
		).out;
	assert.match(run("failure"), /^ok=false$/m);
	assert.match(run("cancelled"), /^ok=false$/m);
	assert.match(run("success"), /^ok=true$/m);
	assert.match(run("success"), /the Windows journeys `success`/);
});

test("nightly runs the macOS basic journeys that left the push to main at its ref, and a red macOS leg keeps the issue open", () => {
	const { jobs } = workflow("nightly.yml");
	assert.deepEqual(jobs["macos-journeys"].with, {
		ref: "${{ inputs.ref }}",
		linux: "[]",
		windows: "[]",
		macos: "[1, 2]",
	});
	assert.equal(jobs["macos-journeys"].if, jobs.proofs.if);
	assert.deepEqual(workflow("ci.yml").jobs.e2e.with, {
		linux: "${{ needs.changes.outputs.e2e_linux }}",
		area_bins: "${{ needs.changes.outputs.e2e_bins }}",
		selection: "${{ needs.changes.outputs.e2e_selection }}",
	});
	const checkout = workflow("e2e-browser.yml").jobs["e2e-macos"].steps.find(
		(s) => String(s.uses).startsWith("actions/checkout@"),
	);
	assert.deepEqual(checkout.with, { ref: "${{ inputs.ref }}" });
	assert.ok(jobs.report.needs.includes("macos-journeys"));
	const step = jobs.report.steps.find((s) => s.id === "night");
	assert.equal(step.env.MACOS, "${{ needs.macos-journeys.result }}");
	const dir = mkdtempSync(join(tmpdir(), "pl-report-"));
	const run = (macos) =>
		runStep(
			step,
			{
				PROOFS: "success",
				WINDOWS: "success",
				MACOS: macos,
				PUBLISH: "skipped",
				LIVE: "success success success",
				RUNNER_TEMP: dir,
				REPO: "prismalens/prismalens",
				RUN_URL: "u",
				RUN_ID: "1",
			},
			{ gh: "true" },
		).out;
	assert.match(run("failure"), /^ok=false$/m);
	assert.match(run("cancelled"), /^ok=false$/m);
	assert.match(run("success"), /^ok=true$/m);
	assert.match(run("failure"), /the macOS journeys `failure`/);
});

test("a night with NIGHTLY_ENABLED unset says it was skipped and touches no issue", () => {
	const { jobs } = workflow("nightly.yml");
	const gate = jobs.report.steps.find((s) => s.id === "gate");
	const dir = mkdtempSync(join(tmpdir(), "pl-gate-"));
	const summary = join(dir, "summary.md");
	const env = { EVENT: "schedule", GITHUB_STEP_SUMMARY: summary };
	const unset = runStep(gate, { ...env, ENABLED: "" });
	assert.match(unset.out, /^skipped=true$/m);
	assert.match(readFileSync(summary, "utf8"), /NIGHTLY_ENABLED is "unset"/);
	assert.doesNotMatch(
		runStep(gate, { ...env, ENABLED: "true" }).out,
		/skipped/,
	);
	assert.doesNotMatch(
		runStep(gate, { ...env, EVENT: "workflow_dispatch", ENABLED: "" }).out,
		/skipped/,
	);
	assert.equal(jobs.report.if, "always()");
	const reporter = jobs.report.steps.find(
		(s) => s.uses === "./.github/actions/report-failure",
	);
	assert.equal(reporter.if, "steps.gate.outputs.skipped != 'true'");
});

test("a release takes `latest` only if it is the newest when it is promoted", () => {
	const step = workflow("release.yml").jobs["publish-release"].steps.find(
		(s) => s.id === "latest",
	);
	const latest = (current, version) =>
		runStep(
			step,
			{ VERSION: version, GH_TOKEN: "x" },
			{ gh: `echo "${current}"` },
		).out.trim();
	assert.equal(latest("v0.5.7", "0.5.6"), "latest=false");
	assert.equal(latest("v0.5.6", "0.5.7"), "latest=true");
	assert.equal(latest("", "0.5.7"), "latest=true");
});

test("npm's dist-tag is `previous` when npm already has a newer latest", () => {
	const step = workflow("release.yml").jobs.npm.steps.find((s) =>
		String(s.run).includes("pack-launcher.mjs --publish"),
	);
	const tag = (npmLatest, latest, version) =>
		runStep(
			step,
			{ LATEST: latest, VERSION: version, TARBALL: "launcher/pl.tgz" },
			{ npm: `echo "${npmLatest}"`, node: 'echo "$@"' },
		).stdout.trim();
	const publish =
		"scripts/pack-launcher.mjs --publish --tarball launcher/pl.tgz";
	assert.equal(tag("0.5.7", "true", "0.5.6"), `${publish} --tag previous`);
	assert.equal(tag("0.5.5", "true", "0.5.6"), `${publish} --tag latest`);
	assert.equal(tag("0.5.5", "false", "0.5.6"), `${publish} --tag previous`);
});

/** Runs `step` as bash with `env` and the stub commands in `bin`; resolves to its exit status. */
const runBash = (step, env, bin) =>
	new Promise((done) => {
		const child = spawn("bash", ["-e", "-c", step.run], {
			stdio: ["ignore", "ignore", "inherit"],
			env: {
				...process.env,
				...env,
				PATH: `${bin}${delimiter}${process.env.PATH}`,
			},
		});
		child.on("exit", done);
	});

test("two overlapping releases leave npm's latest on the newer one", async () => {
	const job = workflow("release.yml").jobs.npm;
	// GitHub queues jobs whose concurrency group is the same; others run at once.
	const group = (ref) =>
		job.concurrency &&
		String(job.concurrency.group ?? job.concurrency).replaceAll(
			"${{ github.ref }}",
			ref,
		);
	const queued =
		Boolean(group("refs/heads/main")) &&
		group("refs/heads/main") === group("refs/heads/release-0.5.6");
	const step = job.steps.find((s) =>
		String(s.run).includes("pack-launcher.mjs --publish"),
	);
	const bin = mkdtempSync(join(tmpdir(), "pl-npm-"));
	// Running at once, the worst order: both read npm's `latest`, then 0.5.7 publishes first.
	const stubs = {
		npm: 'cat "$STATE/latest"; touch "$STATE/read-$VERSION"; [ -z "$RACE" ] || until [ -e "$STATE/read-$OTHER" ]; do sleep 0.05; done',
		node: '[ -z "$RACE" ] || [ "$VERSION" != 0.5.6 ] || until [ -e "$STATE/published-$OTHER" ]; do sleep 0.05; done\ncase "$*" in *"--tag latest"*) echo "$VERSION" > "$STATE/latest" ;; esac\ntouch "$STATE/published-$VERSION"',
	};
	for (const [name, script] of Object.entries(stubs)) {
		writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const run = (state, version, other, race) =>
		runBash(
			step,
			{
				STATE: state,
				VERSION: version,
				OTHER: other,
				LATEST: "true",
				RACE: race,
			},
			bin,
		);
	const orders = queued
		? [
				["0.5.6", "0.5.7"],
				["0.5.7", "0.5.6"],
			]
		: [null];
	for (const order of orders) {
		const state = mkdtempSync(join(tmpdir(), "pl-npm-state-"));
		writeFileSync(join(state, "latest"), "0.5.5\n");
		if (order)
			for (const v of order)
				assert.equal(
					await run(state, v, v === "0.5.6" ? "0.5.7" : "0.5.6", ""),
					0,
				);
		else
			assert.deepEqual(
				await Promise.all([
					run(state, "0.5.6", "0.5.7", "1"),
					run(state, "0.5.7", "0.5.6", "1"),
				]),
				[0, 0],
			);
		assert.equal(
			readFileSync(join(state, "latest"), "utf8").trim(),
			"0.5.7",
			`npm's latest went back to an older release (${order ? `in turn, ${order.join(" then ")}` : "at once"})`,
		);
	}
});

/** Every job `job` waits on, directly or through others. */
function ancestors(jobs, job, seen = new Set()) {
	for (const need of [jobs[job].needs ?? []].flat()) {
		if (seen.has(need)) continue;
		seen.add(need);
		ancestors(jobs, need, seen);
	}
	return seen;
}

const PROOFS = ["upgrade-chain", "release-side-checks"];
const runs = (job) => (job.steps ?? []).map((s) => String(s.run ?? ""));

for (const proof of PROOFS)
	test(`the ${proof} proof runs before publish-release, on the draft's own assets (#1154)`, () => {
		const { jobs } = workflow("release.yml");
		const before = ancestors(jobs, proof);
		assert.equal(before.has("publish-release"), false);
		assert.equal(before.has("sums"), true);
		const download = jobs[proof].steps.filter((s) =>
			String(s.run).includes('gh release download "$TAG"'),
		);
		assert.equal(download.length > 0, true);
		assert.deepEqual(
			download.map((step) => step.env.GH_TOKEN),
			download.map(() => "${{ github.token }}"),
		);
		assert.deepEqual(
			jobs[proof].steps.filter((step) =>
				JSON.stringify(step).includes("PACKED_CHAIN_RELEASE_BASE"),
			),
			[],
		);
	});

test("the upgrade chain and the side checks each run the launcher and archive of the draft (#1154)", () => {
	const { jobs } = workflow("release.yml");
	assert.equal(
		jobs["upgrade-chain"].steps.at(-1).run,
		'node scripts/packed-upgrade-chain.mjs --assets assets --launcher "$(ls launcher/prismalens-*.tgz)"',
	);
	const sideChecks = jobs["release-side-checks"];
	assert.deepEqual(
		sideChecks.strategy.matrix.include.map((m) => [m.os, m.target]),
		[
			["ubuntu-latest", "linux-x64"],
			["macos-latest", "darwin-arm64"],
			["windows-latest", "win32-x64"],
		],
	);
	assert.ok(
		sideChecks.steps
			.at(-1)
			.run.includes(
				'node scripts/gate-side-checks.mjs --no-skip --archive "$(ls assets/prismalens-*-"$TARGET".*)" --launcher "$(ls launcher/prismalens-*.tgz)"',
			),
	);
});

for (const job of ["publish-release", "npm"])
	test(`${job} waits on every release proof (#1154)`, () => {
		const { jobs } = workflow("release.yml");
		assert.deepEqual(
			PROOFS.filter((proof) => [jobs[job].needs].flat().includes(proof)),
			PROOFS,
		);
	});

test("npm waits on publish-release, so the release is public before npm has the launcher (#1154)", () => {
	const { jobs } = workflow("release.yml");
	assert.equal(ancestors(jobs, "npm").has("publish-release"), true);
});

test("a release builds each artifact once: no job after the build stage rebuilds one (#1154)", () => {
	const { jobs } = workflow("release.yml");
	const rebuilds = Object.keys(jobs).filter((name) =>
		runs(jobs[name]).some((r) =>
			/pack-cli|build-standalone|\bpnpm (run )?(build|pack)\b/.test(r),
		),
	);
	assert.deepEqual(rebuilds, []);
	const packsLauncher = Object.keys(jobs).filter((name) =>
		runs(jobs[name]).some(
			(r) => /pack-launcher.mjs/.test(r) && !r.includes("--tarball"),
		),
	);
	assert.deepEqual(packsLauncher, ["launcher"]);
	const upload = jobs.launcher.steps.find((s) =>
		String(s.uses).startsWith("actions/upload-artifact@"),
	);
	assert.equal(upload.with.name, "release-launcher");
});

for (const user of [...PROOFS, "npm"])
	test(`${user} installs the launcher artifact that the launcher job packed once (#1154)`, () => {
		const { jobs } = workflow("release.yml");
		const download = jobs[user].steps.find((s) =>
			String(s.uses).startsWith("actions/download-artifact@"),
		);
		assert.equal(download.with.name, "release-launcher");
		assert.equal(ancestors(jobs, user).has("launcher"), true);
	});

test("npm publishes the launcher the proofs ran, as packed", () => {
	const { jobs } = workflow("release.yml");
	const publish = jobs.npm.steps.find((s) =>
		String(s.run).includes("pack-launcher.mjs --publish"),
	);
	assert.ok(
		publish.run
			.trim()
			.endsWith(
				'node scripts/pack-launcher.mjs --publish --tarball "$TARBALL" --tag "$tag"',
			),
	);
	assert.equal(
		publish.env.TARBALL,
		"launcher/prismalens-${{ needs.draft.outputs.version }}.tgz",
	);
	assert.equal(publish.env.GH_TOKEN, "");
});

// Which failures count as never started or a network fault is `ci-gate-report.test.mjs`'s.
test("the rerun workflow watches the Nightly and the cross-OS smoke as it watches CI, for a failed first attempt only, and rerun-mode is on (#1085)", () => {
	const { on, jobs } = workflow("ci-rerun-unstarted.yml");
	assert.deepEqual(on.workflow_run.workflows, [
		"CI",
		"Standalone CLI build",
		"Nightly",
		"Cross-OS CLI smoke",
	]);
	assert.equal(workflow("nightly.yml").name, "Nightly");
	assert.equal(workflow("cli-smoke-cross-os.yml").name, "Cross-OS CLI smoke");
	assert.equal(
		jobs.rerun.if,
		"github.event.workflow_run.conclusion == 'failure' && github.event.workflow_run.run_attempt == 1",
	);
	assert.equal(
		jobs.rerun.steps.find((s) => s.run === "node scripts/ci-gate-report.mjs")
			.env.RERUN,
		"1",
	);
});

/** Runs the `CI gate` assertion over a `needs` object and returns its exit status and what it printed. */
function runGate(results, outputs) {
	const step = workflow("ci.yml").jobs["ci-gate"].steps.find(
		(s) => s.name === "Assert every required job succeeded",
	);
	const needs = Object.fromEntries(
		Object.entries(results).map(([k, result]) => [k, { result }]),
	);
	needs.changes.outputs = outputs;
	const dir = mkdtempSync(join(tmpdir(), "pl-gate-"));
	const bin = join(dir, "bin");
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

const DRAFT_RESULTS = {
	changes: "success",
	build: "success",
	test: "success",
	"test-coverage": "skipped",
	pack: "skipped",
	"packed-smoke": "skipped",
	"packed-intake": "skipped",
	lint: "success",
	e2e: "skipped",
	proofs: "success",
};
const DRAFT_PLAN = {
	skip: "false",
	code: "true",
	e2e: "false",
	intake: "false",
	ship: "false",
	full: "false",
	agents: "false",
	sim: "false",
	proofs: "true",
	api: "true",
	defer: "false",
	draft: "true",
	reason: "draft: the fast tier only; marking it ready runs the full plan",
};

test("CI gate accepts the draft tier's skips only when the plan says draft", () => {
	const draft = runGate(DRAFT_RESULTS, DRAFT_PLAN);
	assert.equal(draft.status, 0, draft.out);
	assert.match(draft.out, /skipped by the plan: draft: the fast tier only/);
	// The same results under a ready plan (code on, e2e and ship off) are red, naming exactly the draft-only skip.
	for (const draftOutput of ["false", "", undefined]) {
		const ready = runGate(DRAFT_RESULTS, { ...DRAFT_PLAN, draft: draftOutput });
		assert.equal(ready.status, 1, ready.out);
		assert.match(ready.out, /did not succeed: test-coverage=skipped\n/);
	}
});

test("CI gate stays red for a code draft whose lint, build, unit tests or proofs did not run", () => {
	for (const job of ["lint", "build", "test", "proofs"]) {
		const r = runGate({ ...DRAFT_RESULTS, [job]: "skipped" }, DRAFT_PLAN);
		assert.equal(r.status, 1, job);
		assert.match(r.out, new RegExp(`did not succeed: ${job}=skipped\n`), job);
	}
	const e2e = runGate(
		{ ...DRAFT_RESULTS, e2e: "failure" },
		{ ...DRAFT_PLAN, e2e: "true" },
	);
	assert.equal(e2e.status, 1);
});

test("CI gate accepts a reused release PR's skips of unit tests and lint only when the plan says reused", () => {
	const results = {
		changes: "success",
		build: "success",
		test: "skipped",
		"test-coverage": "skipped",
		pack: "success",
		"packed-smoke": "success",
		"packed-intake": "success",
		lint: "skipped",
		e2e: "skipped",
		proofs: "success",
	};
	const outputs = {
		skip: "false",
		code: "true",
		e2e: "false",
		intake: "true",
		ship: "true",
		full: "true",
		agents: "true",
		scan: "true",
		sim: "true",
		proofs: "true",
		api: "true",
		draft: "false",
	};
	const reused = runGate(results, { ...outputs, reused: "true" });
	assert.equal(reused.status, 0, reused.out);
	for (const value of ["false", "", undefined]) {
		const r = runGate(results, { ...outputs, reused: value });
		assert.equal(r.status, 1, r.out);
		assert.match(
			r.out,
			/did not succeed: test=skipped, test-coverage=skipped, lint=skipped\n/,
		);
	}
	const packed = runGate(
		{ ...results, pack: "skipped" },
		{ ...outputs, reused: "true" },
	);
	assert.equal(packed.status, 1, packed.out);
	assert.match(packed.out, /did not succeed: pack=skipped\n/);
});

test("CI gate accepts skipped api floors and proofs only when the plan says `api` and `proofs` are false", () => {
	const results = {
		...DRAFT_RESULTS,
		"test-coverage": "skipped",
		proofs: "skipped",
	};
	const plan = { ...DRAFT_PLAN, draft: "false", api: "false", proofs: "false" };
	const off = runGate(results, plan);
	assert.equal(off.status, 0, off.out);
	for (const value of ["true", "", undefined]) {
		const api = runGate(results, { ...plan, api: value });
		assert.equal(api.status, 1, api.out);
		assert.match(api.out, /did not succeed: test-coverage=skipped\n/);
		const proofs = runGate(results, { ...plan, proofs: value });
		assert.equal(proofs.status, 1, proofs.out);
		assert.match(proofs.out, /did not succeed: proofs=skipped\n/);
	}
});

test("every step runs in a folder, and runs a script, that this repository holds", () => {
	const missing = [];
	let scripts = 0;
	for (const file of readdirSync(".github/workflows").filter((f) =>
		f.endsWith(".yml"),
	))
		for (const job of Object.values(workflow(file)?.jobs ?? {}))
			for (const step of job.steps ?? []) {
				const dir = step["working-directory"] ?? "";
				// Another checkout, or a folder the job makes.
				if (dir && !/^(apps|packages|tools)\//.test(dir)) continue;
				if (dir && !existsSync(dir)) missing.push(`${file}: ${dir}`);
				let cwd = dir;
				const run = (step.run ?? "")
					.replace(/"\$DESKTOP_DIR(\/[^"]*)?"/g, "apps/desktop$1")
					.replace(/"\$RUNTIME_DIR(\/[^"]*)?"/g, "apps/runtime$1");
				for (const line of run.split("\n")) {
					cwd = line.match(/^\s*cd ((?:apps|packages)\/\S+)$/)?.[1] ?? cwd;
					// `pnpm --filter … exec` runs in the package it names.
					if (line.includes("--filter")) continue;
					for (const [, script] of line.matchAll(
						/(?:node|tsx|bash|sh) ((?:apps|packages|tools|scripts)\/\S+\.(?:mjs|ts|sh))/g,
					)) {
						scripts++;
						if (!existsSync(join(cwd, script)))
							missing.push(`${file}: ${join(cwd, script)}`);
					}
				}
			}
	assert.ok(scripts > 50, `the search found only ${scripts} scripts`);
	assert.deepEqual(missing, []);
});

const ciStep = (job, name) =>
	workflow("ci.yml").jobs[job].steps.find((s) => s.name === name);

/** Runs a ci.yml step in `cwd` with `pnpm` stubbed; returns each pnpm call's arguments and stdout. */
function runWithPnpm(step, env, cwd, stub = "") {
	const log = join(mkdtempSync(join(tmpdir(), "pl-pnpm-")), "calls");
	writeFileSync(log, "");
	const { stdout } = runStep(
		step,
		{ ...env, PNPM_LOG: log },
		{ pnpm: `echo "$*" >> "$PNPM_LOG"\n${stub}` },
		cwd,
	);
	return { calls: readFileSync(log, "utf8").trim().split("\n"), stdout };
}

test("the packages' unit tests are skipped only when the plan's `packages` is false, so turbo never runs an empty --affected", () => {
	const step = ciStep("test", "Test with coverage thresholds");
	assert.equal(step.env.PACKAGES, "${{ needs.changes.outputs.packages }}");
	const off = runWithPnpm(step, { PACKAGES: "false", AFFECTED: "--affected" });
	assert.deepEqual(off.calls, [""]);
	assert.equal(off.stdout, "no package is affected\n");
	// Any other value reaches the turbo run, its last line.
	assert.equal(
		step.run.trim().split("\n").at(-1),
		"pnpm turbo run test --filter='!prismalens' $AFFECTED",
	);
	assert.match(step.run, /^if \[ "\$PACKAGES" = "false" \]; then/);
});

test("affected API runs include web tests once and leave full runs unfiltered by change", () => {
	const step = ciStep("test", "Test with coverage thresholds");
	assert.equal(step.env.API, "${{ needs.changes.outputs.api }}");
	const args = (API, AFFECTED) =>
		runStep(
			step,
			{ API, AFFECTED, PACKAGES: "true", TURBO_SCM_BASE: "HEAD^1" },
			{ pnpm: 'echo "$*"' },
		).stdout.trim();
	const base = "turbo run test --filter=!prismalens";
	assert.equal(
		args("true", "--affected"),
		`${base} --filter=...[HEAD^1] --filter=@prismalens/frontend`,
	);
	assert.equal(args("false", "--affected"), `${base} --affected`);
	assert.equal(args("true", ""), base);
});

/** A job's matrix for a plan output's value: `include` picks one of two JSON literals. */
function legsOf(job, output, value) {
	const { include } = workflow("ci.yml").jobs[job].strategy.matrix;
	const [, name, off, on] = include.match(
		/^\$\{\{ fromJSON\(needs\.changes\.outputs\.(\w+) == 'false' &&\s+'([^']+)' \|\|\s+'([^']+)'\) \}\}$/,
	);
	assert.equal(name, output);
	return JSON.parse(value === "false" ? off : on);
}
const testLegs = (api) => legsOf("test", "api", api);

test("the unit matrix drops the api's legs only when the plan's `api` is false", () => {
	assert.deepEqual(testLegs("false"), [{ part: "packages" }]);
	for (const api of ["true", "", undefined])
		assert.deepEqual(
			testLegs(api).map((m) => m.part),
			["packages", "api-1", "api-2", "api-replay"],
			String(api),
		);
});

test("an api leg runs its selection into its own blob", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-shard-"));
	mkdirSync(join(dir, "apps", "runtime"), { recursive: true });
	const step = ciStep("test", "Test the api's shard");
	const replay = "test/scenarios/limits-replay.int.spec.ts";
	const { calls, stdout } = runWithPnpm(
		step,
		{ PART: "api-replay", SELECT: replay },
		dir,
	);
	assert.deepEqual(calls, [
		"turbo run build --filter=prismalens...",
		`exec vitest run --coverage ${replay} --outputFile.blob=.vitest/blob/api-replay.json --reporter=default --reporter=blob`,
	]);
	assert.equal(stdout, "");
});

test("the api's floors are checked only once every api part's report is there", () => {
	const step = ciStep("test-coverage", "Merge the shards and check the floors");
	const parts = testLegs("true")
		.map((m) => m.part)
		.filter((p) => p !== "packages");
	const merge = (present) => {
		const dir = mkdtempSync(join(tmpdir(), "pl-floors-"));
		const blobs = join(dir, ".vitest", "blob");
		mkdirSync(blobs, { recursive: true });
		for (const part of present)
			writeFileSync(join(blobs, `${part}.json`), "[]");
		return runWithPnpm(step, {}, dir);
	};
	assert.deepEqual(merge(parts).calls, [
		"exec vitest run --merge-reports --coverage",
	]);
	for (const lost of parts)
		assert.throws(
			() => merge(parts.filter((p) => p !== lost)),
			{ message: new RegExp(`^::error::no test report from ${lost}\\n`) },
			lost,
		);
});

test("the limits replay runs in its own leg, and the api's other legs exclude it", () => {
	const { jobs } = workflow("ci.yml");
	const replay = "test/scenarios/limits-replay.int.spec.ts";
	const legs = {
		"api-1": `--exclude ${replay} --shard=1/2`,
		"api-2": `--exclude ${replay} --shard=2/2`,
		"api-replay": replay,
	};
	assert.deepEqual(testLegs("true"), [
		{ part: "packages" },
		...Object.entries(legs).map(([part, vitest]) => ({ part, vitest })),
	]);
});

test("the nightly runs the api's legs, the limits replay included, with the clock ahead, and a red one keeps the issue open", () => {
	const { jobs } = workflow("nightly.yml");
	const later = jobs["clock-ahead"];
	assert.equal(later.if, jobs.proofs.if);
	assert.deepEqual(
		later.strategy.matrix.include,
		testLegs("true").filter((l) => l.part !== "packages"),
	);
	const step = later.steps.find((s) => s.name === "Test");
	assert.equal(step.env.FAKETIME, "+40d");
	assert.equal(step.env.SELECT, "${{ matrix.vitest }}");
	assert.match(step.run, /vitest run \$SELECT --exclude /);
	assert.ok(jobs.report.needs.includes("clock-ahead"));
	const night = jobs.report.steps.find((s) => s.id === "night");
	assert.equal(night.env.CLOCK, "${{ needs.clock-ahead.result }}");
	const dir = mkdtempSync(join(tmpdir(), "pl-report-"));
	const run = (clock) =>
		runStep(
			night,
			{
				PROOFS: "success",
				WINDOWS: "success",
				CLOCK: clock,
				PUBLISH: "skipped",
				LIVE: "success success success",
				RUNNER_TEMP: dir,
				REPO: "prismalens/prismalens",
				RUN_URL: "u",
				RUN_ID: "1",
			},
			{ gh: "true" },
		).out;
	assert.match(run("failure"), /^ok=false$/m);
	assert.match(run("cancelled"), /^ok=false$/m);
	assert.match(run("success"), /^ok=true$/m);
	assert.match(run("failure"), /the clock-ahead tests `failure`/);
});

test("a draft takes the browser runners the plan names, and four when it names none", () => {
	const job = workflow("ci.yml").jobs["e2e-changed"];
	assert.equal(
		job.if,
		"needs.changes.outputs.draft == 'true' && needs.changes.outputs.code == 'true' && needs.changes.outputs.draft_shards != '[]'",
	);
	assert.equal(
		job.strategy.matrix.shard,
		"${{ fromJSON(needs.changes.outputs.draft_shards || '[1,2,3,4]') }}",
	);
	assert.equal(
		job.env.SELECT,
		"${{ needs.changes.outputs.draft_specs || format('--only-changed=HEAD^1 --shard={0}/{1}', matrix.shard, strategy.job-total) }}",
	);
	for (const out of ["draft_shards", "draft_specs"])
		assert.equal(
			workflow("ci.yml").jobs.changes.outputs[out],
			`\${{ steps.plan.outputs.${out} }}`,
		);
});

test("the gate lets a draft skip its browser check only when the plan names no runner", () => {
	const results = { ...DRAFT_RESULTS, "e2e-changed": "skipped" };
	assert.equal(
		runGate(results, { ...DRAFT_PLAN, draft_shards: "[]" }).status,
		0,
	);
	for (const draft_shards of ["[1]", "[1,2,3,4]", "", undefined]) {
		const r = runGate(results, { ...DRAFT_PLAN, draft_shards });
		assert.equal(r.status, 1, String(draft_shards));
		assert.match(r.out, /e2e-changed=skipped/);
	}
});

test("draft E2E runs the plan's selection, its basic journeys separately in built mode", () => {
	const run = ciStep("e2e-changed", "Run the changed specs");
	const basic = ciStep("e2e-changed", "Run the changed basic journeys");
	assert.deepEqual(basic.env, {
		PRISMALENS_E2E_BUILT: "1",
		PRISMALENS_SIM_PREBUILT: "1",
		PRISMALENS_E2E_BASIC_ONLY: "1",
	});
	const repo = mkdtempSync(join(tmpdir(), "pl-draft-e2e-"));
	const SELECT = "e2e/journeys/wipe.spec.ts";
	assert.deepEqual(runWithPnpm(run, { SELECT }, repo).calls, [
		"build",
		"--filter @prismalens/frontend exec playwright install chromium",
		"--filter @prismalens/frontend test:e2e --project=chromium --project=journeys e2e/journeys/wipe.spec.ts --pass-with-no-tests",
		"--filter @prismalens/frontend test:e2e --project=chromium-reset --project=journeys-reset --workers=1 e2e/journeys/wipe.spec.ts --pass-with-no-tests",
	]);
	assert.deepEqual(runWithPnpm(basic, { ...basic.env, SELECT }, repo).calls, [
		"--filter @prismalens/frontend test:e2e --project=basic-journeys --workers=2 e2e/journeys/wipe.spec.ts --pass-with-no-tests",
	]);
});

test("the registry guard skips its steps only on a release PR of release metadata", () => {
	const { guard } = workflow("registry-guard.yml").jobs;
	assert.equal(guard.if, undefined);
	const [checkout, release, ...rest] = guard.steps;
	assert.equal(checkout.with["fetch-depth"], 2);
	assert.equal(release.if, "startsWith(github.head_ref, 'release-please--')");
	assert.equal(release.run, "node scripts/ci-plan.mjs release-only");
	assert.deepEqual(
		rest.map((s) => s.if),
		rest.map(() => "steps.release.outputs.metadata != 'true'"),
	);
});

// The release workflow's Windows draft-install gate, dry run and release notes (#1238).

const STATUS_FUNCTION = /\b(always|success|failure|cancelled)\(\)/;

/**
 * Which release.yml jobs run, by GitHub's rules: an `if` without a status function also needs
 * every ancestor to have succeeded. A job that runs ends as `ends[job]`, else success.
 */
function simulate({
	file = "release.yml",
	event,
	ref = "refs/heads/main",
	inputs = {},
	enabled = "true",
	vars = { RELEASE_ENABLED: enabled },
	ends = {},
	reason = "admitted",
}) {
	const { jobs } = workflow(file);
	const results = {};
	const outputs = {
		"release-please": { created: event === "push" ? "true" : "", pr: "" },
		"publish-release": { latest: "true" },
		"nightly-draft": {
			build: "true",
			tag: inputs.rehearsal ? "rehearsal-test" : "v1",
		},
		draft: { tag: inputs.rehearsal ? "rehearsal-test" : "v1" },
		"candidate-admission": { reason },
	};
	const run = (id) => {
		if (results[id]) return results[id];
		const needs = {};
		for (const need of [jobs[id].needs ?? []].flat())
			needs[need] = { result: run(need), outputs: outputs[need] ?? {} };
		const succeeded = [...ancestors(jobs, id)].every(
			(a) => run(a) === "success",
		);
		const written = String(jobs[id].if ?? "success()");
		const expression = (
			STATUS_FUNCTION.test(written) ? written : `success() && (${written})`
		)
			.replace(/needs\.([\w-]+)/g, 'needs["$1"]')
			.replace(/inputs\.([\w]+-[\w-]+)/g, 'inputs["$1"]')
			.replace(/!=/g, "!==")
			.replace(/(?<![!=])==(?!=)/g, "===");
		const yes = new Function(
			"needs",
			"inputs",
			"vars",
			"github",
			"always",
			"success",
			"cancelled",
			"failure",
			"startsWith",
			`return Boolean(${expression});`,
		)(
			needs,
			inputs,
			vars,
			{ event_name: event, ref },
			() => true,
			() => succeeded,
			() => false,
			() => !succeeded,
			(value, prefix) => String(value ?? "").startsWith(prefix),
		);
		results[id] = yes ? (ends[id] ?? "success") : "skipped";
		return results[id];
	};
	for (const id of Object.keys(jobs)) run(id);
	return results;
}

const ran = (results) =>
	Object.keys(results)
		.filter((id) => results[id] !== "skipped")
		.sort();

const EVERY_RELEASE_JOB = [
	"desktop",
	"draft",
	"inventory",
	"launcher",
	"npm",
	"publish-release",
	"release-please",
	"release-side-checks",
	"standalone",
	"sums",
	"upgrade-chain",
];

test("the dispatch takes one required input, the tag", () => {
	const { inputs } = workflow("release.yml").on.workflow_dispatch;
	assert.deepEqual(Object.keys(inputs), ["tag"]);
	assert.equal(inputs.tag.required, true);
});

test("a release push and a dispatch run every release job", () => {
	assert.deepEqual(ran(simulate({ event: "push" })), EVERY_RELEASE_JOB);
	assert.deepEqual(
		ran(simulate({ event: "workflow_dispatch" })),
		EVERY_RELEASE_JOB,
	);
});

test("a push and a dispatch without dry-run run no release job while RELEASE_ENABLED is unset or false", () => {
	for (const enabled of ["", "false"]) {
		assert.deepEqual(
			ran(simulate({ event: "push", enabled })),
			["release-please"],
			`push, RELEASE_ENABLED=${enabled}`,
		);
		assert.deepEqual(
			ran(
				simulate({
					event: "workflow_dispatch",
					inputs: { "dry-run": false },
					enabled,
				}),
			),
			["release-please"],
			`dispatch, RELEASE_ENABLED=${enabled}`,
		);
	}
});

// The 0.5 publishing hold (#1400): NIGHTLY_PUBLISH parks drafting on both triggers, and every job
// that writes a public release or package waits on the `publish` environment, checked at job start.
const nightly = (event, { publish, inputs = {}, ref } = {}) =>
	ran(
		simulate({
			file: "nightly.yml",
			event,
			ref,
			inputs,
			vars: {
				NIGHTLY_ENABLED: "true",
				NIGHTLY_PUBLISH: publish,
				NIGHTLY_PACKAGE_MANAGERS: "true",
			},
		}),
	);

const NIGHT_PROOFS = [
	"clock-ahead",
	"harness-admission-live",
	"live-pack",
	"macos-journeys",
	"packed-intake-live",
	"proofs",
	"report",
	"windows-journeys",
];
const NIGHT_PUBLICATION = [
	"nightly-desktop",
	"nightly-draft",
	"nightly-sums",
	"nightly-standalone",
	"publish",
];
test("a nightly publishes only new commits, and six hours or more after the last", () => {
	const since = workflow("nightly.yml").jobs["nightly-draft"].steps.find(
		(s) => s.id === "since",
	);
	const verdict = (newest, prevSha) =>
		runStep(
			since,
			{ REPO: "o/r", SHA: "head" },
			{
				gh: `case "$1" in release) echo '${newest}' ;; api) echo ${prevSha} ;; esac`,
				git: "exit 0",
			},
		).out.match(/^new=.*$/gm);
	const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
	assert.deepEqual(verdict(`v1.0.1-nightly.1 ${hoursAgo(5)}`, "older"), [
		"new=false",
	]);
	assert.deepEqual(verdict(`v1.0.1-nightly.1 ${hoursAgo(7)}`, "older"), [
		"new=true",
	]);
	assert.deepEqual(verdict(`v1.0.1-nightly.1 ${hoursAgo(7)}`, "head"), [
		"new=false",
	]);
	assert.deepEqual(verdict("", "unused"), ["new=true"]);
});

const DISPATCH_PROOFS = [
	"clock-ahead",
	"macos-journeys",
	"proofs",
	"report",
	"windows-journeys",
];

test("with NIGHTLY_PUBLISH unset or false, a scheduled night runs every proof, the Windows jobs included, and drafts nothing", () => {
	for (const publish of [undefined, "", "false"])
		assert.deepEqual(
			nightly("schedule", { publish }),
			NIGHT_PROOFS,
			`NIGHTLY_PUBLISH=${publish}`,
		);
});

test("with NIGHTLY_PUBLISH unset or false, a publish=true dispatch on main runs the proofs and drafts nothing", () => {
	for (const publish of [undefined, "", "false"])
		assert.deepEqual(
			nightly("workflow_dispatch", { publish, inputs: { publish: true } }),
			DISPATCH_PROOFS,
			`NIGHTLY_PUBLISH=${publish}`,
		);
});

test("with NIGHTLY_PUBLISH true, a scheduled night and a publish=true dispatch on main draft and publish", () => {
	assert.deepEqual(
		nightly("schedule", { publish: "true" }),
		[...NIGHT_PROOFS, ...NIGHT_PUBLICATION].sort(),
	);
	assert.deepEqual(
		nightly("workflow_dispatch", {
			publish: "true",
			inputs: { publish: true },
		}),
		[...DISPATCH_PROOFS, ...NIGHT_PUBLICATION].sort(),
	);
});

test("with NIGHTLY_PUBLISH true, a dispatch without publish, with a ref, or off main drafts nothing", () => {
	assert.deepEqual(
		nightly("workflow_dispatch", {
			publish: "true",
			inputs: { publish: false },
		}),
		DISPATCH_PROOFS,
	);
	assert.deepEqual(
		nightly("workflow_dispatch", {
			publish: "true",
			inputs: { publish: true, ref: "abc123" },
		}),
		DISPATCH_PROOFS,
	);
	assert.deepEqual(
		nightly("workflow_dispatch", {
			publish: "true",
			ref: "refs/heads/feature",
			inputs: { publish: true },
		}),
		DISPATCH_PROOFS,
	);
});

test("exactly the jobs that publish a release or a package declare the publish environment", () => {
	const declared = ["nightly.yml", "release.yml"].flatMap((file) =>
		Object.entries(workflow(file).jobs)
			.filter(([, job]) => job.environment !== undefined)
			.map(([id, job]) => `${file}:${id}=${JSON.stringify(job.environment)}`),
	);
	assert.deepEqual(declared.sort(), [
		'nightly.yml:publish="publish"',
		'release.yml:npm="publish"',
		'release.yml:publish-release="publish"',
	]);
});

test("a failed sums job skips publish-release", () => {
	const results = simulate({ event: "push", ends: { sums: "failure" } });
	assert.equal(results["publish-release"], "skipped");
});

test("the workflow publisher allow-list matches, and the Windows gate is not a publishing job", () => {
	const dir = fileURLToPath(new URL("../.github/workflows", import.meta.url));
	assert.deepEqual(unexpectedPublishers(dir), []);
	assert.deepEqual(
		publishingJobs(dir).filter((j) => j.job === "windows-draft-install"),
		[],
	);
});

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Runs the draft step with a gh that answers `isDraft` for the release and no current latest. */
function resolveDraft(isDraft) {
	const step = workflow("release.yml").jobs.draft.steps.find(
		(s) => s.id === "r",
	);
	const dir = mkdtempSync(join(tmpdir(), "pl-draft-"));
	writeFileSync(
		join(dir, "gh"),
		`#!/usr/bin/env bash\ncase "$1" in release) echo ${isDraft} ;; *) exit 1 ;; esac\n`,
	);
	chmodSync(join(dir, "gh"), 0o755);
	const output = join(dir, "output");
	writeFileSync(output, "");
	const r = spawnSync("bash", ["-e", "-c", step.run], {
		encoding: "utf8",
		env: {
			...process.env,
			TAG: "v0.5.6",
			GH_TOKEN: "x",
			GITHUB_OUTPUT: output,
			GITHUB_REPOSITORY: "prismalens/prismalens",
			PATH: `${dir}${delimiter}${process.env.PATH}`,
		},
	});
	return [r.status, readFileSync(output, "utf8"), r.stdout.split("\n")[0]];
}

test("draft refuses a published release and resolves a draft one", () => {
	assert.deepEqual(
		[resolveDraft("false"), resolveDraft(""), resolveDraft("true")],
		[
			[1, "", "::error::v0.5.6 is not a draft release"],
			[1, "", "::error::v0.5.6 is not a draft release"],
			[
				0,
				"tag=v0.5.6\nversion=0.5.6\nlatest=true\n",
				"v0.5.6: version 0.5.6, current latest none, becomes latest: true",
			],
		],
	);
});

const stepNamed = (job, name) =>
	workflow("release.yml").jobs[job].steps.find((s) => s.name === name);

/** A scratch directory with a `gh` stub on PATH; `run` runs a step's bash inside it. */
function ghSandbox(script) {
	const dir = mkdtempSync(join(tmpdir(), "pl-gh-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	mkdirSync(join(dir, "runner"));
	writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\n${script}\n`);
	chmodSync(join(bin, "gh"), 0o755);
	const run = (step, env) =>
		spawnSync("bash", ["-e", "-c", step.run], {
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				GH_TOKEN: "x",
				GITHUB_REPOSITORY: "prismalens/prismalens",
				// Forward slashes: `sha256sum` escapes its output for a path with backslashes.
				RUNNER_TEMP: `${dir.replaceAll("\\", "/")}/runner`,
				...env,
				PATH: `${bin}${delimiter}${process.env.PATH}`,
			},
		});
	const log = (name) =>
		existsSync(join(dir, name))
			? readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean)
			: [];
	return { dir, run, log };
}

test("sums checks out the release tag at the root and the dispatching commit's release-notes.mjs and release-artifacts.mjs under .release-tools", () => {
	const checkouts = workflow("release.yml").jobs.sums.steps.filter((s) =>
		String(s.uses).startsWith("actions/checkout@"),
	);
	assert.deepEqual(
		checkouts.map((s) => s.with),
		[
			{ ref: "${{ needs.draft.outputs.tag }}", "persist-credentials": false },
			{
				ref: "${{ github.sha }}",
				path: ".release-tools",
				"persist-credentials": false,
				"sparse-checkout":
					"scripts/release-notes.mjs\nscripts/release-artifacts.mjs\n",
				"sparse-checkout-cone-mode": false,
			},
		],
	);
});

test("sums publishes the SHA-256 of the SHA256SUMS it wrote as the sums-sha256 output", () => {
	const { sums } = workflow("release.yml").jobs;
	assert.deepEqual(sums.outputs, {
		"sums-sha256": "${{ steps.sums-hash.outputs.sha256 }}",
	});
	const step = sums.steps.find((s) => s.id === "sums-hash");
	assert.equal(step.name, "Write SHA256SUMS");
	const box = ghSandbox("exit 1");
	mkdirSync(join(box.dir, "assets"));
	const files = {
		"PrismaLens-Windows-X64-unsigned.zip": "desktop",
		"latest.yml": "installer",
		"prismalens-0.5.7-win32-x64.zip": "archive",
	};
	for (const [name, data] of Object.entries(files))
		writeFileSync(join(box.dir, "assets", name), data);
	const output = join(box.dir, "output");
	writeFileSync(output, "");
	const r = box.run(step, { GITHUB_OUTPUT: output });
	assert.equal(r.status, 0, r.stderr);
	const written = readFileSync(join(box.dir, "assets", "SHA256SUMS"));
	// Git Bash marks each line binary (`*`); Linux writes two spaces.
	assert.deepEqual(String(written).replaceAll(" *", "  ").split("\n"), [
		...Object.entries(files).map(([name, data]) => `${sha256(data)}  ${name}`),
		"",
	]);
	assert.equal(readFileSync(output, "utf8"), `sha256=${sha256(written)}\n`);
});

const rawNotes = (version) =>
	`## [${version}](https://example.test/compare) (2026-12-02)\n\n### Bug Fixes\n\n* **cli:** fix a flag ([abcdef1](https://example.test/abcdef1))\n`;
const attached = (version) => [
	"SHA256SUMS",
	`prismalens-${version}-win32-x64.zip`,
];
const notes = (mirrored, version = "0.5.7") =>
	formatReleaseNotes({
		version,
		body: rawNotes(version),
		mirrored,
		assets: new Set(attached(version)),
	}).markdown;

test("sums saves the draft's notes, formatted by the .release-tools script and not the tag's, with GitHub links for the assets it downloaded", () => {
	const box = ghSandbox(`case "$2 $*" in
view*"--json body"*) cat body.md ;;
edit*) [ "$3 $4" = "v0.5.7 --notes-file" ] && cp "$5" edited.md ;;
*) exit 1 ;;
esac`);
	for (const sub of ["scripts", "assets", ".release-tools/scripts"])
		mkdirSync(join(box.dir, sub), { recursive: true });
	for (const file of ["release-notes.mjs", "release-artifacts.mjs"])
		copyFileSync(
			new URL(`./${file}`, import.meta.url),
			join(box.dir, ".release-tools", "scripts", file),
		);
	writeFileSync(
		join(box.dir, "scripts", "release-notes.mjs"),
		"process.exit(9);\n",
	);
	for (const asset of attached("0.5.7"))
		writeFileSync(join(box.dir, "assets", asset), "");
	writeFileSync(join(box.dir, "body.md"), rawNotes("0.5.7"));
	const r = box.run(stepNamed("sums", "Format the draft release notes"), {
		TAG: "v0.5.7",
		VERSION: "0.5.7",
	});
	assert.equal(r.status, 0, r.stderr);
	assert.equal(readFileSync(join(box.dir, "edited.md"), "utf8"), notes(false));
});

// Applies the step's own `--jq` to JSON, as gh does: a string result ends in a newline.
const GH_JQ = `all="$*" q=""
verb=$2 tag=$3
while [ $# -gt 0 ]; do
  [ "$1" != --jq ] || q=$2
  [ "$1" != --notes-file ] || file=$2
  shift
done`;

const DRAFT_ASSETS = {
	"latest.yml": "installer",
	"prismalens-0.5.7-win32-x64.zip": "archive",
};
const DRAFT_SUMS = `${sha256("installer")}  latest.yml\n${sha256("archive")} *prismalens-0.5.7-win32-x64.zip\n`;
const liveAssets = (files) =>
	Object.entries(files).map(([name, data]) => ({
		name,
		digest: `sha256:${sha256(data)}`,
	}));

/** Runs publish-release's verification against a draft holding `sums` and the `live` assets. */
function verifyDraft({
	sums = DRAFT_SUMS,
	expected = sha256(DRAFT_SUMS),
	live = liveAssets({ ...DRAFT_ASSETS, SHA256SUMS: DRAFT_SUMS }),
} = {}) {
	const box = ghSandbox(`dir="$7"
${GH_JQ}
echo "$all" >> calls
case "$verb" in
download) cp SHA256SUMS "$dir/SHA256SUMS" ;;
view) jq -r "$q" live.json | tr -d '\\r' ;;
*) exit 1 ;;
esac`);
	writeFileSync(join(box.dir, "SHA256SUMS"), sums);
	writeFileSync(join(box.dir, "live.json"), JSON.stringify({ assets: live }));
	const r = box.run(
		stepNamed(
			"publish-release",
			"Verify draft assets still match attested SHA256SUMS",
		),
		{ TAG: "v0.5.7", SUMS_SHA256: expected },
	);
	return {
		status: r.status,
		stdout: r.stdout.trim(),
		stderr: r.stderr,
		calls: box.log("calls"),
	};
}

test("publish-release verifies the draft before it reads latest or promotes, and neither verification nor latest can be skipped or forgiven", () => {
	const { steps } = workflow("release.yml").jobs["publish-release"];
	const verify = steps.findIndex(
		(s) => s.name === "Verify draft assets still match attested SHA256SUMS",
	);
	const latest = steps.findIndex((s) => s.id === "latest");
	const promote = steps.findIndex((s) =>
		(s.run ?? "").startsWith('gh release edit "$TAG" --draft=false'),
	);
	assert.deepEqual(
		[verify >= 0, verify < latest, latest < promote],
		[true, true, true],
	);
	assert.deepEqual(
		[
			steps[verify].if,
			steps[latest].if,
			steps[verify]["continue-on-error"],
			steps[latest]["continue-on-error"],
			steps[promote]["continue-on-error"],
		],
		[undefined, undefined, undefined, undefined, undefined],
	);
	assert.deepEqual(steps[verify].env, {
		GH_TOKEN: "${{ github.token }}",
		TAG: "${{ needs.draft.outputs.tag }}",
		SUMS_SHA256: "${{ needs.sums.outputs.sums-sha256 }}",
	});
});

test("publish-release passes a draft whose live assets are SHA256SUMS and each asset it lists, one to one, with matching digests", () => {
	const r = verifyDraft();
	assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
	assert.equal(r.stdout, "");
	assert.equal(r.calls.length, 2);
	assert.match(
		r.calls[0],
		/^release download v0\.5\.7 -p SHA256SUMS -D \S+\/runner\/verify-sums --clobber --repo prismalens\/prismalens$/,
	);
	assert.match(r.calls[1], /^release view v0\.5\.7 --json assets --jq /);
});

test("publish-release fails when the draft's SHA256SUMS changed after the sums job", () => {
	const changed = `${DRAFT_SUMS}\n`;
	const r = verifyDraft({ sums: changed });
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stdout,
		`SHA256SUMS changed after sums job: ${sha256(changed)} != ${sha256(DRAFT_SUMS)}`,
	);
});

test("publish-release fails without the sums job's digest, before it calls gh", () => {
	const r = verifyDraft({ expected: "" });
	assert.equal(r.status, 1, r.stderr);
	assert.equal(r.stdout, "missing sums sha256 output");
	assert.deepEqual(r.calls, []);
});

test("publish-release fails when the live draft holds an asset SHA256SUMS does not list", () => {
	const r = verifyDraft({
		live: liveAssets({
			...DRAFT_ASSETS,
			SHA256SUMS: DRAFT_SUMS,
			"unattested.exe": "extra",
		}),
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stdout,
		"unexpected extra or missing assets on live draft (4 != 3)",
	);
});

test("publish-release fails when the live SHA256SUMS has another digest, no digest or is gone", () => {
	const listed = liveAssets(DRAFT_ASSETS);
	for (const live of [
		liveAssets({ ...DRAFT_ASSETS, SHA256SUMS: "replaced" }),
		[...listed, { name: "SHA256SUMS", digest: null }],
		listed,
	]) {
		const r = verifyDraft({ live });
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.stdout,
			`live draft SHA256SUMS digest mismatch (expected sha256:${sha256(DRAFT_SUMS)})`,
		);
	}
});

test("publish-release fails when a live draft asset was tampered with, has no digest or is gone", () => {
	const name = "prismalens-0.5.7-win32-x64.zip";
	const intact = liveAssets({ "latest.yml": "installer" });
	for (const live of [
		liveAssets({ ...DRAFT_ASSETS, [name]: "tampered" }),
		[...intact, { name, digest: null }],
		intact,
	]) {
		const r = verifyDraft({ live });
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.stdout,
			`live draft asset digest mismatch for ${name} (expected sha256:${sha256("archive")})`,
		);
	}
});

// DIST1 (#1239 (a)): the draft inventory, the matrix-driven sums and attach steps, the nightly desktop stage.

const stepOf = (file, job, name) => {
	const found = workflow(file).jobs[job].steps.find((s) => s.name === name);
	assert.ok(found, `${file} ${job} has no step named ${name}`);
	return found;
};
const INVENTORY = "The draft's assets are exactly the attached set";
const toolsInto = (
	box,
	from = fileURLToPath(new URL(".", import.meta.url)),
) => {
	mkdirSync(join(box.dir, "scripts"));
	for (const file of ["release-artifacts.mjs", "release-complete.mjs"])
		copyFileSync(join(from, file), join(box.dir, "scripts", file));
};

test("the inventory job runs after draft and sums reads the tagged revision's tools, and changes nothing on the release", () => {
	const { inventory } = workflow("release.yml").jobs;
	assert.deepEqual(
		[
			inventory.needs,
			inventory.permissions,
			inventory.steps[0].with,
			runs(inventory).filter((r) =>
				/gh release (create|edit|upload|delete)|git push/.test(r),
			),
		],
		[
			["draft", "sums"],
			{ contents: "write" },
			{
				ref: "${{ needs.draft.outputs.tag }}",
				"persist-credentials": false,
				"sparse-checkout":
					".nvmrc\nscripts/release-artifacts.mjs\nscripts/release-complete.mjs\n",
				"sparse-checkout-cone-mode": false,
			},
			[],
		],
	);
});

test("a failed inventory leaves publish-release and npm skipped", () => {
	const failed = simulate({ event: "push", ends: { inventory: "failure" } });
	assert.deepEqual(
		[failed.inventory, failed["publish-release"], failed.npm],
		["failure", "skipped", "skipped"],
	);
});

test("publish-release still verifies the live SHA256SUMS digest against the sums job's attested output before anything else", () => {
	const first = workflow("release.yml").jobs["publish-release"].steps.find(
		(s) => s.name === "Verify draft assets still match attested SHA256SUMS",
	);
	assert.deepEqual(
		[first.name, first.env.SUMS_SHA256],
		[
			"Verify draft assets still match attested SHA256SUMS",
			"${{ needs.sums.outputs.sums-sha256 }}",
		],
	);
	const changed = `${DRAFT_SUMS}\n`;
	const same = verifyDraft();
	const other = verifyDraft({ sums: changed });
	assert.deepEqual(
		[same.status, same.stdout, other.status, other.stdout],
		[
			0,
			"",
			1,
			`SHA256SUMS changed after sums job: ${sha256(changed)} != ${sha256(DRAFT_SUMS)}`,
		],
	);
});

/**
 * A draft of `version`'s `channel` payload (each file's content its name) plus SHA256SUMS in a
 * sandbox, and the inventory step run against it. `change` edits the folder after the attested digest.
 */
function inventory(
	step,
	version,
	channel,
	change = () => {},
	{ tools, names = payloadNames(version, channel) } = {},
) {
	const box = ghSandbox(`case "$1 $2" in
"release view") ls "$DRAFT" ;;
"release download") while [ $# -gt 0 ]; do [ "$1" != -D ] || to=$2; shift; done; cp "$DRAFT"/* "$to"/ ;;
*) exit 1 ;;
esac`);
	toolsInto(box, tools);
	const draft = join(box.dir, "draft");
	mkdirSync(draft);
	for (const name of names) writeFileSync(join(draft, name), name);
	const sums = (list) =>
		`${list.map((n) => `${sha256(readFileSync(join(draft, n)))}  ${n}`).join("\n")}\n`;
	writeFileSync(join(draft, "SHA256SUMS"), sums(names));
	const attested = sha256(readFileSync(join(draft, "SHA256SUMS")));
	change({ draft, names, sums });
	const r = box.run(step, {
		DRAFT: draft.replaceAll("\\", "/"),
		TAG: `v${version}`,
		VERSION: version,
		CHANNEL: channel,
		SUMS_SHA256: attested,
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		attested,
		actual: () => sha256(readFileSync(join(draft, "SHA256SUMS"))),
	};
}

for (const [label, step, version, channel] of [
	[
		"release.yml's inventory",
		() => stepOf("release.yml", "inventory", INVENTORY),
		"0.5.8",
		"release",
	],
	[
		"nightly.yml's publish",
		() => stepOf("nightly.yml", "publish", INVENTORY),
		"0.5.8-nightly.20261202",
		"nightly",
	],
]) {
	test(`${label} passes on a draft holding exactly the ${channel} set and the attested index`, () => {
		const r = inventory(step(), version, channel);
		assert.equal(r.status, 0, r.out);
	});

	test(`${label} fails on a stray attachment uploaded beside the payload, before any hash is read`, () => {
		const r = inventory(step(), version, channel, ({ draft }) =>
			writeFileSync(join(draft, "stray.bin"), "x"),
		);
		assert.equal(r.status, 1);
		assert.equal(
			r.out.includes(
				`::error::the draft's assets are not exactly the ${channel} set (< expected, > attached)`,
			),
			true,
			r.out,
		);
		assert.equal(r.out.includes("> stray.bin"), true, r.out);
	});

	test(`${label} fails on a retried SHA256SUMS carrying an old index, naming the file whose hash is stale`, () => {
		const r = inventory(step(), version, channel, ({ draft, names, sums }) => {
			const stale = sums(names);
			writeFileSync(join(draft, `prismalens-${version}.cdx.json`), "rebuilt");
			// The retry hashed the file as it was before it was rebuilt.
			writeFileSync(join(draft, "SHA256SUMS"), stale);
		});
		assert.equal(r.status, 1);
		assert.equal(
			r.out.includes(
				`::error::sbom: prismalens-${version}.cdx.json does not match SHA256SUMS`,
			),
			true,
			r.out,
		);
	});

	test(`${label} fails on an asset replaced together with a matching new SHA256SUMS, as the attested digest no longer matches`, () => {
		const r = inventory(step(), version, channel, ({ draft, names, sums }) => {
			writeFileSync(join(draft, `prismalens-${version}.cdx.json`), "replaced");
			writeFileSync(join(draft, "SHA256SUMS"), sums(names));
		});
		assert.equal(r.status, 1);
		assert.equal(
			r.out.includes(
				`::error::SHA256SUMS on the draft is ${r.actual()}, not the attested ${r.attested}`,
			),
			true,
			r.out,
		);
	});
}

/** Runs "Download the payload" against a gh that logs its calls, with the matrix scripts in the sandbox. */
function downloadPayload(step, env) {
	const box = ghSandbox(`echo "$*" >> calls`);
	toolsInto(box);
	const r = box.run(step, env);
	assert.equal(r.status, 0, r.stderr);
	return box.log("calls");
}

test("sums downloads each payload name the matrix lists, by name and not by pattern, and never the manifest it writes itself", () => {
	const calls = downloadPayload(
		stepOf("release.yml", "sums", "Download the payload"),
		{ TAG: "v0.5.8", VERSION: "0.5.8" },
	);
	assert.deepEqual(
		calls,
		payloadNames("0.5.8", "release")
			.filter((n) => n !== "release-artifacts.json")
			.map(
				(n) =>
					`release download v0.5.8 -p ${n} -D assets --repo prismalens/prismalens`,
			),
	);
});

test("nightly-sums downloads each nightly payload name by name, and never the manifest", () => {
	const calls = downloadPayload(
		stepOf("nightly.yml", "nightly-sums", "Download the payload"),
		{
			TAG: "v0.5.8-nightly.20261202",
			VERSION: "0.5.8-nightly.20261202",
		},
	);
	assert.deepEqual(
		calls,
		payloadNames("0.5.8-nightly.20261202", "nightly")
			.filter((n) => n !== "release-artifacts.json")
			.map(
				(n) =>
					`release download v0.5.8-nightly.20261202 -p ${n} -D assets -R prismalens/prismalens`,
			),
	);
});

test("sums writes the manifest, then SHA256SUMS over it, checks the whole set exactly, and only then attests and uploads the manifest before SHA256SUMS", () => {
	const { steps } = workflow("release.yml").jobs.sums;
	const names = steps.map((s) => s.name ?? s.uses?.split("@")[0]);
	assert.deepEqual(names.slice(3), [
		"Download the payload",
		"Write release-artifacts.json",
		"Write SHA256SUMS",
		"Every payload file is attached and in SHA256SUMS",
		"actions/attest-build-provenance",
		"actions/attest-build-provenance",
		"Upload release-artifacts.json, then SHA256SUMS",
		"Format the draft release notes",
	]);
	assert.deepEqual(
		[
			stepOf(
				"release.yml",
				"sums",
				"Every payload file is attached and in SHA256SUMS",
			).run,
			stepOf(
				"release.yml",
				"sums",
				"Upload release-artifacts.json, then SHA256SUMS",
			)
				.run.trim()
				.split("\n")
				.map((l) => l.replace(/ --.*$/, "")),
		],
		[
			'node scripts/release-complete.mjs --full --dir assets "$VERSION" --channel release',
			[
				'gh release upload "$TAG" assets/release-artifacts.json',
				'gh release upload "$TAG" assets/SHA256SUMS',
			],
		],
	);
});

test("nightly-sums runs the same exact check on the nightly channel before it uploads the manifest and SHA256SUMS, in that order", () => {
	const { steps } = workflow("nightly.yml").jobs["nightly-sums"];
	assert.deepEqual(
		steps.map((s) => s.name).filter((n) => n && !n.startsWith("Rehearsal:")),
		[
			"Download the payload",
			"Write release-artifacts.json",
			"Write SHA256SUMS",
			"Every payload file is attached and in SHA256SUMS",
			"Upload release-artifacts.json, then SHA256SUMS",
			"Note the unlinked installers",
		],
	);
	assert.equal(
		stepOf(
			"nightly.yml",
			"nightly-sums",
			"Every payload file is attached and in SHA256SUMS",
		).run,
		'node scripts/release-complete.mjs --full --dir assets "$VERSION" --channel nightly',
	);
});

test("the nightly builds the desktop stage on the nightly channel with its version, and sums, publish and the report wait on it", () => {
	const { jobs } = workflow("nightly.yml");
	assert.deepEqual(
		[
			jobs["nightly-desktop"].uses,
			jobs["nightly-desktop"].with,
			jobs["nightly-sums"].needs,
			jobs.publish.needs,
			jobs.report.needs.includes("nightly-desktop"),
			jobs.report.steps
				.find((s) => s.id === "publication")
				.env.STAGES.includes("needs.nightly-desktop.result"),
		],
		[
			"./.github/workflows/build-desktop-app.yml",
			{
				"release-tag": "${{ needs.nightly-draft.outputs.tag }}",
				version: "${{ needs.nightly-draft.outputs.version }}",
				channel: "nightly",
			},
			["nightly-draft", "nightly-standalone", "nightly-desktop"],
			["nightly-draft", "nightly-sums"],
			true,
			true,
		],
	);
});

test("the nightly publishes only after the inventory step and checks it as a stranger after, in that order", () => {
	const { steps } = workflow("nightly.yml").jobs.publish;
	assert.deepEqual(
		steps
			.map((s) => s.name)
			.filter((name) => name && !name.startsWith("Rehearsal:")),
		[
			INVENTORY,
			"Publish the prerelease",
			"The published prerelease is complete to a stranger",
			"Keep the newest 10 nightly prereleases",
		],
	);
	assert.equal(
		stepOf(
			"nightly.yml",
			"publish",
			"The published prerelease is complete to a stranger",
		).run,
		'node scripts/release-complete.mjs --full --public "v$VERSION" "$VERSION" --channel nightly',
	);
});

/** The nightly's note step against a gh holding `body`; returns the edited notes, or null when none were saved. */
function noteStep(body) {
	const step = stepOf(
		"nightly.yml",
		"nightly-sums",
		"Note the unlinked installers",
	);
	const box = ghSandbox(`case "$2" in
view) cat body.md ;;
edit) while [ $# -gt 0 ]; do [ "$1" != --notes-file ] || cp "$2" edited.md; shift; done ;;
*) exit 1 ;;
esac`);
	writeFileSync(join(box.dir, "body.md"), body);
	const r = box.run(step, {
		...step.env,
		TAG: "v0.5.8-nightly.20261202",
	});
	assert.equal(r.status, 0, r.stderr);
	return existsSync(join(box.dir, "edited.md"))
		? readFileSync(join(box.dir, "edited.md"), "utf8")
		: null;
}

test("the nightly's note step carries the label module's wording, appends it once, and leaves notes that already have it alone", () => {
	assert.equal(
		stepOf("nightly.yml", "nightly-sums", "Note the unlinked installers").env
			.NOTE,
		NIGHTLY_NATIVE_NOTE,
	);
	assert.deepEqual(
		[
			noteStep("A build of main.\n"),
			noteStep(`A build of main.\n\n${NIGHTLY_NATIVE_NOTE}\n`),
		],
		[`A build of main.\n\n${NIGHTLY_NATIVE_NOTE}\n`, null],
	);
});

test("build-desktop-app takes a channel defaulting to release and a version defaulting to none, and a change to the matrix rebuilds it on main", () => {
	const wf = workflow("build-desktop-app.yml");
	const call = wf.on.workflow_call.inputs;
	assert.deepEqual(
		[
			call.channel.default,
			call.version.default,
			call["release-tag"].required,
			wf.on.push.paths.includes("scripts/release-artifacts.mjs"),
		],
		["release", "", true, true],
	);
});

/** Runs the attach step over an `apps` folder of `files`, with a gh that logs what it uploads. */
function attach(files, env, legacy = false) {
	const step = stepOf(
		"build-desktop-app.yml",
		"attach",
		"Upload the unsigned installers",
	);
	const box = ghSandbox(`echo "$*" >> calls`);
	toolsInto(box);
	mkdirSync(join(box.dir, "apps"));
	for (const f of files) writeFileSync(join(box.dir, "apps", f), f);
	for (const platform of ["win32", "darwin", "linux"]) {
		const version = env.VERSION || env.TAG.slice(1);
		const names = desktopNames(version, env.CHANNEL, platform);
		writeFileSync(
			join(box.dir, "apps", `desktop-${platform}.txt`),
			names
				.filter((name) => !legacy || !/\.(?:AppImage|yml)$/.test(name))
				.join("\n") + "\n",
		);
	}
	const r = box.run(step, env);
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		calls: box.log("calls"),
	};
}
const desktopOf = (v, channel) =>
	["win32", "darwin", "linux"].flatMap((os) => desktopNames(v, channel, os));
const uploadOf = (tag, names) =>
	`release upload ${tag} ${[...names]
		.sort()
		.map((n) => `stage/${n}`)
		.join(" ")} --repo prismalens/prismalens --clobber`;

test("desktop draft attachment accepts the legacy artifact contract without updater files", () => {
	const version = "0.5.11";
	const names = desktopOf(version, "release").filter(
		(name) => !/\.yml$/.test(name),
	);
	const r = attach(
		names,
		{ TAG: `v${version}`, CHANNEL: "release", VERSION: "" },
		true,
	);
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.calls, [uploadOf(`v${version}`, names)]);
});

test("the native build follows the tagged artifact list and requires signing for manifest builds", () => {
	const step = stepOf(
		"build-desktop-app.yml",
		"build",
		"Build the native installer",
	);
	const run = (files, key) => {
		const box = ghSandbox("exit 1");
		mkdirSync(join(box.dir, "scripts"));
		mkdirSync(join(box.dir, "apps", "desktop", "scripts"), {
			recursive: true,
		});
		writeFileSync(
			join(box.dir, "apps", "desktop", "package.json"),
			'{"version":"0.5.11"}',
		);
		writeFileSync(
			join(box.dir, "scripts", "release-artifacts.mjs"),
			"console.log(process.env.TEST_DESKTOP_FILES);",
		);
		writeFileSync(
			join(box.dir, "apps", "desktop", "scripts", "build-app.mjs"),
			'import { appendFileSync, mkdirSync } from "node:fs"; mkdirSync("native", { recursive: true }); appendFileSync("builds", process.argv[2] + "\\n");',
		);
		const root = box.dir.replaceAll("\\", "/");
		const result = box.run(step, {
			GITHUB_WORKSPACE: root,
			GITHUB_OUTPUT: `${root}/output`,
			DESKTOP_DIR: "apps/desktop",
			RUNNER_OS: "Linux",
			RELEASE_TAG: "v0.5.11",
			CHANNEL: "release",
			ELECTRON_BUILDER_UPDATE_SIGN_KEY: key,
			TEST_DESKTOP_FILES: files,
		});
		return [result.status, box.log("builds")];
	};
	const legacy = "prismalens-app_0.5.11_amd64-unsigned.deb";
	const current = `${legacy}\nlatest-linux.yml`;
	assert.deepEqual(run(legacy, ""), [0, ["native"]]);
	assert.deepEqual(run(current, ""), [1, []]);
	assert.deepEqual(run(current, "test-key"), [0, ["native"]]);
});

test("the attach step uploads only the matrix's desktop names for a release, leaving screenshots and strays behind", () => {
	const names = desktopOf("0.5.8", "release");
	const r = attach([...names, "desktop-smoke-Linux.png", "stray.bin"], {
		TAG: "v0.5.8",
		CHANNEL: "release",
		VERSION: "",
	});
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.calls, [uploadOf("v0.5.8", names)]);
	assert.equal(names.length, 6);
});

test("the attach step uploads a nightly's installers under the nightly's tag", () => {
	const v = "0.5.8-nightly.20261202";
	const names = desktopOf(v, "nightly");
	const r = attach(names, {
		TAG: `v${v}`,
		CHANNEL: "nightly",
		VERSION: v,
	});
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.calls, [uploadOf(`v${v}`, names)]);
	assert.equal(names.length, 6);
});

test("the attach step fails naming the file the build did not make, and uploads nothing", () => {
	const names = desktopOf("0.5.8", "release");
	const r = attach(
		names.filter((n) => !n.endsWith(".dmg")),
		{ TAG: "v0.5.8", CHANNEL: "release", VERSION: "" },
	);
	assert.equal(r.status, 1);
	assert.equal(
		r.out.includes(
			"::error::the build made no PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
		),
		true,
		r.out,
	);
	assert.deepEqual(r.calls, []);
});

test("the inventory requires every release assets by name, including SHA256SUMS", () => {
	assert.deepEqual(attachedNames("0.5.8", "release"), [
		"prismalens-0.5.8-darwin-arm64.tar.gz",
		"prismalens-0.5.8-darwin-x64.tar.gz",
		"prismalens-0.5.8-linux-arm64.tar.gz",
		"prismalens-0.5.8-linux-x64.tar.gz",
		"prismalens-0.5.8-win32-x64.zip",
		"PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
		"PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
		"prismalens-app_0.5.8_amd64-unsigned.deb",
		"latest.yml",
		"latest-linux.yml",
		"latest-mac.yml",
		"prismalens-0.5.8.cdx.json",
		"release-artifacts.json",
		"SHA256SUMS",
	]);
	const r = inventory(
		stepOf("release.yml", "inventory", INVENTORY),
		"0.5.8",
		"release",
		({ draft }) =>
			renameSync(join(draft, "latest.yml"), join(draft, "stray.bin")),
	);
	assert.equal(r.status, 1, r.out);
	assert.deepEqual(
		[
			r.out.includes(
				"::error::the draft's assets are not exactly the release set (< expected, > attached)",
			),
			r.out.includes("< latest.yml"),
			r.out.includes("> stray.bin"),
		],
		[true, true, true],
		r.out,
	);
});

// A tag's budgets can't be changed after it is cut, so a build from one is judged by the
// dispatching commit's (run 47560230288, v0.5.10).
const TOOLS_BUDGETS = ".release-tools/scripts/artifact-sizes.json";
const BUDGET_GATES = {
	"build-standalone-cli.yml": "Gate the archive",
	"build-desktop-app.yml": "Check the app's size, file count and path lengths",
};

/** The build job's checkouts, in order, and whether each comes before the budget gate. */
function budgetCheckouts(file) {
	const { steps } = workflow(file).jobs.build;
	const gate = steps.findIndex((s) => s.name === BUDGET_GATES[file]);
	assert.notEqual(gate, -1, `${file} has no "${BUDGET_GATES[file]}" step`);
	return steps.flatMap((s, i) =>
		String(s.uses).startsWith("actions/checkout@")
			? [
					{
						beforeGate: i < gate,
						if: s.if,
						with: {
							...s.with,
							...(s.with["sparse-checkout"] && {
								"sparse-checkout": s.with["sparse-checkout"].trim().split("\n"),
							}),
						},
					},
				]
			: [],
	);
}

const TAG_THEN_TOOLS_CHECKOUT = [
	{
		beforeGate: true,
		if: undefined,
		with: { ref: "${{ inputs.release-tag }}" },
	},
	{
		beforeGate: true,
		if: undefined,
		with: {
			ref: "${{ github.sha }}",
			path: ".release-tools",
			"sparse-checkout": ["scripts/artifact-sizes.json"],
			"sparse-checkout-cone-mode": false,
			"persist-credentials": false,
		},
	},
];

test("the standalone build checks out the dispatching commit's budgets under .release-tools, unconditionally, after the tag and before the gate", () => {
	assert.deepEqual(
		budgetCheckouts("build-standalone-cli.yml"),
		TAG_THEN_TOOLS_CHECKOUT,
	);
});

// An existing draft's tag holds no stock-Linux wrapper, so that comes from the dispatching commit too.
test("the desktop build checks out the dispatching commit's budgets and stock-Linux smoke wrapper under .release-tools, unconditionally, after the tag and before the gate, then the pinned alpha client under .alpha only after the gate on an untagged, non-signing-verification run", () => {
	const [tag, tools] = TAG_THEN_TOOLS_CHECKOUT;
	assert.deepEqual(budgetCheckouts("build-desktop-app.yml"), [
		{ ...tag, with: { ref: "${{ inputs.ref || inputs.release-tag }}" } },
		{
			...tools,
			with: {
				...tools.with,
				"sparse-checkout": [
					"scripts/artifact-sizes.json",
					"apps/desktop/scripts/smoke-stock-linux.sh",
				],
			},
		},
		{
			beforeGate: false,
			if: "inputs.release-tag == '' && !inputs.verify-release-signing && runner.os != 'Linux'",
			with: {
				ref: "0090753eef32a90015e9eda6e992090ab7c0c94b",
				path: ".alpha",
				"persist-credentials": false,
			},
		},
	]);
});

/** Runs a step's script in `cwd`, which stands in for the tag's checkout. */
function runInCheckout(script, cwd, env = {}) {
	const r = spawnSync("bash", ["-e", "-c", script], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
	assert.equal(r.status, 0, r.stderr);
	return r.stdout;
}

test("the standalone gate hands check-artifact.mjs the archive and the .release-tools budgets", () => {
	const box = mkdtempSync(join(tmpdir(), "pl-budgets-"));
	const archive = "dist/standalone/prismalens-0.5.10-linux-x64.tar.gz";
	mkdirSync(join(box, "dist", "standalone"), { recursive: true });
	writeFileSync(join(box, archive), "");
	const step = stepOf(
		"build-standalone-cli.yml",
		"build",
		BUDGET_GATES["build-standalone-cli.yml"],
	);
	// `node` is a shell function here, so the script's arguments are recorded and nothing runs.
	const out = runInCheckout(`node() { printf '%s\n' "$@"; }\n${step.run}`, box);
	assert.deepEqual(out.trim().split("\n"), [
		"scripts/check-artifact.mjs",
		archive,
		"--sizes",
		TOOLS_BUDGETS,
	]);
});

test("the desktop gate takes its two reference numbers from the .release-tools file, not the tag's", () => {
	const box = mkdtempSync(join(tmpdir(), "pl-budgets-"));
	const budgets = (path, mb, files) => {
		mkdirSync(dirname(join(box, path)), { recursive: true });
		writeFileSync(
			join(box, path),
			JSON.stringify({ "desktop-Linux": { mb, files } }),
		);
	};
	budgets("scripts/artifact-sizes.json", 1, 2);
	budgets(TOOLS_BUDGETS, 11, 22);
	const gate = "apps/desktop/scripts/check-release-paths.mjs";
	mkdirSync(dirname(join(box, gate)), { recursive: true });
	writeFileSync(
		join(box, gate),
		"console.log(JSON.stringify(process.argv.slice(2)));\n",
	);
	const step = stepOf(
		"build-desktop-app.yml",
		"build",
		BUDGET_GATES["build-desktop-app.yml"],
	);
	// The Actions expression adds --paths on Windows only; on Linux it is empty.
	const out = runInCheckout(step.run.replace(/\$\{\{.*?\}\}/g, ""), box, {
		RUNNER_OS: "Linux",
		DESKTOP_DIR: "apps/desktop",
	});
	assert.deepEqual(JSON.parse(out), ["--base-mb", "11", "--base-files", "22"]);
});

const FIND_APPS = "Find the apps in the checked-out tree";
const BEFORE_MOVE = ["packages/cli", "packages/desktop"];
const AFTER_MOVE = ["apps/runtime", "apps/desktop"];

/** A tree holding a manifest in each of `dirs`, and what the find step puts in the job's environment there. */
function checkedOut(file, dirs) {
	const tree = mkdtempSync(join(tmpdir(), "pl-layout-"));
	for (const dir of dirs) {
		mkdirSync(join(tree, dir), { recursive: true });
		writeFileSync(
			join(tree, dir, "package.json"),
			'{"name":"x","version":"0.6.1"}',
		);
	}
	writeFileSync(join(tree, "env"), "");
	runInCheckout(stepOf(file, "build", FIND_APPS).run, tree, {
		GITHUB_ENV: "env",
	});
	const lines = readFileSync(join(tree, "env"), "utf8").trim().split("\n");
	return { tree, env: Object.fromEntries(lines.map((l) => l.split("="))) };
}

test("a release build finds the apps of a draft cut before the six-workspace move, and of one cut after", () => {
	const found = (file, dirs) => checkedOut(file, dirs).env;
	assert.deepEqual(
		[BEFORE_MOVE, AFTER_MOVE].map((dirs) => [
			found("build-standalone-cli.yml", dirs),
			found("build-desktop-app.yml", dirs),
		]),
		[
			[
				{ RUNTIME_DIR: "packages/cli", BUNDLED_LIBRARY: "@prismalens/api" },
				{ RUNTIME_DIR: "packages/cli", DESKTOP_DIR: "packages/desktop" },
			],
			[
				{ RUNTIME_DIR: "apps/runtime", BUNDLED_LIBRARY: "@prismalens/wire" },
				{ RUNTIME_DIR: "apps/runtime", DESKTOP_DIR: "apps/desktop" },
			],
		],
	);
	for (const file of Object.keys(BUDGET_GATES))
		assert.throws(() => found(file, ["elsewhere"]), { code: "ERR_ASSERTION" });
});

test("the release builds look for the apps right after the checkouts, and no later step names either layout's folder", () => {
	const named = Object.keys(BUDGET_GATES).flatMap((file) => {
		const { steps } = workflow(file).jobs.build;
		assert.equal(
			steps.findIndex((s) => s.name === FIND_APPS),
			2,
			file,
		);
		return steps
			.slice(3)
			.filter((s) =>
				/(?<!\.release-tools\/)\b(apps|packages)[\\/](runtime|desktop|cli|wire|@prismalens)\b/.test(
					`${s.run ?? ""}\n${s["working-directory"] ?? ""}`,
				),
			)
			.map((s) => `${file}: ${s.name}`);
	});
	assert.deepEqual(named, []);
});

test("the nightly stamp and the packed version come from the layout's own manifest and tarball", () => {
	for (const dirs of [BEFORE_MOVE, AFTER_MOVE]) {
		const versions = (file, stamped) => {
			const { tree, env } = checkedOut(file, dirs);
			runInCheckout(
				stepOf(file, "build", "Stamp the nightly version").run,
				tree,
				{ ...env, VERSION: "0.6.2" },
			);
			return stamped.map(
				(dir) =>
					JSON.parse(readFileSync(join(tree, dir, "package.json"), "utf8"))
						.version,
			);
		};
		assert.deepEqual(
			[
				versions("build-standalone-cli.yml", dirs),
				versions("build-desktop-app.yml", dirs),
			],
			[
				["0.6.2", "0.6.1"],
				["0.6.2", "0.6.2"],
			],
		);
	}
});

test("the SBOM must hold the first-party library its layout bundles, and no other will do", () => {
	const step = stepOf(
		"build-standalone-cli.yml",
		"build",
		"CycloneDX SBOM of the shipped tree (linux-x64)",
	);
	const sbom = (dirs, component) => {
		const { tree, env } = checkedOut("build-standalone-cli.yml", dirs);
		mkdirSync(join(tree, "dist/standalone"), { recursive: true });
		writeFileSync(
			join(tree, "dist/standalone/prismalens-0.6.1-linux-x64.tar.gz"),
			"",
		);
		return runStep(
			step,
			{
				...env,
				GITHUB_WORKSPACE: tree,
				BOM: JSON.stringify({
					bomFormat: "CycloneDX",
					components: [{ name: component }],
				}),
			},
			{
				tar: 'mkdir -p "$4/prismalens-0.6.1-linux-x64/app"',
				npm: 'printf %s "$BOM"',
			},
			tree,
		).stdout.trim();
	};
	assert.equal(sbom(BEFORE_MOVE, "@prismalens/api"), "1 components");
	assert.equal(sbom(AFTER_MOVE, "@prismalens/wire"), "1 components");
	assert.throws(
		() => sbom(BEFORE_MOVE, "@prismalens/wire"),
		/no @prismalens\/api component/,
	);
	assert.throws(
		() => sbom(AFTER_MOVE, "@prismalens/api"),
		/no @prismalens\/wire component/,
	);
});

/** Whether a PR changing only `path` starts the workflow: its last matching `paths` pattern decides. */
const startsOn = (file, path) =>
	workflow(file).on.pull_request.paths.reduce(
		(on, p) =>
			matchesGlob(path, p.replace(/^!/, "")) ? !p.startsWith("!") : on,
		false,
	);

test("a PR builds the archives when it changes shipped source, and not for its tests or docs alone", () => {
	const on = (paths) =>
		paths.filter((p) => startsOn("build-standalone-cli.yml", p));
	const shipped = [
		"apps/runtime/src/bootstrap/main.ts",
		"apps/runtime/package.json",
		"apps/web/src/router.tsx",
		"packages/wire/src/index.ts",
		"packages/agent-host/src/launch.ts",
		"packages/@prismalens/database/prisma/sqlite/schema/main.prisma",
		// The archive copies these texts in, and `wire` ships what the registry tool generates.
		"apps/desktop/licences/sources.json",
		"tools/registry/src/gen/extract.ts",
	];
	assert.deepEqual(on(shipped), shipped);
	assert.deepEqual(
		on([
			"apps/runtime/src/cli/startup-logging.test.ts",
			"apps/runtime/test/tiers.spec.ts",
			"apps/runtime/README.md",
			"apps/web/design/GUIDELINES.md",
			"apps/web/e2e/stacks.ts",
			"packages/wire/README.md",
			"packages/agent-host/src/launch.test.ts",
			"apps/desktop/licences/README.md",
			"apps/desktop/licences/sources.test.mjs",
			"apps/desktop/src/main.ts",
			"tools/registry/README.md",
			"tools/registry/src/gen/README.md",
			"tools/registry/src/gen/extract.test.ts",
			"tools/registry/src/gen/extract.spec.ts",
			"docs/README.md",
		]),
		[],
	);
});

test("no step in either build workflow reads the tag checkout's artifact-sizes.json, by path or by check-artifact.mjs's default", () => {
	const readers = Object.keys(BUDGET_GATES).flatMap((file) =>
		Object.entries(workflow(file).jobs).flatMap(([job, { steps = [] }]) =>
			steps
				.filter(({ run = "" }) => {
					const byPath =
						/(?<!\.release-tools\/)scripts\/artifact-sizes\.json/.test(run);
					const byDefault =
						run.includes("check-artifact.mjs") &&
						!run.includes(`--sizes ${TOOLS_BUDGETS}`);
					return byPath || byDefault;
				})
				.map((s) => `${file} ${job}: ${s.name}`),
		),
	);
	assert.deepEqual(readers, []);
});

/** The Lint job's facts step, run in a checkout holding one opencode pin and a fact verified on `verifiedAt`. */
function factsStep(verifiedAt) {
	const box = mkdtempSync(join(tmpdir(), "pl-facts-"));
	const scripts = fileURLToPath(new URL(".", import.meta.url));
	mkdirSync(join(box, "scripts"));
	for (const f of ["agent-facts.mjs", "agent-pins.mjs"])
		copyFileSync(join(scripts, f), join(box, "scripts", f));
	const put = (path, text) => {
		mkdirSync(dirname(join(box, path)), { recursive: true });
		writeFileSync(join(box, path), text);
	};
	put(
		"packages/wire/src/providers/agent/opencode/pin.json",
		JSON.stringify({
			cli: { package: "opencode-ai", version: "0.72.1", channel: "npm" },
		}),
	);
	put(
		"packages/agent-adapters/package.json",
		JSON.stringify({ devDependencies: {} }),
	);
	// Only the stub `pnpm turbo run build --filter=prismalens...` puts the registry in dist.
	put(
		"fixture/harness.js",
		`export const HARNESS_REGISTRY = { opencode: { id: "opencode", channel: { npm: "opencode-ai" }, facts: { rewindVia: { value: "replay", via: "source", verifiedAt: { cli: ${JSON.stringify(verifiedAt)}, adapter: null }, where: "acpRpcDispatcher.ts initialize" } } } };
export const staleFacts = (facts, at) => Object.entries(facts).filter(([, f]) => f.verifiedAt.cli !== at.cli).map(([n, f]) => \`\${n} (\${f.via}, checked on cli \${f.verifiedAt.cli})\`);
`,
	);
	const bin = join(box, "bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "pnpm"),
		[
			"#!/usr/bin/env bash",
			'[ "$*" = "turbo run build --filter=prismalens..." ] || { echo "unexpected: pnpm $*" >&2; exit 2; }',
			"mkdir -p packages/wire/dist/config/providers",
			"cp fixture/harness.js packages/wire/dist/config/providers/harness.js",
			"",
		].join("\n"),
	);
	chmodSync(join(bin, "pnpm"), 0o755);
	const step = stepOf("ci.yml", "lint", "Agent facts name their pins");
	const r = spawnSync(
		"bash",
		["-e", "-c", `PATH="$(cd "$STUBS" && pwd):$PATH"\n${step.run}`],
		{ cwd: box, encoding: "utf8", env: { ...process.env, STUBS: bin } },
	);
	rmSync(box, { recursive: true, force: true });
	return { status: r.status, stdout: r.stdout.trim() };
}

test("CI gate waits on the always-run Lint job, whose facts step fails when a pin moved past a fact's verifiedAt and passes when the fact names the pin", () => {
	const ci = workflow("ci.yml");
	assert.equal(ci.jobs["ci-gate"].needs.includes("lint"), true);
	assert.equal(
		ci.jobs.lint.if,
		"needs.changes.outputs.skip != 'true' && needs.changes.outputs.reused != 'true'",
	);
	assert.equal(
		stepOf("ci.yml", "lint", "Agent facts name their pins").if,
		undefined,
	);
	assert.deepEqual(
		[factsStep("0.71.1"), factsStep("0.72.1")],
		[
			{
				status: 1,
				stdout: [
					"Facts checked on other versions than the pins; re-read each and move its verifiedAt:",
					"- opencode: rewindVia (source, checked on cli 0.71.1), read in `acpRpcDispatcher.ts initialize`",
				].join("\n"),
			},
			{ status: 0, stdout: "every agent fact names its row's pins" },
		],
	);
});

/**
 * The clock-40 job's faketime install, with apt stubbed: `archive` says whether the canonical
 * archive's universe has faketime, `mirror` whether the image's own mirror index does.
 */
function faketimeStep({ mirror, archive }) {
	const box = mkdtempSync(join(tmpdir(), "pl-faketime-"));
	const bin = join(box, "bin");
	const sources = join(box, "sources.list.d");
	mkdirSync(bin);
	mkdirSync(sources);
	const ubuntuSources = [
		"Types: deb",
		"URIs: http://archive.ubuntu.com/ubuntu",
		"Suites: resolute",
		"Components: main",
	].join("\n");
	writeFileSync(join(sources, "ubuntu.sources"), `${ubuntuSources}\n`);
	writeFileSync(
		join(sources, "vendor.list"),
		"deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n",
	);
	const stub = (name, body) => {
		writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	const parseAptScope = [
		'sourcelist=""',
		'sourceparts=""',
		'while [ "$#" -gt 0 ]; do',
		'  case "$1" in',
		"    -o)",
		'      case "$2" in',
		'        Dir::Etc::sourcelist=*) sourcelist="${2#Dir::Etc::sourcelist=}" ;;',
		'        Dir::Etc::sourceparts=*) sourceparts="${2#Dir::Etc::sourceparts=}" ;;',
		"      esac",
		"      shift 2",
		"      ;;",
		"    *) break ;;",
		"  esac",
		"done",
		'if [ "$sourcelist" != "/dev/null" ] || [ -z "$sourceparts" ] || [ ! -d "$sourceparts" ]; then',
		'  echo "E: Failed to fetch https://packages.microsoft.com/ubuntu/24.04/prod/dists/noble/InRelease  403  Forbidden" >&2',
		"  exit 100",
		"fi",
		'if [ "$(cd "$sourceparts" && pwd -P)" = "$(cd "$APT_SOURCES_DIR" && pwd -P)" ] || [ -e "$sourceparts/vendor.list" ]; then',
		'  echo "E: Failed to fetch https://packages.microsoft.com/ubuntu/24.04/prod/dists/noble/InRelease  403  Forbidden" >&2',
		"  exit 100",
		"fi",
		'cmp -s "$APT_SOURCES_DIR/ubuntu.sources" "$sourceparts/ubuntu.sources" || { echo "missing or altered ubuntu.sources" >&2; exit 101; }',
		'files=$(ls -1 "$sourceparts" | LC_ALL=C sort | tr "\\n" "," | sed "s/,$//")',
		'[ ! -f "$sourceparts/pl-universe.list" ] || cp "$sourceparts/pl-universe.list" "$BOX/pl-universe.list"',
	].join("\n");
	stub("sudo", '"$@"');
	stub("lsb_release", '[ "$1" = -cs ] && echo resolute');
	stub(
		"apt-get",
		[parseAptScope, 'echo "apt-get $* [$files]" >> "$BOX/apt.log"'].join("\n"),
	);
	stub(
		"apt-cache",
		[
			parseAptScope,
			'[ "$1 $2" = "policy faketime" ] || { echo "policy listing"; exit 0; }',
			'echo "apt-cache $* [$files]" >> "$BOX/apt.log"',
			`if ${mirror ? "true" : "false"} || { ${archive ? "true" : "false"} && grep -qs universe "$sourceparts"/*.list; }; then`,
			'  echo "  Candidate: 0.9.10+2024-06-05+gba9ed5b2-0.6build1"',
			"else",
			'  echo "  Candidate: (none)"',
			"fi",
		].join("\n"),
	);
	const step = stepOf("nightly.yml", "clock-ahead", "Install libfaketime");
	const r = spawnSync(
		"bash",
		["-e", "-c", `PATH="$(cd "$STUBS" && pwd):$PATH"\n${step.run}`],
		{
			cwd: box,
			encoding: "utf8",
			env: { ...process.env, STUBS: bin, BOX: box, APT_SOURCES_DIR: sources },
		},
	);
	const read = (p) => (existsSync(p) ? readFileSync(p, "utf8").trim() : null);
	const out = {
		status: r.status,
		apt: read(join(box, "apt.log"))?.split("\n") ?? [],
		added: read(join(box, "pl-universe.list")),
		notes: r.stdout
			.split("\n")
			.filter((l) => l.startsWith("::"))
			.map((l) => l.trim()),
	};
	rmSync(box, { recursive: true, force: true });
	return out;
}

test("the faketime install scopes apt to Ubuntu sources, uses the image's index when it has faketime, adds the archive's universe when it does not, and fails by name when neither has it", () => {
	assert.deepEqual(
		[
			faketimeStep({ mirror: true, archive: true }),
			faketimeStep({ mirror: false, archive: true }),
			faketimeStep({ mirror: false, archive: false }),
		],
		[
			{
				status: 0,
				apt: [
					"apt-get update -qq [ubuntu.sources]",
					"apt-cache policy faketime [ubuntu.sources]",
					"apt-get install -y --no-install-recommends faketime [ubuntu.sources]",
				],
				added: null,
				notes: [],
			},
			{
				status: 0,
				apt: [
					"apt-get update -qq [ubuntu.sources]",
					"apt-cache policy faketime [ubuntu.sources]",
					"apt-get update -qq [pl-universe.list,ubuntu.sources]",
					"apt-cache policy faketime [pl-universe.list,ubuntu.sources]",
					"apt-get install -y --no-install-recommends faketime [pl-universe.list,ubuntu.sources]",
				],
				added: "deb http://archive.ubuntu.com/ubuntu resolute universe",
				notes: [
					"::warning::apt has no faketime candidate after update; adding archive.ubuntu.com resolute universe",
				],
			},
			{
				status: 1,
				apt: [
					"apt-get update -qq [ubuntu.sources]",
					"apt-cache policy faketime [ubuntu.sources]",
					"apt-get update -qq [pl-universe.list,ubuntu.sources]",
					"apt-cache policy faketime [pl-universe.list,ubuntu.sources]",
				],
				added: "deb http://archive.ubuntu.com/ubuntu resolute universe",
				notes: [
					"::warning::apt has no faketime candidate after update; adding archive.ubuntu.com resolute universe",
					"::error::faketime has no install candidate, even from archive.ubuntu.com resolute universe",
				],
			},
		],
	);
});

/** The desktop build's Electron cache step, run on a lockfile holding `lock`, on a Linux X64 runner. */
function electronCacheStep(lock) {
	const box = mkdtempSync(join(tmpdir(), "pl-electron-cache-"));
	writeFileSync(join(box, "pnpm-lock.yaml"), lock);
	const env = join(box, "env");
	const output = join(box, "output");
	writeFileSync(env, "");
	writeFileSync(output, "");
	const step = stepOf(
		"build-desktop-app.yml",
		"build",
		"Electron cache folders and key",
	);
	const r = spawnSync("bash", ["-e", "-c", step.run], {
		cwd: box,
		encoding: "utf8",
		env: {
			...process.env,
			RUNNER_TEMP: "/rt",
			HOME: "/h",
			XDG_CACHE_HOME: "",
			RUNNER_OS: "Linux",
			RUNNER_ARCH: "X64",
			GITHUB_ENV: env,
			GITHUB_OUTPUT: output,
		},
	});
	const out = {
		status: r.status,
		env: readFileSync(env, "utf8").trim().split("\n").filter(Boolean),
		output: readFileSync(output, "utf8").trim().split("\n").filter(Boolean),
		error: r.stdout.trim(),
	};
	rmSync(box, { recursive: true, force: true });
	return out;
}

test("the desktop build restores @electron/get's default cache, which electron-builder downloads the Electron zip into, and electron-builder's toolset cache before install, keyed on both versions from the lockfile, and fails by name without them", () => {
	const steps = workflow("build-desktop-app.yml").jobs.build.steps;
	const at = (name) => steps.findIndex((s) => s.name === name);
	const cache = steps[at("Electron cache folders and key") + 1];
	assert.deepEqual(
		{
			order: at("Electron cache folders and key") < at("Install dependencies"),
			uses: cache.uses,
			path: cache.with.path.trim().split("\n"),
			key: cache.with.key,
		},
		{
			order: true,
			uses: "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
			path: [
				"${{ steps.electron-cache.outputs.electron }}",
				"${{ runner.temp }}/electron-builder-cache",
			],
			key: "${{ steps.electron-cache.outputs.key }}",
		},
	);
	const lock = [
		"packages:",
		"",
		"  electron-builder@27.0.0-alpha.17:",
		"    resolution: {integrity: sha512-x}",
		"",
		"  electron@45.6.1:",
		"    resolution: {integrity: sha512-y}",
		"",
		"snapshots:",
		"",
		"  electron-builder@27.0.0-alpha.17(electron-builder-squirrel-windows@26.15.3):",
		"  electron@45.6.1:",
		"",
	].join("\n");
	assert.deepEqual(
		[electronCacheStep(lock), electronCacheStep("packages:\n")],
		[
			{
				status: 0,
				env: [
					"electron_config_cache=/h/.cache/electron",
					"ELECTRON_BUILDER_CACHE=/rt/electron-builder-cache",
				],
				output: [
					"electron=/h/.cache/electron",
					"key=electron-Linux-X64-45.6.1-builder-27.0.0-alpha.17",
				],
				error: "",
			},
			{
				status: 1,
				env: [
					"electron_config_cache=/h/.cache/electron",
					"ELECTRON_BUILDER_CACHE=/rt/electron-builder-cache",
				],
				output: ["electron=/h/.cache/electron"],
				error:
					"::error::pnpm-lock.yaml names no electron or electron-builder version",
			},
		],
	);
});

test("every shell script in the repository parses", () => {
	const scripts = spawnSync("git", ["ls-files", "*.sh"], { encoding: "utf8" })
		.stdout.trim()
		.split("\n");
	assert.ok(scripts.includes("apps/desktop/scripts/smoke-stock-linux.sh"));
	const { stdout, stderr } = spawnSync(
		"bash",
		["-c", 'for f; do bash -n "$f" || echo "$f"; done', "parse", ...scripts],
		{ encoding: "utf8" },
	);
	assert.equal(stdout, "", stderr);
});

test("the desktop build smokes the native installer on stock Ubuntu before anything relaxes its protections, and Windows and macOS keep smoke-native.mjs", () => {
	const wf = workflow("build-desktop-app.yml");
	const { steps } = wf.jobs.build;
	const script = "apps/desktop/scripts/smoke-stock-linux.sh";
	const stock = steps.filter((entry) =>
		String(entry.run ?? "").includes(script),
	);
	assert.equal(stock.length, 1, `one build step runs ${script}`);
	const [step] = stock;
	const at = steps.indexOf(step);
	const update = steps.findIndex(
		(entry) =>
			entry.name === "Prove signed native updates in both channel directions",
	);
	assert.equal(at < update, true, "stock smoke runs before the update smoke");
	assert.equal(step.env.INSTALLER, "${{ steps.native.outputs.file }}");
	assert.equal(step["continue-on-error"], undefined);
	assert.equal([undefined, "runner.os == 'Linux'"].includes(step.if), true);

	const restrictionOff =
		/apparmor_restrict_unprivileged_userns\s*=\s*["']?0|\b0\b.*(\|\s*sudo\s+tee|>).*apparmor_restrict|\baa-(teardown|disable|complain)\b|apparmor_parser\s+(-R|--remove)|systemctl\s+(stop|disable|mask)\s+apparmor|service\s+apparmor\s+(stop|teardown)/;
	const bypass =
		/--appimage-extract|--no-sandbox|--disable-setuid-sandbox|(APPIMAGE_EXTRACT_AND_RUN(_GO)?|ELECTRON_DISABLE_SANDBOX)(=|":)/;
	const source = readFileSync(
		new URL(`../${script}`, import.meta.url),
		"utf8",
	).replace(/^\s*#.*$/gm, "");
	const launch = `${step.run}\n${source}`;
	assert.match(
		launch,
		/^\s*sudo sysctl -w kernel\.apparmor_restrict_unprivileged_userns=1\s*$/m,
	);
	assert.match(launch, /^\s*unset\b.*\bELECTRON_DISABLE_SANDBOX\b/m);
	const earlierRuns = steps.slice(0, at).map((entry) => entry.run ?? "");
	assert.doesNotMatch([...earlierRuns, launch].join("\n"), restrictionOff);
	assert.doesNotMatch(launch, bypass);
	assert.doesNotMatch(
		JSON.stringify([wf.env, wf.jobs.build.env, step.env]),
		bypass,
	);

	const record = (name) => `printf '%s|' ${name} "$@"; echo`;
	const calls = (target, os) =>
		runStep(
			target,
			{
				RUNNER_OS: os,
				DESKTOP_DIR: "apps/desktop",
				GITHUB_WORKSPACE: "/work",
				INSTALLER: "/work/native/the installer",
			},
			{ "xvfb-run": record("xvfb-run"), node: record("node") },
		)
			.stdout.trim()
			.split("\n");
	assert.deepEqual(calls(step, "Linux"), [
		`xvfb-run|--auto-servernum|bash|.release-tools/${script}|/work/native/the installer|/work/desktop-native-Linux.png|`,
	]);

	const native = stepOf(
		"build-desktop-app.yml",
		"build",
		"Install the native installer, open the app and uninstall it (xvfb on Linux)",
	);
	assert.equal(native.if, undefined);
	assert.equal(native.env.INSTALLER, "${{ steps.native.outputs.file }}");
	const systems = ["Windows", "macOS"];
	assert.deepEqual(
		systems.map((os) => calls(native, os)),
		systems.map((os) => [
			`node|apps/desktop/scripts/smoke-native.mjs|/work/native/the installer|/work/desktop-native-${os}.png|`,
		]),
	);
});
