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

test("stable and nightly package publishers share a queue that keeps pending jobs", () => {
	const queue = {
		group: "package-managers",
		"cancel-in-progress": false,
		queue: "max",
	};
	assert.deepEqual(
		workflow("release.yml").jobs["package-managers"].concurrency,
		queue,
	);
	assert.deepEqual(
		workflow("nightly.yml").jobs["nightly-package-managers"].concurrency,
		queue,
	);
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
		shadow: "${{ needs.changes.outputs.e2e_shadow }}",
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

test("the e2e job holds issues: write for its quarantine reporter, which a called workflow cannot get from its caller alone", () => {
	const e2e = workflow("e2e-browser.yml").jobs.e2e;
	assert.deepEqual(e2e.permissions, { contents: "read", issues: "write" });
	assert.equal(
		e2e.steps.some((s) => s.uses === "./.github/actions/report-failure"),
		true,
	);
	assert.deepEqual(workflow("ci.yml").jobs.e2e.permissions, {
		contents: "read",
		issues: "write",
	});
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

test("the lint job may read the issues its quarantine check looks up (#1154)", () => {
	assert.deepEqual(workflow("ci.yml").jobs.lint.permissions, {
		contents: "read",
		issues: "read",
	});
});

test("draft code changes run install ownership on Linux, leave macOS and Windows to the nightly, and skip packing and clock-ahead tests", () => {
	const { jobs } = workflow("ci.yml");
	// A draft plan turns `ship` off (ci-plan.test.mjs), which skips `pack`.
	assert.equal(jobs.pack.if, "needs.changes.outputs.ship == 'true'");
	assert.match(
		jobs["test-later"].if,
		/needs\.changes\.outputs\.draft != 'true'/,
	);
	assert.deepEqual(jobs.pack.needs, ["build", "changes"]);
	const proofs = workflow("proofs.yml").jobs;
	assert.equal(
		proofs.pack.if,
		"(inputs.full || inputs.sim || (inputs.code && !inputs.ci) || inputs.suite == 'launchd-update') && !github.event.pull_request.draft && (inputs.tarballs == '' || inputs.ref != '')",
	);
	assert.equal(proofs["update-ownership"].if, "inputs.ownership");
	assert.equal(
		proofs["update-ownership"].strategy.matrix.os,
		"${{ fromJSON(inputs.ownership_os) }}",
	);
	const { inputs } = workflow("proofs.yml").on.workflow_call;
	assert.deepEqual(JSON.parse(inputs.ownership_os.default), [
		"ubuntu-latest",
		"macos-latest",
		"windows-latest",
	]);
	assert.equal(jobs.proofs.with.ownership_os, '["ubuntu-latest"]');
	assert.equal(
		Object.hasOwn(workflow("nightly.yml").jobs.proofs.with, "ownership_os"),
		false,
	);
	assert.equal(jobs.build.if, "needs.changes.outputs.code == 'true'");
	assert.equal(
		jobs.lint.if,
		"needs.changes.outputs.skip != 'true' && needs.changes.outputs.reused != 'true'",
	);
	for (const id of ["test", "build", "lint"])
		assert.doesNotMatch(String(jobs[id].if), /draft/, id);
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
	"test-later": "skipped",
	pack: "skipped",
	"packed-smoke": "skipped",
	"packed-intake": "skipped",
	lint: "success",
	e2e: "skipped",
	installer: "skipped",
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
	installer: "false",
	ownership: "true",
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
		assert.match(ready.out, /did not succeed: test-later=skipped\n/);
	}
});

test("CI gate stays red for a code draft whose lint, build, unit tests or ownership proofs did not run", () => {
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

test("CI gate accepts a skipped installer test only when the plan says `installer` is false", () => {
	const results = {
		...DRAFT_RESULTS,
		"test-later": "success",
		pack: "success",
		"packed-smoke": "success",
		proofs: "success",
	};
	const plan = { ...DRAFT_PLAN, draft: "false" };
	const off = runGate(results, plan);
	assert.equal(off.status, 0, off.out);
	for (const installer of ["true", "", undefined]) {
		const r = runGate(results, { ...plan, installer });
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /did not succeed: installer=skipped\n/);
	}
	const failed = runGate({ ...results, installer: "failure" }, plan);
	assert.equal(failed.status, 1, failed.out);
	assert.match(failed.out, /did not succeed: installer=failure\n/);
});

test("CI gate accepts a reused release PR's skips of unit tests and lint only when the plan says reused", () => {
	const results = {
		changes: "success",
		build: "success",
		test: "skipped",
		"test-coverage": "skipped",
		"test-later": "skipped",
		pack: "success",
		"packed-smoke": "success",
		"packed-intake": "success",
		installer: "success",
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
		installer: "true",
		ownership: "true",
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
			/did not succeed: test=skipped, test-coverage=skipped, test-later=skipped, lint=skipped\n/,
		);
	}
	const packed = runGate(
		{ ...results, pack: "skipped" },
		{ ...outputs, reused: "true" },
	);
	assert.equal(packed.status, 1, packed.out);
	assert.match(packed.out, /did not succeed: pack=skipped\n/);
});

test("CI gate accepts skipped api floors, clock-ahead run and proofs only when the plan says `api` and `proofs` are false", () => {
	const results = {
		...DRAFT_RESULTS,
		"test-coverage": "skipped",
		"test-later": "skipped",
		proofs: "skipped",
	};
	const plan = { ...DRAFT_PLAN, draft: "false", api: "false", proofs: "false" };
	const off = runGate(results, plan);
	assert.equal(off.status, 0, off.out);
	for (const value of ["true", "", undefined]) {
		const api = runGate(results, { ...plan, api: value });
		assert.equal(api.status, 1, api.out);
		assert.match(
			api.out,
			/did not succeed: test-later=skipped, test-coverage=skipped\n/,
		);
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
	// Any other value reaches the gated turbo run, its last line.
	assert.equal(
		step.run.trim().split("\n").at(-1),
		"node scripts/warnings-gate.mjs unit -- pnpm turbo run test --filter='!prismalens' $AFFECTED",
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
			{ node: 'echo "$*"' },
		).stdout.trim();
	const base =
		"scripts/warnings-gate.mjs unit -- pnpm turbo run test --filter=!prismalens";
	assert.equal(
		args("true", "--affected"),
		`${base} --filter=...[HEAD^1] --filter=@prismalens/frontend`,
	);
	assert.equal(args("false", "--affected"), `${base} --affected`);
	assert.equal(args("true", ""), base);
});

/** The `test` job's matrix for the plan's `api` output: `include` picks one of two JSON literals. */
function testLegs(api) {
	const { include } = workflow("ci.yml").jobs.test.strategy.matrix;
	const [, off, on] = include.match(
		/^\$\{\{ fromJSON\(needs\.changes\.outputs\.api == 'false' && '([^']+)' \|\|\s+'([^']+)'\) \}\}$/,
	);
	return JSON.parse(api === "false" ? off : on);
}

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
		`exec vitest run --coverage ${replay} --outputFile.blob=.vitest/blob/api-replay.json --reporter=default --reporter=blob --reporter=../../scripts/lib/timeout-budget-reporter.mjs`,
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

test("the limits replay runs in its own leg in both clock modes, and the api's other legs exclude it", () => {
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
	assert.deepEqual(
		jobs["test-later"].strategy.matrix.include,
		Object.entries(legs).map(([part, vitest]) => ({ part, vitest })),
	);
	const later = jobs["test-later"].steps.find((s) => s.name === "Test");
	assert.equal(later.env.SELECT, "${{ matrix.vitest }}");
	assert.match(later.run, /vitest run \$SELECT --exclude /);
});

/** A git repo with a frontend e2e tree, committed as `base`, and a helper to commit a change on top. */
function draftRepo() {
	const repo = mkdtempSync(join(tmpdir(), "pl-draft-e2e-"));
	const git = (...args) => {
		const r = spawnSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
			{ cwd: repo, encoding: "utf8" },
		);
		assert.equal(r.status, 0, r.stderr);
	};
	const e2e = join(repo, "apps", "web", "e2e");
	mkdirSync(join(e2e, "journeys"), { recursive: true });
	git("init", "-q");
	for (const f of [
		"journeys/wipe.spec.ts",
		"journeys/other.spec.ts",
		"steps.ts",
	])
		writeFileSync(join(e2e, f), "// base\n");
	git("add", ".");
	git("commit", "-qm", "base");
	const change = (
		/** @type {Record<string, string | null>} */ files,
		shards = [1],
	) => {
		for (const [f, text] of Object.entries(files))
			if (text === null) git("rm", "-q", join(e2e, f));
			else writeFileSync(join(e2e, f), text);
		git("add", "-A");
		git("commit", "-qm", "change");
		const step = ciStep("e2e-changed", "Specs this PR changes");
		return shards
			.map((n) => runStep(step, { SHARD: String(n) }, {}, repo).out)
			.join("");
	};
	return { repo, change };
}

test("a draft runs the spec files it changes by name, not every spec that imports a changed module", () => {
	const { repo, change } = draftRepo();
	assert.equal(
		change({
			"journeys/wipe.spec.ts": 'test("wipes @reset-data", () => {});\n',
		}),
		"count=1\nselect=e2e/journeys/wipe.spec.ts\n",
	);
	const run = ciStep("e2e-changed", "Run the changed specs");
	assert.equal(run.if, "steps.specs.outputs.count != '0'");
	assert.equal(run.env.SELECT, "${{ steps.specs.outputs.select }}");
	assert.deepEqual(
		runWithPnpm(run, { SELECT: "e2e/journeys/wipe.spec.ts" }, repo).calls,
		[
			"build",
			"--filter @prismalens/frontend exec playwright install chromium",
			"--filter @prismalens/frontend test:e2e --project=chromium --project=journeys e2e/journeys/wipe.spec.ts --pass-with-no-tests",
			"--filter @prismalens/frontend test:e2e --project=chromium-reset --project=journeys-reset --workers=1 e2e/journeys/wipe.spec.ts --pass-with-no-tests",
		],
	);
	const basic = ciStep("e2e-changed", "Run the changed basic journeys");
	assert.equal(basic.env.SELECT, "${{ steps.specs.outputs.select }}");
	assert.deepEqual(
		runWithPnpm(basic, { ...basic.env, SELECT: "e2e/a.spec.ts" }).calls,
		[
			"--filter @prismalens/frontend test:e2e --project=basic-journeys --workers=2 e2e/a.spec.ts --pass-with-no-tests",
		],
	);
});

test("a draft that changes an e2e helper or fixture runs the specs that import it; one that only deletes a spec runs none", () => {
	const { change } = draftRepo();
	assert.equal(
		change({ "steps.ts": "// helper\n", "journeys/wipe.spec.ts": "// b\n" }),
		"count=2\nselect=--only-changed=HEAD^1 --shard=1/4\n",
	);
	assert.equal(
		change({ "journeys/other.spec.ts": null }),
		"count=0\nselect=\n",
	);
});

test("a draft's four browser shards split a helper's specs; specs by name all run on the first", () => {
	const job = workflow("ci.yml").jobs["e2e-changed"];
	const { shard } = job.strategy.matrix;
	assert.deepEqual(shard, [1, 2, 3, 4]);
	assert.equal(
		ciStep("e2e-changed", "Specs this PR changes").env.SHARD,
		"${{ matrix.shard }}",
	);
	assert.equal(
		draftRepo().change({ "steps.ts": "// helper\n" }, shard),
		shard
			.map((n) => `count=1\nselect=--only-changed=HEAD^1 --shard=${n}/4\n`)
			.join(""),
	);
	assert.equal(
		draftRepo().change({ "journeys/wipe.spec.ts": "// b\n" }, shard),
		`count=1\nselect=e2e/journeys/wipe.spec.ts\n${"count=0\nselect=\n".repeat(3)}`,
	);
});

test("draft E2E runs changed basic journeys separately in built mode", () => {
	const step = ciStep("e2e-changed", "Run the changed basic journeys");
	assert.ok(step, "e2e-changed has no basic journeys step");
	assert.equal(step.if, "steps.specs.outputs.count != '0'");
	assert.deepEqual(step.env, {
		PRISMALENS_E2E_BUILT: "1",
		PRISMALENS_SIM_PREBUILT: "1",
		PRISMALENS_E2E_BASIC_ONLY: "1",
		SELECT: "${{ steps.specs.outputs.select }}",
	});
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
	"candidate-admission",
	"desktop",
	"draft",
	"inventory",
	"launcher",
	"mirror",
	"mirror-notes",
	"npm",
	"package-managers",
	"publish-release",
	"release-please",
	"release-side-checks",
	"standalone",
	"sums",
	"upgrade-chain",
	"verify-install",
	"windows-draft-install",
];

test("the dispatch takes a required tag and a boolean dry-run that is off by default", () => {
	const { inputs } = workflow("release.yml").on.workflow_dispatch;
	assert.deepEqual(Object.keys(inputs), [
		"tag",
		"dry-run",
		"rehearsal",
		"version",
		"rehearsal-fault",
	]);
	assert.equal(inputs.tag.required, true);
	assert.deepEqual(
		[inputs["dry-run"].type, inputs["dry-run"].required],
		["boolean", false],
	);
	assert.equal(inputs["dry-run"].default, false);
});

test("a release push and a dispatch without dry-run run every release job, the Windows gate included", () => {
	assert.deepEqual(ran(simulate({ event: "push" })), EVERY_RELEASE_JOB);
	assert.deepEqual(
		ran(simulate({ event: "workflow_dispatch", inputs: { "dry-run": false } })),
		EVERY_RELEASE_JOB,
	);
});

test("a dry run runs the Windows gate and nothing that builds, publishes or edits the release", () => {
	const results = simulate({
		event: "workflow_dispatch",
		inputs: { "dry-run": true },
	});
	assert.deepEqual(ran(results), [
		"draft",
		"release-please",
		"windows-draft-install",
	]);
	const { jobs } = workflow("release.yml");
	const mutations = ran(results).flatMap((id) =>
		(jobs[id].steps ?? [])
			.filter((step) => !step.if || !step.if.includes("inputs.rehearsal"))
			.map((step) => step.run ?? "")
			.filter((r) =>
				/gh release (create|edit|upload|delete)|pack-launcher\.mjs --publish|git push/.test(
					r,
				),
			),
	);
	assert.deepEqual(mutations, []);
});

test("a dry run runs draft and the Windows gate with RELEASE_ENABLED unset or false", () => {
	for (const enabled of ["", "false"])
		assert.deepEqual(
			ran(
				simulate({
					event: "workflow_dispatch",
					inputs: { "dry-run": true },
					enabled,
				}),
			),
			["draft", "release-please", "windows-draft-install"],
			`RELEASE_ENABLED=${enabled}`,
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

test("a dry run whose draft job fails does not run the Windows gate, with or without RELEASE_ENABLED", () => {
	for (const enabled of ["", "true"])
		assert.deepEqual(
			ran(
				simulate({
					event: "workflow_dispatch",
					inputs: { "dry-run": true },
					enabled,
					ends: { draft: "failure" },
				}),
			),
			["draft", "release-please"],
			`RELEASE_ENABLED=${enabled}`,
		);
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
	"harness-admission-live",
	"live-pack",
	"macos-journeys",
	"packed-intake-live",
	"proofs",
	"report",
	"windows-journeys",
];
const NIGHT_PUBLICATION = [
	"candidate-admission",
	"nightly-desktop",
	"nightly-draft",
	"nightly-package-managers",
	"nightly-sums",
	"nightly-standalone",
	"publish",
];
const DISPATCH_PROOFS = [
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
		'nightly.yml:nightly-package-managers="publish"',
		'nightly.yml:publish="publish"',
		'release.yml:npm="publish"',
		'release.yml:package-managers="publish"',
		'release.yml:publish-release="publish"',
	]);
});

test("a failed Windows gate leaves publish-release, mirror, mirror-notes, npm, package-managers and verify-install skipped", () => {
	const results = simulate({
		event: "push",
		ends: { "windows-draft-install": "failure" },
	});
	assert.deepEqual(
		Object.keys(results)
			.filter((id) => results[id] === "skipped")
			.sort(),
		[
			"mirror",
			"mirror-notes",
			"mirror-rehearsal",
			"npm",
			"package-managers",
			"publish-release",
			"verify-install",
		],
	);
});

test("a failed sums job skips both the Windows gate and publish-release on a real release", () => {
	const results = simulate({ event: "push", ends: { sums: "failure" } });
	assert.deepEqual(
		[results["windows-draft-install"], results["publish-release"]],
		["skipped", "skipped"],
	);
});

test("mirror-notes waits on mirror, so a failed mirror leaves the notes on their GitHub links", () => {
	const results = simulate({ event: "push", ends: { mirror: "failure" } });
	assert.equal(results["mirror-notes"], "skipped");
	assert.deepEqual(workflow("release.yml").jobs["mirror-notes"].needs, [
		"draft",
		"publish-release",
		"mirror",
	]);
});

test("the Windows gate is a bounded windows-latest job after sums whose steps cannot be skipped or forgiven", () => {
	const { jobs } = workflow("release.yml");
	const gate = jobs["windows-draft-install"];
	assert.equal(gate["runs-on"], "windows-latest");
	assert.equal(gate["timeout-minutes"], 20);
	assert.deepEqual(gate.needs, ["draft", "sums"]);
	assert.deepEqual(jobs["publish-release"].needs, [
		"draft",
		"sums",
		"inventory",
		"upgrade-chain",
		"release-side-checks",
		"windows-draft-install",
		"candidate-admission",
	]);
	assert.deepEqual(
		[gate, ...gate.steps].filter((s) => "continue-on-error" in s),
		[],
	);
	assert.deepEqual(
		gate.steps
			.filter((s) => "if" in s)
			.map((s) => [s.uses.split("@")[0], s.if]),
		[["actions/upload-artifact", "always()"]],
	);
});

test("the Windows gate checks out the dispatching commit on a dry run and the release tag otherwise", () => {
	const gate = workflow("release.yml").jobs["windows-draft-install"];
	assert.equal(
		gate.steps[0].with.ref,
		"${{ github.event_name == 'workflow_dispatch' && inputs.dry-run && github.sha || needs.draft.outputs.tag }}",
	);
});

test("the workflow publisher allow-list matches, and the Windows gate is not a publishing job", () => {
	const dir = fileURLToPath(new URL("../.github/workflows", import.meta.url));
	assert.deepEqual(unexpectedPublishers(dir), []);
	assert.deepEqual(
		publishingJobs(dir).filter((j) => j.job === "windows-draft-install"),
		[],
	);
});

function spawnPowerShell(exe, args, env = {}) {
	const cache = mkdtempSync(join(tmpdir(), "pl-pwsh-cache-"));
	try {
		// Concurrent pwsh starts can corrupt a shared startup profile (PowerShell/PowerShell#26528).
		return spawnSync(exe, args, {
			encoding: "utf8",
			env: { ...process.env, ...env, XDG_CACHE_HOME: cache },
		});
	} finally {
		rmSync(cache, { recursive: true, force: true });
	}
}

const POWERSHELL = ["pwsh", "powershell"].find(
	(exe) =>
		spawnPowerShell(exe, [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"exit 0",
		]).status === 0,
);
const needsPowerShell = {
	skip: POWERSHELL ? false : "no pwsh or powershell on PATH to run the step",
};

const needsWindowsShortcut = {
	skip:
		process.platform === "win32" && POWERSHELL
			? false
			: "a .lnk shortcut needs Windows (WScript.Shell) and PowerShell",
};

const gateStep = (name) =>
	workflow("release.yml").jobs["windows-draft-install"].steps.find(
		(s) => s.name === name,
	);

/** Runs one gate step's script after `stubs`; a throw is reported as `THREW: <message>`. */
function runPwsh(step, env, stubs) {
	const dir = mkdtempSync(join(tmpdir(), "pl-pwsh-"));
	const body = join(dir, "step.ps1");
	const main = join(dir, "main.ps1");
	writeFileSync(body, `\ufeff${step.run}`);
	writeFileSync(
		main,
		`\ufeff${stubs}\ntry { . '${body}' } catch { [Console]::Out.WriteLine("THREW: $($_.Exception.Message)"); exit 1 }\nexit 0\n`,
	);
	const r = spawnPowerShell(
		POWERSHELL,
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			main,
		],
		env,
	);
	return {
		status: r.status,
		lines: r.stdout.split(/\r?\n/).filter(Boolean),
		stderr: r.stderr,
	};
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Runs the staging step with a gh that copies `files` into the download directory. */
function stageDraft({ files = {}, sumsSha256 = "", ghExit = "0" } = {}) {
	const temp = mkdtempSync(join(tmpdir(), "pl-stage-"));
	const fixture = join(temp, "fixture");
	mkdirSync(fixture);
	for (const [name, data] of Object.entries(files))
		writeFileSync(join(fixture, name), data);
	const envFile = join(temp, "env");
	const r = runPwsh(
		gateStep("Stage the draft release's exact assets"),
		{
			RUNNER_TEMP: temp,
			GITHUB_ENV: envFile,
			GITHUB_REPOSITORY: "prismalens/prismalens",
			TAG: "v0.5.7",
			VERSION: "0.5.7",
			SUMS_SHA256: sumsSha256,
			FIXTURE: fixture,
			GH_EXIT: ghExit,
		},
		'function gh { [Console]::Out.WriteLine("GH " + ($args -join " ")); Copy-Item -Path (Join-Path $env:FIXTURE "*") -Destination $args[4]; $global:LASTEXITCODE = [int]$env:GH_EXIT }',
	);
	const root = join(temp, "draft-stage");
	return {
		...r,
		root,
		stageDir: existsSync(envFile)
			? readFileSync(envFile, "utf8").replace(/^﻿/, "").trim()
			: null,
	};
}

const STAGED = {
	"install.ps1": "installer",
	"prismalens-0.5.7-win32-x64.zip": "archive",
};
// One text-mode line, and one binary-mode line with an upper-case digest.
const STAGED_SUMS = `${sha256("installer")}  install.ps1\n${sha256("archive").toUpperCase()} *prismalens-0.5.7-win32-x64.zip\n`;
const withSums = (files) => ({ ...files, SHA256SUMS: STAGED_SUMS });

test(
	"the gate stages every asset of the tagged release under v<version> and fails when the download does",
	needsPowerShell,
	() => {
		const files = {
			"install.ps1": "installer",
			"prismalens-0.5.7-win32-x64.zip": "archive",
		};
		const ok = stageDraft({ files });
		assert.equal(ok.status, 0, ok.stderr);
		assert.equal(
			ok.lines[0],
			`GH release download v0.5.7 -D ${join(ok.root, "v0.5.7")} --repo prismalens/prismalens`,
		);
		assert.equal(ok.stageDir, `STAGE_DIR=${ok.root}`);
		const stageDir = ok.stageDir.slice("STAGE_DIR=".length);
		assert.deepEqual(
			Object.keys(files).map((name) =>
				readFileSync(join(stageDir, "v0.5.7", name), "utf8"),
			),
			Object.values(files),
		);
		const bad = stageDraft({ files, ghExit: "1" });
		assert.equal(bad.status, 1, bad.stderr);
		assert.equal(
			bad.lines.at(-1),
			"THREW: gh release download failed with exit 1",
		);
		assert.equal(bad.stageDir, null);
	},
);

test("the gate's staging step takes the expected SHA256SUMS digest from the sums job", () => {
	assert.equal(
		gateStep("Stage the draft release's exact assets").env.SUMS_SHA256,
		"${{ needs.sums.outputs.sums-sha256 }}",
	);
});

test(
	"the gate accepts staged assets that match SHA256SUMS, checked against the sums job's digest or without one",
	needsPowerShell,
	() => {
		for (const sumsSha256 of [sha256(STAGED_SUMS), ""]) {
			const r = stageDraft({ files: withSums(STAGED), sumsSha256 });
			assert.equal(r.status, 0, `${r.lines.join("\n")}\n${r.stderr}`);
			assert.equal(r.stageDir, `STAGE_DIR=${r.root}`);
		}
	},
);

test(
	"the gate fails when the staged SHA256SUMS is not the one the sums job hashed",
	needsPowerShell,
	() => {
		const expected = sha256("another SHA256SUMS");
		const r = stageDraft({ files: withSums(STAGED), sumsSha256: expected });
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.lines.at(-1),
			`THREW: staged SHA256SUMS digest ${sha256(STAGED_SUMS)} != expected ${expected}`,
		);
		assert.equal(r.stageDir, null);
	},
);

test(
	"the gate fails when the sums job published a digest and no SHA256SUMS was staged",
	needsPowerShell,
	() => {
		const r = stageDraft({ files: STAGED, sumsSha256: sha256(STAGED_SUMS) });
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.lines.at(-1),
			"THREW: missing SHA256SUMS in staged draft assets",
		);
		assert.equal(r.stageDir, null);
	},
);

test(
	"the gate fails on a staged asset whose hash differs from its SHA256SUMS line, with or without the sums digest",
	needsPowerShell,
	() => {
		const files = withSums({
			...STAGED,
			"prismalens-0.5.7-win32-x64.zip": "tampered",
		});
		for (const sumsSha256 of [sha256(STAGED_SUMS), ""]) {
			const r = stageDraft({ files, sumsSha256 });
			assert.equal(r.status, 1, r.stderr);
			assert.equal(
				r.lines.at(-1),
				`THREW: staged asset prismalens-0.5.7-win32-x64.zip hash ${sha256("tampered")} != ${sha256("archive").toUpperCase()}`,
			);
			assert.equal(r.stageDir, null);
		}
	},
);

test(
	"the gate fails when an asset listed in SHA256SUMS was not staged, with or without the sums digest",
	needsPowerShell,
	() => {
		const files = withSums({ "install.ps1": "installer" });
		for (const sumsSha256 of [sha256(STAGED_SUMS), ""]) {
			const r = stageDraft({ files, sumsSha256 });
			assert.equal(r.status, 1, r.stderr);
			assert.equal(
				r.lines.at(-1),
				"THREW: missing staged asset listed in SHA256SUMS: prismalens-0.5.7-win32-x64.zip",
			);
			assert.equal(r.stageDir, null);
		}
	},
);

test(
	"the gate fails when no install.ps1 was staged under v<version>, with the sums digest or on a dry run without one",
	needsPowerShell,
	() => {
		const archive = { "prismalens-0.5.7-win32-x64.zip": "archive" };
		for (const [files, sumsSha256] of [
			[{ ...archive }, ""],
			[withSums(archive), ""],
			[withSums(archive), sha256(STAGED_SUMS)],
		]) {
			const r = stageDraft({ files, sumsSha256 });
			assert.equal(r.status, 1, r.stderr);
			assert.equal(
				r.lines.at(-1),
				"THREW: missing staged install.ps1 in v0.5.7",
			);
			assert.equal(r.stageDir, null);
		}
	},
);

const RUN_INSTALL = "Run install.ps1 against the staged draft assets";

/** An install.ps1 that says which copy ran and with what, then exits `exit` when it is not 0. */
const fakeInstaller = (copy, exit = 0) =>
	`param([string]$Version, [switch]$NoModifyPath)\n[Console]::Out.WriteLine("INSTALL ${copy} version=$Version nomodify=$NoModifyPath base=$env:PRISMALENS_RELEASE_BASE_URL pinned=$env:PRISMALENS_VERSION desktop=$env:PRISMALENS_DESKTOP")\n${exit ? `exit ${exit}\n` : ""}`;

/** Runs the install step with a staged and a checked-out install.ps1; a `null` one is absent. */
function runInstall({
	dryRun,
	staged = fakeInstaller("staged"),
	checkout = fakeInstaller("checkout"),
}) {
	const temp = mkdtempSync(join(tmpdir(), "pl-install-"));
	const stage = join(temp, "draft-stage");
	const stagedPath = join(stage, "v0.5.7", "install.ps1");
	for (const [path, script] of [
		[stagedPath, staged],
		[join(temp, "scripts", "install", "install.ps1"), checkout],
	]) {
		mkdirSync(dirname(path), { recursive: true });
		if (script !== null) writeFileSync(path, script);
	}
	const localAppData = join(temp, "local");
	const r = runPwsh(
		gateStep(RUN_INSTALL),
		{
			DRY_RUN: dryRun,
			GITHUB_WORKSPACE: temp,
			GITHUB_ENV: join(temp, "env"),
			LOCALAPPDATA: localAppData,
			STAGE_DIR: stage,
			VERSION: "0.5.7",
		},
		"",
	);
	return {
		...r,
		stagedPath,
		ranLine: (copy) =>
			`INSTALL ${copy} version=0.5.7 nomodify=True base=file:///${stage.replaceAll("\\", "/")} pinned=0.5.7 desktop=1`,
		noWrapper: `THREW: missing installed CLI wrapper at ${join(localAppData, "prismalens", "bin", "pl.cmd")}`,
	};
}

test("the gate's install step is told whether the run is a dry run", () => {
	assert.equal(
		gateStep(RUN_INSTALL).env.DRY_RUN,
		"${{ github.event_name == 'workflow_dispatch' && inputs.dry-run }}",
	);
});

test(
	"a real release runs the staged install.ps1 on the staged assets at the pinned version and fails when no CLI was installed",
	needsPowerShell,
	() => {
		for (const dryRun of ["false", ""]) {
			const r = runInstall({ dryRun });
			assert.equal(r.status, 1, r.stderr);
			assert.deepEqual(r.lines, [r.ranLine("staged"), r.noWrapper]);
		}
	},
);

test(
	"a real release fails when the staged install.ps1 exits non-zero, though the checkout's would succeed",
	needsPowerShell,
	() => {
		const r = runInstall({
			dryRun: "false",
			staged: fakeInstaller("staged", 4),
		});
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			r.ranLine("staged"),
			"THREW: install.ps1 exited with 4",
		]);
	},
);

test(
	"a dry run runs the checkout's install.ps1 and not the staged one",
	needsPowerShell,
	() => {
		const r = runInstall({
			dryRun: "true",
			staged: fakeInstaller("staged", 4),
		});
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [r.ranLine("checkout"), r.noWrapper]);
	},
);

test(
	"the install step fails without a staged install.ps1, on a real release and on a dry run, and runs no installer",
	needsPowerShell,
	() => {
		for (const dryRun of ["false", "true"]) {
			const r = runInstall({ dryRun, staged: null });
			assert.equal(r.status, 1, r.stderr);
			assert.deepEqual(r.lines, [
				`THREW: missing staged install.ps1 at ${r.stagedPath}`,
			]);
		}
	},
);

// An install.ps1 that installs a pl.cmd printing $PL_PRINTS, the desktop exe, and a Start menu
// shortcut to it ("exe"), to another file ("other") or none ("none").
const SHORTCUT_INSTALLER = [
	"param([string]$Version, [switch]$NoModifyPath)",
	'$bin = Join-Path $env:LOCALAPPDATA "prismalens\\bin"',
	'$desktop = Join-Path $env:LOCALAPPDATA "prismalens\\desktop\\$Version"',
	"New-Item -ItemType Directory -Force -Path $bin, $desktop, $env:PROGRAMS_DIR | Out-Null",
	'Set-Content -LiteralPath (Join-Path $bin "pl.cmd") -Value "@echo $env:PL_PRINTS" -Encoding ascii',
	'Set-Content -LiteralPath (Join-Path $desktop "PrismaLens.exe") -Value "app"',
	'Set-Content -LiteralPath $env:OTHER_EXE -Value "other"',
	'if ($env:LNK_KIND -ne "none") {',
	"  $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:PROGRAMS_DIR 'PrismaLens.lnk'))",
	'  $s.TargetPath = if ($env:LNK_KIND -eq "exe") { Join-Path $desktop "PrismaLens.exe" } else { $env:OTHER_EXE }',
	"  $s.Save()",
	"}",
	"",
].join("\n");

/** Runs the install step with SHORTCUT_INSTALLER, its Start menu redirected to a scratch folder. */
function installWithShortcut({ prints = "0.5.7", lnk = "exe" } = {}) {
	// The long path, as the shortcut reports its target.
	const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-lnk-")));
	const stage = join(temp, "draft-stage");
	mkdirSync(join(stage, "v0.5.7"), { recursive: true });
	writeFileSync(join(stage, "v0.5.7", "install.ps1"), SHORTCUT_INSTALLER);
	const localAppData = join(temp, "local");
	const programs = join(temp, "programs");
	const githubEnv = join(temp, "env");
	const r = runPwsh(
		gateStep(RUN_INSTALL),
		{
			DRY_RUN: "false",
			GITHUB_WORKSPACE: temp,
			GITHUB_ENV: githubEnv,
			LOCALAPPDATA: localAppData,
			STAGE_DIR: stage,
			VERSION: "0.5.7",
			PL_PRINTS: prints,
			LNK_KIND: lnk,
			PROGRAMS_DIR: programs,
			OTHER_EXE: join(temp, "Other.exe"),
		},
		[
			"function Join-Path { param($Path, $ChildPath)",
			'  if ($Path -eq [Environment]::GetFolderPath("Programs")) { $Path = $env:PROGRAMS_DIR }',
			"  Microsoft.PowerShell.Management\\Join-Path -Path $Path -ChildPath $ChildPath",
			"}",
		].join("\n"),
	);
	return {
		...r,
		lnk: join(programs, "PrismaLens.lnk"),
		exe: join(localAppData, "prismalens", "desktop", "0.5.7", "PrismaLens.exe"),
		other: join(temp, "Other.exe"),
		githubEnv: existsSync(githubEnv)
			? readFileSync(githubEnv, "utf8").replace(/^﻿/, "").trim()
			: null,
	};
}

test(
	"the gate's install step passes on the pinned version and a Start menu shortcut to the installed exe, and exports SHORTCUT",
	needsWindowsShortcut,
	() => {
		const r = installWithShortcut();
		assert.equal(r.status, 0, `${r.lines.join("\n")}\n${r.stderr}`);
		assert.deepEqual(r.lines, []);
		assert.equal(r.githubEnv, `SHORTCUT=${r.lnk}`);
	},
);

test(
	"the gate's install step throws on a wrong version, a missing shortcut and a shortcut to another executable",
	needsWindowsShortcut,
	() => {
		const wrongVersion = installWithShortcut({ prints: "0.5.6" });
		const noShortcut = installWithShortcut({ lnk: "none" });
		const otherTarget = installWithShortcut({ lnk: "other" });
		assert.deepEqual(
			[wrongVersion, noShortcut, otherTarget].map((r) => [
				r.status,
				r.lines,
				r.githubEnv,
			]),
			[
				[1, ["THREW: pl --version printed '0.5.6', expected '0.5.7'"], null],
				[
					1,
					[
						`THREW: missing Start menu shortcut at ${noShortcut.lnk} (desktop app was not installed)`,
					],
					null,
				],
				[
					1,
					[
						`THREW: shortcut target '${otherTarget.other}' does not point to '${otherTarget.exe}'`,
					],
					null,
				],
			],
		);
	},
);

// A batch file stands in for the app: it records how it was started, takes the workspace lock as
// the app does, then writes, lingers and exits as told, releasing the lock unless KEEP_LOCK.
const FAKE_APP = [
	"@echo off",
	'>"%APP_LOG%" echo smoke=%PRISMALENS_DESKTOP_SMOKE% launcher=%PRISMALENS_DESKTOP_SMOKE_LAUNCHER% telemetry=%PRISMALENS_TELEMETRY% workspace=%PRISMALENS_HOME% cwd=%CD%',
	'mkdir "%PRISMALENS_HOME%" 2>nul',
	'>"%PRISMALENS_HOME%\\prismalens.lock" echo held',
	'if exist "%PRISMALENS_HOME%\\prismalens.lock" >>"%APP_LOG%" echo lock taken',
	'if defined PNG_SOURCE copy /y "%PNG_SOURCE%" "%PRISMALENS_DESKTOP_SMOKE%" >nul',
	'>"%APP_READY%" echo ready',
	'for /l %%i in (1,1,%LINGER%) do if not exist "%APP_STOP%" ping -n 2 127.0.0.1 >nul',
	'if not defined KEEP_LOCK del "%PRISMALENS_HOME%\\prismalens.lock"',
	"exit %APP_EXIT%",
	"",
].join("\r\n");

// Holds Start-Process until the app has done its writes, so a no-op Start-Sleep cannot outrun it.
const WAIT_FOR_APP = [
	"function Start-Sleep { }",
	"function Start-Process {",
	"  param($FilePath, $WorkingDirectory, [switch]$PassThru)",
	"  $p = Microsoft.PowerShell.Management\\Start-Process @PSBoundParameters",
	"  while (-not (Test-Path $env:APP_READY) -and -not $p.HasExited) { Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds 50 }",
	'  if ($env:HANG) { [Console]::Out.WriteLine("PID $($p.Id)"); $p | Add-Member -Force -MemberType ScriptMethod -Name WaitForExit -Value { param($ms) [Console]::Out.WriteLine("WAIT $ms"); $false } }',
	"  $p",
	"}",
].join("\n");

/**
 * Runs the desktop step against a real shortcut to the fake app. `png` is the screenshot's
 * size (-1: none); `shortcut` is "app", "dangling" (target absent) or "absent" (no .lnk).
 */
function openApp({
	png = 10001,
	exit = 0,
	keepsLock = false,
	linger = false,
	hang = false,
	leftover,
	shortcut = "app",
	stubs = "",
} = {}) {
	// The long path, as the shortcut and `%CD%` report it.
	const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-smoke-")));
	const appDir = join(temp, "app");
	mkdirSync(appDir);
	const app = join(temp, "PrismaLens.cmd");
	if (shortcut === "app") writeFileSync(app, FAKE_APP);
	const source = join(temp, "source.png");
	if (png >= 0) writeFileSync(source, Buffer.alloc(png));
	const localAppData = join(temp, "local");
	const log = join(temp, "app.log");
	const stop = join(temp, "stop");
	const r = runPwsh(
		gateStep("Open the installed desktop app and assert its window comes up"),
		{
			GITHUB_WORKSPACE: temp,
			RUNNER_TEMP: temp,
			LOCALAPPDATA: localAppData,
			SHORTCUT: join(temp, "PrismaLens.lnk"),
			SHORTCUT_KIND: shortcut,
			APP: app,
			APP_DIR: appDir,
			APP_LOG: log,
			APP_READY: join(temp, "ready"),
			APP_STOP: stop,
			APP_EXIT: String(exit),
			PNG_SOURCE: png >= 0 ? source : "",
			KEEP_LOCK: keepsLock ? "1" : "",
			LINGER: linger ? "60" : "0",
			HANG: hang ? "1" : "",
			LEFTOVER: leftover ? leftover(localAppData) : "",
		},
		[
			'if ($env:SHORTCUT_KIND -ne "absent") {',
			"  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SHORTCUT)",
			"  $s.TargetPath = $env:APP; $s.WorkingDirectory = $env:APP_DIR; $s.Save()",
			"}",
			"function Get-Process { param($Name) if ($Name -eq 'PrismaLens' -and $env:LEFTOVER) { [pscustomobject]@{ Path = $env:LEFTOVER } } }",
			stubs,
		].join("\n"),
	);
	writeFileSync(stop, "");
	return {
		...r,
		app,
		appDir,
		png: join(temp, "draft-desktop-smoke.png"),
		workspace: join(temp, "draft-desktop-ws"),
		started: existsSync(log) ? readFileSync(log, "utf8").trim() : null,
	};
}

const passLine = (r) =>
	`ok: desktop app rendered ${r.png} (10001 bytes), exited 0, and released ${join(r.workspace, "prismalens.lock")}`;

test(
	"the gate launches the shortcut's target in its working directory in smoke mode and passes on a screenshot over 10000 bytes, exit 0 and a released lock",
	needsWindowsShortcut,
	() => {
		const r = openApp();
		assert.equal(r.status, 0, `${r.lines.join("\n")}\n${r.stderr}`);
		assert.equal(
			r.started,
			`smoke=${r.png} launcher=1 telemetry=off workspace=${r.workspace} cwd=${r.appDir}\r\nlock taken`,
		);
		assert.deepEqual(r.lines, [passLine(r)]);
		assert.equal(existsSync(join(r.workspace, "prismalens.lock")), false);
	},
);

test(
	"the gate fails when the shortcut's target does not exist",
	needsWindowsShortcut,
	() => {
		const r = openApp({ shortcut: "dangling" });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [`THREW: shortcut target missing: ${r.app}`]);
	},
);

test(
	"the gate fails when the shortcut has no target",
	needsWindowsShortcut,
	() => {
		const r = openApp({ shortcut: "absent" });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, ["THREW: shortcut target missing: "]);
	},
);

test(
	"the gate fails when the app exits before writing a screenshot",
	needsWindowsShortcut,
	() => {
		const r = openApp({ png: -1, exit: 3 });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			"THREW: desktop app exited prematurely (code 3) before rendering screenshot",
		]);
	},
);

test(
	"the gate fails when a running app writes no screenshot",
	needsWindowsShortcut,
	() => {
		const r = openApp({ png: -1, linger: true, stubs: WAIT_FOR_APP });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			"THREW: desktop app did not render a smoke screenshot within 180s",
		]);
	},
);

test(
	"the gate fails on a screenshot of 10000 bytes",
	needsWindowsShortcut,
	() => {
		const r = openApp({ png: 10000, linger: true, stubs: WAIT_FOR_APP });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			"THREW: desktop screenshot is too small (10000 bytes); window may be blank",
		]);
	},
);

test(
	"the gate fails when the app has not exited 30s after its screenshot",
	needsWindowsShortcut,
	() => {
		const r = openApp({ linger: true, hang: true, stubs: WAIT_FOR_APP });
		assert.equal(r.status, 1, r.stderr);
		const pid = /^PID (\d+)$/.exec(r.lines[0])?.[1];
		assert.deepEqual(r.lines, [
			`PID ${pid}`,
			"WAIT 30000",
			`THREW: desktop app process (pid ${pid}) did not exit within 30s`,
		]);
	},
);

test(
	"the gate fails on a non-zero exit even with a screenshot over 10000 bytes and the lock released",
	needsWindowsShortcut,
	() => {
		const r = openApp({ exit: 7 });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			"THREW: desktop app exited with non-zero code 7",
		]);
	},
);

test(
	"the gate fails when the app keeps prismalens.lock after exiting 0",
	needsWindowsShortcut,
	() => {
		const r = openApp({ keepsLock: true, stubs: WAIT_FOR_APP });
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			`THREW: desktop app did not exit cleanly; ${join(r.workspace, "prismalens.lock")} still exists`,
		]);
	},
);

test(
	"the gate fails when a PrismaLens process from the desktop install is still running, and ignores one from elsewhere",
	needsWindowsShortcut,
	() => {
		const installed = openApp({
			leftover: (local) =>
				join(local, "prismalens", "desktop", "0.5.7", "PrismaLens.exe"),
			stubs: WAIT_FOR_APP,
		});
		assert.equal(installed.status, 1, installed.stderr);
		assert.deepEqual(installed.lines, [
			"THREW: desktop app process is still running after 30s",
		]);
		const other = openApp({
			leftover: (local) => join(local, "elsewhere", "PrismaLens.exe"),
			stubs: WAIT_FOR_APP,
		});
		assert.equal(other.status, 0, other.stderr);
		assert.deepEqual(other.lines, [passLine(other)]);
	},
);

/** Runs the draft step with a gh that answers `isDraft` for the release and no current latest. */
function resolveDraft(dryRun, isDraft) {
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
			DRY_RUN: dryRun,
			GH_TOKEN: "x",
			GITHUB_OUTPUT: output,
			GITHUB_REPOSITORY: "prismalens/prismalens",
			PATH: `${dir}${delimiter}${process.env.PATH}`,
		},
	});
	return [r.status, readFileSync(output, "utf8"), r.stdout.split("\n")[0]];
}

test("draft refuses a published release unless dry-run is true, and resolves it on a dry run", () => {
	const step = workflow("release.yml").jobs.draft.steps.find(
		(s) => s.id === "r",
	);
	assert.equal(
		step.env.DRY_RUN,
		"${{ github.event_name == 'workflow_dispatch' && inputs.dry-run }}",
	);
	const refused = [1, "", "::error::v0.5.6 is not a draft release"];
	const resolved = [
		0,
		"tag=v0.5.6\nversion=0.5.6\nlatest=true\n",
		"v0.5.6: version 0.5.6, current latest none, becomes latest: true",
	];
	assert.deepEqual(
		[
			resolveDraft("false", "false"),
			resolveDraft("", "false"),
			resolveDraft("true", "false"),
			resolveDraft("false", "true"),
		],
		[refused, refused, resolved, resolved],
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
		"install.sh": "installer",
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

/**
 * Runs the mirror-notes step for v0.5.7 over `releases`, with a gh that stores edited notes
 * verbatim and a mirror that holds the `mirrored` versions. `fail` names, space-separated, the gh
 * reads that print their answer and exit 7: "list", "assets" or "body" for every release, or
 * "assets:<tag>" or "body:<tag>" for one; `status` is the step's expected exit status.
 */
function mirrorNotes(releases, mirrored, fail = "", status = fail ? 7 : 0) {
	const box = ghSandbox(`${GH_JQ}
fails() { for f in $FAIL; do [ "$f" != "$1" ] || return 0; done; return 1; }
echo "$verb $tag" >> calls
case "$verb" in
list) echo "$all" > list-args; jq -r "$q" list.json | tr -d '\\r'; ! fails list || exit 7 ;;
view) jq -r "$q" "$tag.json" | tr -d '\\r'
  case "$all" in *"--json assets"*) kind=assets ;; *) kind=body ;; esac
  ! fails "$kind" && ! fails "$kind:$tag" || exit 7 ;;
edit) echo "$tag" >> edits; jq --rawfile b "$file" '.body = $b' "$tag.json" > next.json && mv next.json "$tag.json" ;;
*) exit 1 ;;
esac`);
	mkdirSync(join(box.dir, "scripts"));
	for (const file of ["release-notes.mjs", "release-artifacts.mjs"])
		copyFileSync(
			new URL(`./${file}`, import.meta.url),
			join(box.dir, "scripts", file),
		);
	const save = (name, value) =>
		writeFileSync(join(box.dir, name), JSON.stringify(value));
	save(
		"list.json",
		releases.map((release) => ({
			tagName: release.tag,
			isDraft: Boolean(release.draft),
			isPrerelease: Boolean(release.prerelease),
		})),
	);
	for (const { tag, body } of releases)
		save(`${tag}.json`, {
			body,
			assets: attached(tag.slice(1)).map((name) => ({ name })),
		});
	const up = mirrored.map(
		(v) => `https://downloads.prismalens.io/v${v}/SHA256SUMS`,
	);
	writeFileSync(
		join(box.dir, "fetch.mjs"),
		`globalThis.fetch = async (url) => ({ ok: ${JSON.stringify(up)}.includes(String(url)) });\n`,
	);
	const r = box.run(
		stepNamed("mirror-notes", "Update release notes to use mirrored URLs"),
		{
			TAG: "v0.5.7",
			VERSION: "0.5.7",
			FAIL: fail,
			NODE_OPTIONS: `--import=${pathToFileURL(join(box.dir, "fetch.mjs")).href}`,
		},
	);
	assert.equal(r.status, status, r.stderr);
	const bodyOf = (tag) =>
		JSON.parse(readFileSync(join(box.dir, `${tag}.json`), "utf8")).body;
	return {
		bodies: Object.fromEntries(releases.map((x) => [x.tag, bodyOf(x.tag)])),
		edits: box.log("edits"),
		calls: box.log("calls"),
		listArgs: box.log("list-args"),
		errors: `${r.stdout}${r.stderr}`
			.split("\n")
			.filter((line) => line.startsWith("::error::")),
	};
}

test("mirror-notes moves the formatted notes to downloads.prismalens.io once the mirror answers", () => {
	const r = mirrorNotes([{ tag: "v0.5.7", body: notes(false) }], ["0.5.7"]);
	assert.deepEqual(r.bodies, { "v0.5.7": notes(true) });
	assert.deepEqual(r.edits, ["v0.5.7"]);
});

test("mirror-notes does not edit a release whose saved notes already match, with GitHub links or mirrored ones", () => {
	const outcome = (mirrored) => {
		const r = mirrorNotes(
			[{ tag: "v0.5.7", body: notes(mirrored) }],
			mirrored ? ["0.5.7"] : [],
		);
		return { bodies: r.bodies, edits: r.edits };
	};
	assert.deepEqual(
		[outcome(false), outcome(true)],
		[
			{ bodies: { "v0.5.7": notes(false) }, edits: [] },
			{ bodies: { "v0.5.7": notes(true) }, edits: [] },
		],
	);
});

test("mirror-notes does not edit a release whose matching notes were saved without a final newline", () => {
	const body = notes(false).replace(/\n$/, "");
	const r = mirrorNotes([{ tag: "v0.5.7", body }], []);
	assert.deepEqual(r.bodies, { "v0.5.7": body });
	assert.deepEqual(r.edits, []);
});

test("mirror-notes restores GitHub links on a published release the mirror pruned, keeps a mirrored one's notes, and skips drafts, prereleases and notes without mirror links", () => {
	const others = [
		{ tag: "v0.5.4", body: rawNotes("0.5.4") },
		{ tag: "v0.5.3", body: notes(true, "0.5.3"), draft: true },
		{ tag: "v0.5.2", body: notes(true, "0.5.2"), prerelease: true },
	];
	const r = mirrorNotes(
		[
			{ tag: "v0.5.7", body: notes(false) },
			{ tag: "v0.5.6", body: notes(true, "0.5.6") },
			{ tag: "v0.5.5", body: notes(true, "0.5.5") },
			...others,
		],
		["0.5.7", "0.5.5"],
	);
	assert.deepEqual(r.bodies, {
		"v0.5.7": notes(true),
		"v0.5.6": notes(false, "0.5.6"),
		"v0.5.5": notes(true, "0.5.5"),
		...Object.fromEntries(others.map((x) => [x.tag, x.body])),
	});
	assert.deepEqual(r.listArgs, [
		"release list --limit 20 --json tagName,isDraft,isPrerelease --repo prismalens/prismalens --jq .[] | select((.isDraft | not) and (.isPrerelease | not)) | .tagName",
	]);
	// An unchanged v0.5.5 being edited again is the no-op tests' subject.
	assert.deepEqual(
		r.edits.filter((tag) => tag !== "v0.5.5"),
		["v0.5.7", "v0.5.6"],
	);
	assert.deepEqual(
		r.calls.filter((call) => /v0\.5\.[23]$/.test(call)),
		[],
	);
});

test("mirror-notes exits with gh's status and edits no notes when reading a release's assets fails", () => {
	const body = notes(false);
	const r = mirrorNotes([{ tag: "v0.5.7", body }], ["0.5.7"], "assets");
	assert.deepEqual(r.bodies, { "v0.5.7": body });
	assert.deepEqual(r.edits, []);
	assert.deepEqual(r.calls, ["view v0.5.7", "view v0.5.7"]);
});

test("mirror-notes exits with gh's status and edits no older release when listing releases fails", () => {
	// The tagged release is already current; v0.5.6 would be edited if the listing were trusted.
	const r = mirrorNotes(
		[
			{ tag: "v0.5.7", body: notes(false) },
			{ tag: "v0.5.6", body: notes(true, "0.5.6") },
		],
		[],
		"list",
	);
	assert.deepEqual(r.bodies, {
		"v0.5.7": notes(false),
		"v0.5.6": notes(true, "0.5.6"),
	});
	assert.deepEqual(r.edits, []);
	assert.deepEqual(r.calls, ["view v0.5.7", "view v0.5.7", "list --limit"]);
});

test("mirror-notes refreshes every later older release when reading one's notes fails, then exits 1 naming it", () => {
	const r = mirrorNotes(
		[
			{ tag: "v0.5.7", body: notes(false) },
			{ tag: "v0.5.6", body: notes(true, "0.5.6") },
			{ tag: "v0.5.5", body: notes(true, "0.5.5") },
		],
		["0.5.7"],
		"body:v0.5.6",
		1,
	);
	assert.deepEqual(r.bodies, {
		"v0.5.7": notes(true),
		"v0.5.6": notes(true, "0.5.6"),
		"v0.5.5": notes(false, "0.5.5"),
	});
	assert.deepEqual(r.edits, ["v0.5.7", "v0.5.5"]);
	assert.deepEqual(r.errors, [
		"::error::could not refresh release notes links for: v0.5.6",
	]);
});

test("mirror-notes refreshes every later older release when one's assets read and another's notes read fail, edits neither, then exits 1 naming both", () => {
	const r = mirrorNotes(
		[
			{ tag: "v0.5.7", body: notes(false) },
			{ tag: "v0.5.6", body: notes(true, "0.5.6") },
			{ tag: "v0.5.5", body: notes(true, "0.5.5") },
			{ tag: "v0.5.4", body: notes(true, "0.5.4") },
		],
		["0.5.7"],
		"assets:v0.5.6 body:v0.5.5",
		1,
	);
	assert.deepEqual(r.bodies, {
		"v0.5.7": notes(true),
		"v0.5.6": notes(true, "0.5.6"),
		"v0.5.5": notes(true, "0.5.5"),
		"v0.5.4": notes(false, "0.5.4"),
	});
	assert.deepEqual(r.edits, ["v0.5.7", "v0.5.4"]);
	assert.deepEqual(r.errors, [
		"::error::could not refresh release notes links for: v0.5.6 v0.5.5",
	]);
});

test("mirror-notes checks out the dispatching commit's .nvmrc, release-notes.mjs and the release-artifacts.mjs it imports only", () => {
	assert.deepEqual(workflow("release.yml").jobs["mirror-notes"].steps[0].with, {
		ref: "${{ github.sha }}",
		"persist-credentials": false,
		"sparse-checkout":
			".nvmrc\nscripts/release-notes.mjs\nscripts/release-artifacts.mjs\n",
		"sparse-checkout-cone-mode": false,
	});
});

// A non-cone sparse checkout holds only the listed paths.
test("mirror-notes' sparse checkout holds every file its steps read", () => {
	const { steps } = workflow("release.yml").jobs["mirror-notes"];
	const checkedOut = String(steps[0].with["sparse-checkout"])
		.trim()
		.split("\n");
	const direct = steps.flatMap((s) => [
		...(s.with?.["node-version-file"] ? [s.with["node-version-file"]] : []),
		...[...String(s.run ?? "").matchAll(/\bnode (scripts\/\S+)/g)].map(
			(m) => m[1],
		),
	]);
	// A script's own relative imports are read too.
	const imported = direct
		.filter((file) => file.endsWith(".mjs"))
		.flatMap((file) =>
			[
				...readFileSync(
					new URL(`../${file}`, import.meta.url),
					"utf8",
				).matchAll(/from "\.\/([^"]+\.mjs)"/g),
			].map((m) => `scripts/${m[1]}`),
		);
	const read = [...direct, ...imported];
	assert.deepEqual(read, [
		".nvmrc",
		"scripts/release-notes.mjs",
		"scripts/release-artifacts.mjs",
	]);
	assert.deepEqual(
		read.filter((file) => !checkedOut.includes(file)),
		[],
	);
});

const DRAFT_ASSETS = {
	"install.sh": "installer",
	"prismalens-0.5.7-win32-x64.zip": "archive",
};
const DRAFT_SUMS = `${sha256("installer")}  install.sh\n${sha256("archive")} *prismalens-0.5.7-win32-x64.zip\n`;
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
	const intact = liveAssets({ "install.sh": "installer" });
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

test("the inventory job runs after draft and sums on a real release only, reads the tagged revision's tools, and changes nothing on the release", () => {
	const { inventory } = workflow("release.yml").jobs;
	assert.deepEqual(
		[
			inventory.needs,
			inventory.if,
			inventory.permissions,
			inventory.steps[0].with,
			runs(inventory).filter((r) =>
				/gh release (create|edit|upload|delete)|git push/.test(r),
			),
		],
		[
			["draft", "sums"],
			"github.event_name != 'workflow_dispatch' || !inputs.dry-run",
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

test("a failed inventory leaves publish-release and everything after it skipped, while a dry run does not run it", () => {
	const failed = simulate({ event: "push", ends: { inventory: "failure" } });
	assert.deepEqual(
		[
			failed.inventory,
			failed["publish-release"],
			failed.mirror,
			failed.npm,
			failed["verify-install"],
		],
		["failure", "skipped", "skipped", "skipped", "skipped"],
	);
	const dry = simulate({
		event: "workflow_dispatch",
		inputs: { "dry-run": true },
	});
	assert.equal(dry.inventory, "skipped");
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
			writeFileSync(join(draft, "install.sh"), "install.sh, rebuilt");
			// The retry hashed the file as it was before it was rebuilt.
			writeFileSync(join(draft, "SHA256SUMS"), stale);
		});
		assert.equal(r.status, 1);
		assert.equal(
			r.out.includes(
				"::error::install-sh: install.sh does not match SHA256SUMS",
			),
			true,
			r.out,
		);
	});

	test(`${label} fails on an asset replaced together with a matching new SHA256SUMS, as the attested digest no longer matches`, () => {
		const r = inventory(step(), version, channel, ({ draft, names, sums }) => {
			writeFileSync(join(draft, "install.sh"), "replaced");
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

test("nightly-sums downloads each nightly payload name by name, including the zips, and never the manifest", () => {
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
	assert.deepEqual(
		calls.filter((c) => c.includes("unsigned.zip")).map((c) => c.split(" ")[4]),
		[
			"PrismaLens-Windows-X64-unsigned.zip",
			"PrismaLens-macOS-ARM64-unsigned.zip",
			"PrismaLens-Linux-X64-unsigned.zip",
		],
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
			["nightly-draft", "nightly-sums", "candidate-admission"],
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

test("build-desktop-app takes a channel defaulting to release and a version defaulting to none, and a change to the matrix rebuilds it on a PR and on main", () => {
	const wf = workflow("build-desktop-app.yml");
	const call = wf.on.workflow_call.inputs;
	assert.deepEqual(
		[
			call.channel.default,
			call.version.default,
			call["release-tag"].required,
			wf.on.pull_request.paths.includes("scripts/release-artifacts.mjs"),
			wf.on.push.paths.includes("scripts/release-artifacts.mjs"),
		],
		["release", "", true, true, true],
	);
});

/** Runs the attach step over an `apps` folder of `files`, with a gh that logs what it uploads. */
function attach(files, env, legacy = false) {
	const step = stepOf(
		"build-desktop-app.yml",
		"attach",
		"Upload the unsigned apps and installers",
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
		(name) => !/\.(?:AppImage|yml)$/.test(name),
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
	const current = `${legacy}\nPrismaLens-Linux-x64.AppImage\nlatest-linux.yml`;
	assert.deepEqual(run(legacy, ""), [0, ["native"]]);
	assert.deepEqual(run(current, ""), [1, []]);
	assert.deepEqual(run(current, "test-key"), [0, ["native", "appimage"]]);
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
	assert.equal(names.length, 10);
});

test("the attach step uploads a nightly's installers and portable zips under the nightly's tag", () => {
	const v = "0.5.8-nightly.20261202";
	const names = desktopOf(v, "nightly");
	const r = attach(names, {
		TAG: `v${v}`,
		CHANNEL: "nightly",
		VERSION: v,
	});
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.calls, [uploadOf(`v${v}`, names)]);
	assert.equal(names.length, 10);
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

test("the inventory requires all 20 release assets by name, including SHA256SUMS", () => {
	assert.deepEqual(attachedNames("0.5.8", "release"), [
		"prismalens-0.5.8-darwin-arm64.tar.gz",
		"prismalens-0.5.8-darwin-x64.tar.gz",
		"prismalens-0.5.8-linux-arm64.tar.gz",
		"prismalens-0.5.8-linux-x64.tar.gz",
		"prismalens-0.5.8-win32-x64.zip",
		"PrismaLens-Windows-X64-unsigned.zip",
		"PrismaLens-macOS-ARM64-unsigned.zip",
		"PrismaLens-Linux-X64-unsigned.zip",
		"PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
		"PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
		"prismalens-app_0.5.8_amd64-unsigned.deb",
		"PrismaLens-Linux-x64.AppImage",
		"latest.yml",
		"latest-linux.yml",
		"latest-mac.yml",
		"install.sh",
		"install.ps1",
		"prismalens-0.5.8.cdx.json",
		"release-artifacts.json",
		"SHA256SUMS",
	]);
	const r = inventory(
		stepOf("release.yml", "inventory", INVENTORY),
		"0.5.8",
		"release",
		({ draft }) =>
			renameSync(join(draft, "install.ps1"), join(draft, "stray.bin")),
	);
	assert.equal(r.status, 1, r.out);
	assert.deepEqual(
		[
			r.out.includes(
				"::error::the draft's assets are not exactly the release set (< expected, > attached)",
			),
			r.out.includes("< install.ps1"),
			r.out.includes("> stray.bin"),
		],
		[true, true, true],
		r.out,
	);
});

/** A revision's scripts folder whose artifact list lacks the AppImage and the release update metadata. */
function olderToolsDir() {
	const here = fileURLToPath(new URL(".", import.meta.url));
	const dir = mkdtempSync(join(tmpdir(), "pl-older-tools-"));
	let list = readFileSync(join(here, "release-artifacts.mjs"), "utf8");
	for (const cut of [
		/\n\t\{\n\t\tid: "appimage-linux-x64",[\s\S]*?\n\t\},/,
		/\n\tupdateMetadata\("win32", "release", \(\) => "latest\.yml"\),/,
		/\n\tupdateMetadata\("linux", "release", \(\) => "latest-linux\.yml"\),/,
		/\n\tupdateMetadata\("darwin", "release", \(\) => "latest-mac\.yml"\),/,
	]) {
		assert.match(list, cut, `release-artifacts.mjs no longer has ${cut}`);
		list = list.replace(cut, "");
	}
	writeFileSync(join(dir, "release-artifacts.mjs"), list);
	copyFileSync(
		join(here, "release-complete.mjs"),
		join(dir, "release-complete.mjs"),
	);
	return dir;
}

test("release.yml's inventory passes on a draft holding exactly the tagged revision's older release set, as its tools come from the tag", () => {
	const older = olderToolsDir();
	const revisions = {
		"${{ needs.draft.outputs.tag }}": older,
		"${{ github.sha }}": fileURLToPath(new URL(".", import.meta.url)),
	};
	const { ref } = workflow("release.yml").jobs.inventory.steps[0].with;
	assert.ok(revisions[ref], `inventory checks out an unmodelled ref ${ref}`);
	const names = [
		"prismalens-0.5.11-darwin-arm64.tar.gz",
		"prismalens-0.5.11-darwin-x64.tar.gz",
		"prismalens-0.5.11-linux-arm64.tar.gz",
		"prismalens-0.5.11-linux-x64.tar.gz",
		"prismalens-0.5.11-win32-x64.zip",
		"PrismaLens-Windows-X64-unsigned.zip",
		"PrismaLens-macOS-ARM64-unsigned.zip",
		"PrismaLens-Linux-X64-unsigned.zip",
		"PrismaLens-Setup-0.5.11-win-x64-unsigned.exe",
		"PrismaLens-0.5.11-mac-arm64-unsigned.dmg",
		"prismalens-app_0.5.11_amd64-unsigned.deb",
		"install.sh",
		"install.ps1",
		"prismalens-0.5.11.cdx.json",
		"release-artifacts.json",
	];
	try {
		const r = inventory(
			stepOf("release.yml", "inventory", INVENTORY),
			"0.5.11",
			"release",
			() => {},
			{ tools: revisions[ref], names },
		);
		assert.deepEqual(
			[r.status, r.out.includes("::error::")],
			[0, false],
			r.out,
		);
	} finally {
		rmSync(older, { recursive: true, force: true });
	}
});

// A tag's budgets can't be changed after it is cut, so a build from one is judged by the
// dispatching commit's (run 47560230288, v0.5.10).
const TOOLS_BUDGETS = ".release-tools/scripts/artifact-budgets.json";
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
			"sparse-checkout": ["scripts/artifact-budgets.json"],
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

test("the standalone build runs each installer smoke once, as a fresh install of this build, with no older release", () => {
	const steps = workflow("build-standalone-cli.yml").jobs.build.steps;
	assert.deepEqual(
		steps.filter((s) => /dist[/\\]old|previous-releases/.test(s.run ?? "")),
		[],
	);
	const unix = steps.find(
		(s) => s.name === "Installer end to end, fresh install (Unix)",
	);
	const { stdout } = runStep(
		unix,
		{ GITHUB_WORKSPACE: "/ws", RUNTIME_DIR: "apps/runtime" },
		{ uname: "echo Darwin", node: "echo 0.6.0", sh: "printf '%s\\n' \"$@\"" },
	);
	assert.deepEqual(stdout.trim().split("\n"), [
		"scripts/install/smoke-installer.sh",
		"/ws/dist/standalone",
		"0.6.0",
	]);
	const windows = steps.find(
		(s) => s.name === "Installer end to end, fresh install (Windows)",
	);
	assert.equal(
		windows.if,
		"runner.os == 'Windows' && !contains(inputs.version, '-')",
	);
	assert.match(
		windows.run,
		/& pwsh -NoProfile -File scripts\/install\/smoke-installer\.ps1 -NewDir "\$env:GITHUB_WORKSPACE\\dist\\standalone" -NewVersion \$version\n/,
	);
	assert.doesNotMatch(windows.run, /-OldDir|-OldVersion/);
});

// An existing draft's tag holds no stock-Linux wrapper, so that comes from the dispatching commit too.
test("the desktop build checks out the dispatching commit's budgets and stock-Linux smoke wrapper under .release-tools, unconditionally, after the tag and before the gate, then the pinned alpha client under .alpha only after the gate on an untagged, non-signing-verification run", () => {
	const [tag, tools] = TAG_THEN_TOOLS_CHECKOUT;
	assert.deepEqual(budgetCheckouts("build-desktop-app.yml"), [
		tag,
		{
			...tools,
			with: {
				...tools.with,
				"sparse-checkout": [
					"scripts/artifact-budgets.json",
					"apps/desktop/scripts/smoke-stock-linux.sh",
				],
			},
		},
		{
			beforeGate: false,
			if: "inputs.release-tag == '' && !inputs.verify-release-signing",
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
		"--budgets",
		TOOLS_BUDGETS,
	]);
});

test("the desktop gate takes its four numbers from the .release-tools budgets, not the tag's", () => {
	const box = mkdtempSync(join(tmpdir(), "pl-budgets-"));
	const budgets = (path, mb, files, baseMb, baseFiles) => {
		mkdirSync(dirname(join(box, path)), { recursive: true });
		writeFileSync(
			join(box, path),
			JSON.stringify({
				"desktop-Linux": {
					mb,
					files,
					baseline: { mb: baseMb, files: baseFiles },
				},
			}),
		);
	};
	budgets("scripts/artifact-budgets.json", 1, 2, 3, 4);
	budgets(TOOLS_BUDGETS, 11, 22, 33, 44);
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
	assert.deepEqual(JSON.parse(out), [
		"--max-mb",
		"11",
		"--max-files",
		"22",
		"--base-mb",
		"33",
		"--base-files",
		"44",
	]);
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

test("the AppArmor job runs its smoke from whichever folder the tag keeps the desktop app in", () => {
	const step = stepOf(
		"build-desktop-app.yml",
		"apparmor",
		"Install, load the printed profile, reinstall and open the app from its menu entry (xvfb)",
	);
	const script = (dirs) =>
		runStep(
			step,
			{ GITHUB_WORKSPACE: "/work" },
			{ "xvfb-run": 'echo "$3"' },
			checkedOut("build-desktop-app.yml", dirs).tree,
		).stdout.trim();
	assert.deepEqual(
		[script(BEFORE_MOVE), script(AFTER_MOVE)],
		[
			"packages/desktop/scripts/smoke-apparmor.sh",
			"apps/desktop/scripts/smoke-apparmor.sh",
		],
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

test("a PR builds the desktop app when any workspace's dependencies change", () => {
	const manifests = [
		"apps/runtime/package.json",
		"apps/web/package.json",
		"packages/wire/package.json",
	];
	assert.deepEqual(
		manifests.filter((p) => startsOn("build-desktop-app.yml", p)),
		manifests,
	);
});

test("no step in either build workflow reads the tag checkout's artifact-budgets.json, by path or by check-artifact.mjs's default", () => {
	const readers = Object.keys(BUDGET_GATES).flatMap((file) =>
		Object.entries(workflow(file).jobs).flatMap(([job, { steps = [] }]) =>
			steps
				.filter(({ run = "" }) => {
					const byPath =
						/(?<!\.release-tools\/)scripts\/artifact-budgets\.json/.test(run);
					const byDefault =
						run.includes("check-artifact.mjs") &&
						!run.includes(`--budgets ${TOOLS_BUDGETS}`);
					return byPath || byDefault;
				})
				.map((s) => `${file} ${job}: ${s.name}`),
		),
	);
	assert.deepEqual(readers, []);
});

/** Runs the zip-stamp step on a zip holding `entries`, on a runner whose image has no `unzip`. */
function zipStamp(entries) {
	const dir = mkdtempSync(join(tmpdir(), "pl-zipstamp-"));
	const zip = join(dir, "app.zip");
	const made = spawnSync(
		"python",
		[
			"-c",
			"import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n,b in json.loads(sys.argv[2]).items(): z.writestr(n,b)\nz.close()",
			zip,
			JSON.stringify(entries),
		],
		{ encoding: "utf8" },
	);
	assert.equal(made.status, 0, made.stderr);
	const bin = join(dir, "bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "unzip"),
		'#!/usr/bin/env bash\necho "unzip: command not found" >&2\nexit 127\n',
	);
	chmodSync(join(bin, "unzip"), 0o755);
	const step = stepOf(
		"build-desktop-app.yml",
		"build",
		"The zip's app is stamped zip",
	);
	const r = spawnSync(
		"bash",
		["-e", "-c", `PATH="$(cd "$STEP_STUBS" && pwd):$PATH"\n${step.run}`],
		{
			cwd: dir,
			encoding: "utf8",
			env: { ...process.env, ZIP: "app.zip", STEP_STUBS: bin },
		},
	);
	return { status: r.status, stdout: r.stdout.trim() };
}

test("the zip-stamp step reads resources/app-owner.json with no unzip on the runner: ok for zip, an error for another stamp or none", () => {
	const top = "PrismaLens-win32-x64/resources";
	assert.deepEqual(
		[
			zipStamp({ [`${top}/app-owner.json`]: '{"kind":"zip"}' }),
			zipStamp({ [`${top}/app-owner.json`]: '{"kind":"nsis"}' }),
			zipStamp({ [`${top}/app.asar`]: "x" }),
		],
		[
			{ status: 0, stdout: 'ok: {"kind":"zip"}' },
			{ status: 1, stdout: `::error::the zip's stamp is '{"kind":"nsis"}'` },
			{ status: 1, stdout: "::error::no resources/app-owner.json in app.zip" },
		],
	);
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
	const step = stepOf("ci.yml", "test-later", "Install libfaketime");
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

const WRITE_JOBS = {
	"nightly.yml": ["publish", "nightly-package-managers"],
	"release.yml": [
		"publish-release",
		"npm",
		"package-managers",
		"mirror",
		"mirror-rehearsal",
	],
};

test("rehearsal recorders have complementary real steps and artifact uploads, and mirror jobs have complementary conditions", () => {
	const cases = [
		["nightly.yml", "publish", "promote", "Publish the prerelease"],
		[
			"nightly.yml",
			"publish",
			"public-check",
			"The published prerelease is complete to a stranger",
		],
		[
			"nightly.yml",
			"publish",
			"prune",
			"Keep the newest 10 nightly prereleases",
		],
		[
			"nightly.yml",
			"nightly-package-managers",
			"managers-push",
			"Publish nightly manifests from the verified release checksums",
		],
		["release.yml", "publish-release", "promote", null],
		["release.yml", "npm", "npm-publish", null],
		[
			"release.yml",
			"package-managers",
			"managers-push",
			"Write and push the formula and manifest",
		],
	];
	const pairs = cases.map(([file, job, id, name]) => {
		const steps = workflow(file).jobs[job].steps;
		const record = steps.findIndex((s) => s.name === `Rehearsal: record ${id}`);
		const real = name
			? steps.find((s) => s.name === name)
			: steps.find((s) =>
					id === "promote"
						? (s.run ?? "").startsWith('gh release edit "$TAG" --draft=false')
						: (s.run ?? "").includes("pack-launcher.mjs --publish"),
				);
		return [
			file,
			job,
			id,
			steps[record]?.if ===
				`startsWith(needs.${file === "nightly.yml" ? "nightly-draft" : "draft"}.outputs.tag, 'rehearsal-')` &&
				real?.if === `!${steps[record].if}`,
			steps[record]?.run.includes("rehearsal-record.mjs record"),
			steps[record + 1]?.with?.name === `rehearsal-${id}`,
		];
	});
	assert.deepEqual(
		pairs,
		cases.map(([file, job, id]) => [file, job, id, true, true, true]),
	);
	const { mirror, "mirror-rehearsal": rehearsal } =
		workflow("release.yml").jobs;
	assert.deepEqual(mirror.needs, rehearsal.needs);
	assert.equal(
		rehearsal.if,
		"startsWith(needs.draft.outputs.tag, 'rehearsal-')",
	);
	assert.equal(mirror.if, "!startsWith(needs.draft.outputs.tag, 'rehearsal-')");
	assert.deepEqual(
		rehearsal.steps
			.filter((s) => s.name?.startsWith("Rehearsal: record "))
			.map((s) => s.name),
		["Rehearsal: record mirror", "Rehearsal: record mirror-notes"],
	);
});

test("all publication jobs require candidate admission directly or through publish-release", () => {
	const observed = Object.entries(WRITE_JOBS).flatMap(([file, ids]) => {
		const jobs = workflow(file).jobs;
		return ids.map((id) => [
			file,
			id,
			jobs[id].needs.includes("candidate-admission"),
			(jobs[id].if ?? "").includes(
				"needs.candidate-admission.outputs.reason == 'admitted'",
			) ||
				((jobs[id].needs ?? []).includes("publish-release") &&
					jobs["publish-release"].if.includes(
						"needs.candidate-admission.outputs.reason == 'admitted'",
					)),
		]);
	});
	assert.deepEqual(
		observed,
		Object.entries(WRITE_JOBS).flatMap(([file, ids]) =>
			ids.map((id) => [file, id, true, true]),
		),
	);
});

test("publication write steps are guarded for real tags or explicitly listed rehearsal artifacts", () => {
	const exceptions = new Set([
		"nightly.yml:publish:rehearsal-promote",
		"nightly.yml:publish:rehearsal-public-check",
		"nightly.yml:publish:rehearsal-prune",
		"nightly.yml:nightly-package-managers:rehearsal-managers-push",
		"release.yml:publish-release:rehearsal-promote",
		"release.yml:npm:rehearsal-npm-publish",
		"release.yml:package-managers:rehearsal-managers-push",
		"release.yml:mirror-rehearsal:rehearsal-mirror",
		"release.yml:mirror-rehearsal:rehearsal-mirror-notes",
	]);
	const bad = Object.entries(WRITE_JOBS).flatMap(([file, ids]) =>
		ids.flatMap((id) =>
			(workflow(file).jobs[id].steps ?? [])
				.filter(
					(s) =>
						/gh release (edit|upload)|--publish|git(?: -C [^\s]+)? push|upload-artifact|mirror-release/.test(
							`${s.run ?? ""} ${s.uses ?? ""}`,
						) &&
						!s.name?.startsWith("Rehearsal: record ") &&
						!(s.if ?? "").includes("!startsWith(") &&
						!exceptions.has(`${file}:${id}:${s.with?.name}`),
				)
				.map((s) => `${file}:${id}:${s.name ?? s.uses ?? s.run}`),
		),
	);
	assert.deepEqual(bad, []);
});

test("admission verdict does not reference needs.plan", () => {
	const verdict = workflow("candidate-admission.yml").jobs.verdict;
	assert.doesNotMatch(JSON.stringify(verdict), /needs\.plan/);
	const changed = structuredClone(verdict);
	changed.env.PLAN = "${{ needs.plan.outputs.matrix }}";
	assert.throws(
		() => assert.doesNotMatch(JSON.stringify(changed), /needs\.plan/),
		{ code: "ERR_ASSERTION" },
	);
});

test("nightly and release call candidate admission with the same keys", () => {
	const keys = (file) =>
		Object.keys(workflow(file).jobs["candidate-admission"].with).sort();
	assert.deepEqual(keys("nightly.yml"), keys("release.yml"));
});

test("nightly admission and package managers use the same package manager variable", () => {
	const jobs = workflow("nightly.yml").jobs;
	assert.equal(
		jobs["candidate-admission"].with.enabled,
		"${{ vars.NIGHTLY_PACKAGE_MANAGERS == 'true' && 'nightly-package-managers' || '' }}",
	);
	assert.match(
		jobs["nightly-package-managers"].if,
		/vars\.NIGHTLY_PACKAGE_MANAGERS == 'true'/,
	);
});

test("rehearsal dispatches on any ref run admission and scheduled nights pass no rehearsal fault", () => {
	const results = simulate({
		file: "nightly.yml",
		event: "workflow_dispatch",
		ref: "refs/heads/feature",
		inputs: { rehearsal: true },
		vars: {},
	});
	assert.deepEqual(
		[results["nightly-draft"], results["candidate-admission"]],
		["success", "success"],
	);
	const fault = workflow("nightly.yml").jobs["candidate-admission"].with.fault;
	assert.equal(
		fault,
		"${{ inputs.rehearsal && inputs.rehearsal-fault || 'none' }}",
	);
	assert.equal((false && "digest-mismatch") || "none", "none");
});

test("a non-admitted candidate skips all public release and nightly jobs", () => {
	const release = simulate({ event: "push", reason: "missing-row" });
	const night = simulate({
		file: "nightly.yml",
		event: "schedule",
		reason: "digest-mismatch",
		vars: {
			NIGHTLY_ENABLED: "true",
			NIGHTLY_PUBLISH: "true",
			NIGHTLY_PACKAGE_MANAGERS: "true",
		},
	});
	assert.deepEqual(
		[
			release["publish-release"],
			release.npm,
			release["package-managers"],
			release.mirror,
			release["mirror-rehearsal"],
			release["mirror-notes"],
			night.publish,
			night["nightly-package-managers"],
		],
		Array(8).fill("skipped"),
	);
});

test("candidate admission calls carry the channel, draft tag, checksums and rehearsal fault", () => {
	const nightly = workflow("nightly.yml").jobs;
	const release = workflow("release.yml").jobs;
	assert.deepEqual(
		[
			nightly["candidate-admission"].needs,
			release["candidate-admission"].needs,
		],
		[
			["nightly-draft", "nightly-sums"],
			["draft", "sums", "launcher"],
		],
	);
	assert.deepEqual(
		[nightly["candidate-admission"].uses, release["candidate-admission"].uses],
		[
			"./.github/workflows/candidate-admission.yml",
			"./.github/workflows/candidate-admission.yml",
		],
	);
	assert.deepEqual(
		[
			nightly["candidate-admission"].with.channel,
			nightly["candidate-admission"].with.tag,
			release["candidate-admission"].with.channel,
			release["candidate-admission"].with.enabled,
			release["candidate-admission"].with["launcher-artifact"],
			release["candidate-admission"].if,
		],
		[
			"nightly",
			"${{ needs.nightly-draft.outputs.tag }}",
			"release",
			"npm package-managers",
			"release-launcher",
			"github.event_name != 'workflow_dispatch' || !inputs.dry-run",
		],
	);
	assert.deepEqual(
		[
			nightly.report.needs.includes("candidate-admission"),
			nightly.report.steps
				.find((s) => s.id === "publication")
				.env.STAGES.includes("needs.candidate-admission.result"),
		],
		[true, true],
	);
});

test("both dispatches expose rehearsal inputs and validate them before drafting", () => {
	const night = workflow("nightly.yml");
	const release = workflow("release.yml");
	const shape = (inputs) => [
		inputs.rehearsal.type,
		inputs.rehearsal.default,
		inputs.version.type,
		inputs["rehearsal-fault"].type,
		inputs["rehearsal-fault"].default,
		inputs["rehearsal-fault"].options,
	];
	assert.deepEqual(
		[
			shape(night.on.workflow_dispatch.inputs),
			shape(release.on.workflow_dispatch.inputs),
		],
		Array(2).fill([
			"boolean",
			false,
			"string",
			"choice",
			"none",
			["none", "missing-row", "digest-mismatch"],
		]),
	);
	assert.equal(night.on.workflow_dispatch.inputs.tag.type, "string");
	assert.match(
		night.jobs["nightly-draft"].steps.find(
			(s) => s.name === "Check the rehearsal inputs",
		).run,
		/rehearsal-record\.mjs check/,
	);
	assert.match(
		release.jobs.draft.steps.find(
			(s) => s.name === "Check the rehearsal inputs",
		).run,
		/rehearsal-record\.mjs check/,
	);
	assert.equal(
		release.jobs.draft.steps.find(
			(s) => s.name === "Draft the rehearsal release",
		).if,
		"inputs.rehearsal",
	);
});

function rehearsalWriteOrder(steps) {
	const check = steps.findIndex((s) =>
		(s.run ?? "").includes("rehearsal-record.mjs check"),
	);
	const write = steps.findIndex((s) =>
		/gh release (create|edit|upload)|git (?:[^\n]* )?(?:push|tag)|gh api [^\n]*git\/refs[^\n]*-f ref=/.test(
			s.run ?? "",
		),
	);
	return [check >= 0, write >= 0, check < write];
}
test("rehearsal validation precedes the first tag or release write in both draft jobs", () => {
	const observed = [
		["nightly.yml", "nightly-draft"],
		["release.yml", "draft"],
	].map(([file, job]) => rehearsalWriteOrder(workflow(file).jobs[job].steps));
	assert.deepEqual(observed, [
		[true, true, true],
		[true, true, true],
	]);
});
test("rehearsal write ordering detects an API tag created before validation", () => {
	const steps = [...workflow("nightly.yml").jobs["nightly-draft"].steps];
	const tagIndex = steps.findIndex((s) => (s.run ?? "").includes("/git/refs"));
	assert.notEqual(tagIndex, -1);
	const [tagStep] = steps.splice(tagIndex, 1);
	const checkIndex = steps.findIndex((s) =>
		(s.run ?? "").includes("rehearsal-record.mjs check"),
	);
	assert.notEqual(checkIndex, -1);
	steps.splice(checkIndex, 0, tagStep);
	assert.deepEqual(rehearsalWriteOrder(steps), [true, true, false]);
	assert.throws(
		() => assert.deepEqual(rehearsalWriteOrder(steps), [true, true, true]),
		{ code: "ERR_ASSERTION" },
	);
});
test("mirror recorder uploads use the exact files written by their recorders", () => {
	const steps = workflow("release.yml").jobs["mirror-rehearsal"].steps;
	assert.deepEqual(
		["mirror", "mirror-notes"].map((id) => {
			const index = steps.findIndex(
				(s) => s.name === `Rehearsal: record ${id}`,
			);
			return [
				(steps[index]?.run ?? "").includes(
					`--out "$RUNNER_TEMP/rehearsal/${id}.json"`,
				),
				steps[index + 1]?.with?.path,
			];
		}),
		[
			[true, "${{ runner.temp }}/rehearsal/mirror.json"],
			[true, "${{ runner.temp }}/rehearsal/mirror-notes.json"],
		],
	);
});
test("both admission callers pass their exact sums and fault expressions", () => {
	assert.deepEqual(
		["nightly.yml", "release.yml"].map((file) => {
			const args = workflow(file).jobs["candidate-admission"].with;
			return [args["sums-sha256"], args.fault];
		}),
		[
			[
				"${{ needs.nightly-sums.outputs.sums-sha256 }}",
				"${{ inputs.rehearsal && inputs.rehearsal-fault || 'none' }}",
			],
			[
				"${{ needs.sums.outputs.sums-sha256 }}",
				"${{ inputs.rehearsal && inputs.rehearsal-fault || 'none' }}",
			],
		],
	);
});
test("candidate admission stages shared inputs once and rows use read-only staged artifacts", () => {
	const jobs = workflow("candidate-admission.yml").jobs;
	const stage = jobs.stage ?? {};
	const row = jobs.row;
	const stageText = JSON.stringify(stage);
	const rowText = JSON.stringify(row);
	assert.deepEqual(
		[stage.needs, stage.permissions, row.needs, row.permissions],
		["plan", { contents: "write" }, ["plan", "stage"], { contents: "read" }],
	);
	assert.match(stageText, /gh release download/);
	assert.match(stageText, /SHA256SUMS/);
	assert.match(stageText, /artifacts/);
	assert.match(stageText, /gh api/);
	assert.equal(
		stage.steps.some(
			(s) =>
				s.uses?.startsWith("actions/upload-artifact@") &&
				s.with?.name === "admission-stage",
		),
		true,
	);
	assert.equal(
		row.steps.some(
			(s) =>
				s.uses?.startsWith("actions/download-artifact@") &&
				s.with?.name === "admission-stage",
		),
		true,
	);
	assert.doesNotMatch(rowText, /gh release download|gh api/);
	assert.equal(
		row.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"))?.with
			?.overwrite,
		true,
	);
});
function admissionNotes(notes, viewStatus = 0) {
	const box = ghSandbox(`
printf '<%s>' "$@" >> "$CALLS"
printf '\\n' >> "$CALLS"
case "$1 $2" in
  'release view') printf '%s' "$NOTES"; exit "$VIEW_STATUS" ;;
  'release edit') cat "$5" > "$EDITED" ;;
esac
`);
	const bin = join(box.dir, "bin");
	writeFileSync(
		join(bin, "node"),
		'#!/usr/bin/env bash\nprintf "{}\\n" > admission.json\nprintf "%s\\n" "$REASON"\n',
	);
	writeFileSync(join(bin, "jq"), "#!/usr/bin/env bash\nexit 0\n");
	chmodSync(join(bin, "node"), 0o755);
	chmodSync(join(bin, "jq"), 0o755);
	const env = {
		TAG: "v1.2.3",
		CHANNEL: "release",
		VERSION: "1.2.3",
		ENABLED: "",
		SUMS_SHA256: "sums",
		RUN_URL: "https://example.test/actions/runs/42",
		REASON: "admitted",
		NOTES: notes,
		VIEW_STATUS: String(viewStatus),
		CALLS: join(box.dir, "calls"),
		EDITED: join(box.dir, "edited"),
		GITHUB_OUTPUT: join(box.dir, "output"),
		GITHUB_STEP_SUMMARY: join(box.dir, "summary"),
		STEP_STUBS: bin,
	};
	const step = workflow("candidate-admission.yml").jobs.verdict.steps.find(
		(s) => s.id === "verdict",
	);
	const result = box.run(
		{ run: `PATH="$(cd "$STEP_STUBS" && pwd):$PATH"\n${step.run}` },
		env,
	);
	const edited = existsSync(env.EDITED)
		? readFileSync(env.EDITED, "utf8")
		: null;
	const expected = `Admission: ${env.REASON}, sha256:${createHash("sha256").update("{}\n").digest("hex")}, ${env.RUN_URL}`;
	return {
		result,
		calls: box.log("calls"),
		edited,
		expected,
		sums: `${box.dir.replaceAll("\\", "/")}/runner/sums`,
	};
}

test("a failed release notes read exits nonzero without editing the release", () => {
	const { result, calls, sums } = admissionNotes("partial notes", 1);
	assert.equal(result.status, 1);
	assert.deepEqual(calls, [
		`<release><download><v1.2.3><-p><SHA256SUMS><-D><${sums}><--clobber><--repo><prismalens/prismalens>`,
		"<api><--paginate><repos/prismalens/prismalens/releases?per_page=100><--jq><.[] | {tag: .tag_name, isPrerelease: .prerelease, isDraft: .draft, assets: [.assets[].name]}>",
		"<release><view><v1.2.3><--json><body><--jq><.body><--repo><prismalens/prismalens>",
	]);
});

test("an admission-only note is replaced with the new admission line", () => {
	const { result, edited, expected } = admissionNotes("Admission: old");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(edited, `${expected}\n`);
});

test("an admission line between notes is replaced after the remaining notes", () => {
	const { result, edited, expected } = admissionNotes(
		"line one\nAdmission: old\nline two",
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(edited, `line one\nline two\n${expected}\n`);
});

test("release-list API calls paginate and verdict reads notes successfully before editing", () => {
	const jobs = workflow("candidate-admission.yml").jobs;
	const runs = Object.values(jobs).flatMap((job) =>
		(job.steps ?? []).map((step) => step.run ?? ""),
	);
	const calls = runs.flatMap((run) =>
		run
			.split(/\n/)
			.filter((line) => /gh api .*\/releases/.test(line))
			.map(
				(line) =>
					line + run.slice(run.indexOf(line) + line.length).split("\n")[1],
			),
	);
	assert.equal(calls.length > 0, true);
	assert.deepEqual(
		calls.map((call) => call.includes("--paginate")),
		calls.map(() => true),
	);
	const run =
		jobs.verdict.steps
			.map((s) => s.run ?? "")
			.find((s) => s.includes("gh release view")) ?? "";
	assert.match(run, /set -[a-z]*e/);
	assert.equal(
		run.indexOf("gh release view") < run.indexOf("gh release edit"),
		true,
	);
	assert.doesNotMatch(
		run.split("\n").find((line) => line.includes("gh release view")) ?? "",
		/\|\| true/,
	);
	assert.doesNotMatch(
		run.split("\n").find((line) => line.includes("gh release view")) ?? "",
		/\|\s*grep/,
	);
});

test("launcher packs rehearsal drafts only in the rehearsal tag arm", () => {
	const step = stepOf(
		"release.yml",
		"launcher",
		"Pack the launcher pinned to those digests",
	);
	assert.deepEqual(
		[step.env.TAG, step.env.VERSION, step.run.trim()],
		[
			"${{ needs.draft.outputs.tag }}",
			"${{ needs.draft.outputs.version }}",
			'case "$TAG" in\nrehearsal-*) node scripts/pack-launcher.mjs --assets assets --out launcher --version "$VERSION" --rehearsal ;;\n*) node scripts/pack-launcher.mjs --assets assets --out launcher ;;\nesac',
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

test("stock Ubuntu requires an AppImage only when the tagged desktop contract lists one", () => {
	const source = readFileSync(
		new URL("../apps/desktop/scripts/smoke-stock-linux.sh", import.meta.url),
		"utf8",
	);
	// Exercise the launch logic without changing the host's AppArmor settings.
	const launch = source.slice(source.indexOf("unset APPIMAGE_EXTRACT_AND_RUN"));
	const smoke = (contract) =>
		runStep(
			{
				run: `export RUNNER_TEMP="$(dirname "$GITHUB_OUTPUT")" GITHUB_STEP_SUMMARY="$GITHUB_OUTPUT"
export TMPDIR="$RUNNER_TEMP"
printf '%s\\n' "$CONTRACT" > "$RUNNER_TEMP/desktop-linux.txt"
installer="$RUNNER_TEMP/app.deb"
capture="$RUNNER_TEMP/capture.png"
set -u
(
${launch}
)`,
			},
			{ CONTRACT: contract, DESKTOP_DIR: "packages/desktop" },
			{
				node: '[ "$1" = packages/desktop/scripts/smoke-native.mjs ] || exit 1',
			},
		).out;
	const deb =
		"Ubuntu restricted user namespaces — DEB: PASS (installed, rendered, quit and uninstalled)\n";
	assert.equal(smoke("app.deb"), deb);
	assert.throws(() => smoke("app.deb\napp.AppImage"), /expected one AppImage/);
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
	assert.match(
		launch,
		/^\s*unset(?=.*\bAPPIMAGE_EXTRACT_AND_RUN\b)(?=.*\bAPPIMAGE_EXTRACT_AND_RUN_GO\b)(?=.*\bELECTRON_DISABLE_SANDBOX\b)/m,
	);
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
