// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release and nightly workflows' decision scripts, run as bash with gh, npm and node
// stubbed: what a cancelled nightly stage reports, which release takes `latest`, and that two
// overlapping releases never hand npm's `latest` back to the older one (#717).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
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

/** Runs one step's script with `env` and stub commands; returns its GITHUB_OUTPUT and stdout. */
function runStep(step, env, stubs = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pl-step-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	for (const [name, script] of Object.entries(stubs)) {
		writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const output = join(dir, "output");
	writeFileSync(output, "");
	const r = spawnSync("bash", ["-e", "-c", step.run], {
		encoding: "utf8",
		env: {
			...process.env,
			...env,
			GITHUB_OUTPUT: output,
			GITHUB_REPOSITORY: "prismalens/prismalens",
			PATH: `${bin}${delimiter}${process.env.PATH}`,
		},
	});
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
test("the rerun workflow watches the Nightly as it watches CI, for a failed first attempt only, and rerun-mode is on (#1085)", () => {
	const { on, jobs } = workflow("ci-rerun-unstarted.yml");
	assert.deepEqual(on.workflow_run.workflows, [
		"CI",
		"Standalone CLI build",
		"Nightly",
	]);
	assert.equal(workflow("nightly.yml").name, "Nightly");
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

// A draft PR runs lint, build and the ubuntu unit tests; ci-plan.mjs `draft` switches the rest off.
test("a draft run skips the tarball, the clock-ahead tests and the proofs, and no other job", () => {
	const { jobs } = workflow("ci.yml");
	const skipped = ["pack", "test-later", "proofs"];
	for (const id of skipped)
		assert.match(jobs[id].if, /needs\.changes\.outputs\.draft != 'true'/, id);
	assert.deepEqual(jobs.pack.needs, ["build", "changes"]);
	assert.equal(jobs.build.if, "needs.changes.outputs.code == 'true'");
	assert.equal(jobs.lint.if, "needs.changes.outputs.skip != 'true'");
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
	"packed-upgrade-smoke": "skipped",
	lint: "success",
	e2e: "skipped",
	installer: "skipped",
	proofs: "skipped",
};
const DRAFT_PLAN = {
	skip: "false",
	code: "true",
	e2e: "false",
	intake: "false",
	full: "false",
	agents: "false",
	installer: "false",
	defer: "false",
	draft: "true",
	reason: "draft: the fast tier only; marking it ready runs the full plan",
};

test("CI gate accepts the draft tier's skips only when the plan says draft", () => {
	const draft = runGate(DRAFT_RESULTS, DRAFT_PLAN);
	assert.equal(draft.status, 0, draft.out);
	assert.match(draft.out, /skipped by the plan: draft: the fast tier only/);
	// The same results under a ready plan (code on, e2e off) are red, naming exactly the draft-only skips.
	for (const draftOutput of ["false", "", undefined]) {
		const ready = runGate(DRAFT_RESULTS, { ...DRAFT_PLAN, draft: draftOutput });
		assert.equal(ready.status, 1, ready.out);
		assert.match(
			ready.out,
			/did not succeed: test-later=skipped, pack=skipped, packed-smoke=skipped, proofs=skipped\n/,
		);
	}
});

test("CI gate stays red for a draft whose lint, build or unit tests did not run", () => {
	for (const job of ["lint", "build", "test"]) {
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

// The release workflow's Windows draft-install gate, dry run and release notes (#1238).

const STATUS_FUNCTION = /\b(always|success|failure|cancelled)\(\)/;

/**
 * Which release.yml jobs run, by GitHub's rules: an `if` without a status function also needs
 * every ancestor to have succeeded. A job that runs ends as `ends[job]`, else success.
 */
function simulate({ event, inputs = {}, enabled = "true", ends = {} }) {
	const { jobs } = workflow("release.yml");
	const results = {};
	const outputs = {
		"release-please": { created: event === "push" ? "true" : "", pr: "" },
		"publish-release": { latest: "true" },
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
			.replace(/inputs\.dry-run/g, 'inputs["dry-run"]')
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
			`return Boolean(${expression});`,
		)(
			needs,
			inputs,
			{ RELEASE_ENABLED: enabled },
			{ event_name: event },
			() => true,
			() => succeeded,
			() => false,
			() => !succeeded,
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
	assert.deepEqual(Object.keys(inputs), ["tag", "dry-run"]);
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
		runs(jobs[id]).filter((r) =>
			/gh release (create|edit|upload|delete)|--publish|git push/.test(r),
		),
	);
	assert.deepEqual(mutations, []);
});

test("a dry run still needs RELEASE_ENABLED and a resolved release before the gate runs", () => {
	const dry = { event: "workflow_dispatch", inputs: { "dry-run": true } };
	assert.deepEqual(ran(simulate({ ...dry, enabled: "" })), ["release-please"]);
	assert.deepEqual(ran(simulate({ ...dry, ends: { draft: "failure" } })), [
		"draft",
		"release-please",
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
			"acp-registry",
			"mirror",
			"mirror-notes",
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
		"upgrade-chain",
		"release-side-checks",
		"windows-draft-install",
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

const POWERSHELL = ["pwsh", "powershell"].find(
	(exe) =>
		spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"])
			.status === 0,
);
const needsPowerShell = {
	skip: POWERSHELL ? false : "no pwsh or powershell on PATH to run the step",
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
	const r = spawnSync(
		POWERSHELL,
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			main,
		],
		{ encoding: "utf8", env: { ...process.env, ...env } },
	);
	return {
		status: r.status,
		lines: r.stdout.split(/\r?\n/).filter(Boolean),
		stderr: r.stderr,
	};
}

test(
	"the gate stages every asset of the tagged release under v<version> and fails when the download does",
	needsPowerShell,
	() => {
		const step = gateStep("Stage the draft release's exact assets");
		const stage = (exit) => {
			const temp = mkdtempSync(join(tmpdir(), "pl-stage-"));
			const envFile = join(temp, "env");
			const r = runPwsh(
				step,
				{
					RUNNER_TEMP: temp,
					GITHUB_ENV: envFile,
					GITHUB_REPOSITORY: "prismalens/prismalens",
					TAG: "v0.5.7",
					VERSION: "0.5.7",
					GH_EXIT: exit,
				},
				'function gh { [Console]::Out.WriteLine("GH " + ($args -join " ")); $global:LASTEXITCODE = [int]$env:GH_EXIT }',
			);
			return { ...r, temp, envFile };
		};
		const ok = stage("0");
		const root = join(ok.temp, "draft-stage");
		assert.equal(ok.status, 0, ok.stderr);
		assert.equal(
			ok.lines[0],
			`GH release download v0.5.7 -D ${join(root, "v0.5.7")} --repo prismalens/prismalens`,
		);
		assert.equal(
			readFileSync(ok.envFile, "utf8")
				.replace(/^\ufeff/, "")
				.trim(),
			`STAGE_DIR=${root}`,
		);
		const bad = stage("1");
		assert.equal(bad.status, 1, bad.stderr);
		assert.equal(
			bad.lines.at(-1),
			"THREW: gh release download failed with exit 1",
		);
	},
);

test(
	"the gate runs install.ps1 on the staged assets at the pinned version and fails when no CLI was installed",
	needsPowerShell,
	() => {
		const temp = mkdtempSync(join(tmpdir(), "pl-install-"));
		const installer = join(temp, "scripts", "install");
		mkdirSync(installer, { recursive: true });
		writeFileSync(
			join(installer, "install.ps1"),
			'param([string]$Version, [switch]$NoModifyPath)\n[Console]::Out.WriteLine("INSTALL version=$Version nomodify=$NoModifyPath base=$env:PRISMALENS_RELEASE_BASE_URL pinned=$env:PRISMALENS_VERSION desktop=$env:PRISMALENS_DESKTOP")\n',
		);
		const localAppData = join(temp, "local");
		const r = runPwsh(
			gateStep("Run install.ps1 against the staged draft assets"),
			{
				GITHUB_WORKSPACE: temp,
				GITHUB_ENV: join(temp, "env"),
				LOCALAPPDATA: localAppData,
				STAGE_DIR: "C:\\temp\\draft-stage",
				VERSION: "0.5.7",
			},
			"",
		);
		assert.equal(r.status, 1, r.stderr);
		assert.deepEqual(r.lines, [
			"INSTALL version=0.5.7 nomodify=True base=file:///C:/temp/draft-stage pinned=0.5.7 desktop=1",
			`THREW: missing installed CLI wrapper at ${join(localAppData, "prismalens", "bin", "pl.cmd")}`,
		]);
	},
);

// Reading the lines only: running them needs a real install and the user's Start menu.
test("the gate's install step throws on a wrong version, a missing shortcut and a shortcut to another executable", () => {
	const { run } = gateStep("Run install.ps1 against the staged draft assets");
	const lines = run.split("\n").map((l) => l.trim());
	const required = [
		"if ($got -ne $env:VERSION) { throw \"pl --version printed '$got', expected '$env:VERSION'\" }",
		'if (-not (Test-Path $lnk)) { throw "missing Start menu shortcut at $lnk (desktop app was not installed)" }',
		'$exe = Join-Path $env:LOCALAPPDATA "prismalens\\desktop\\$env:VERSION\\PrismaLens.exe"',
		"if (-not (Test-Path $exe) -or [IO.Path]::GetFullPath($target).ToLower() -ne [IO.Path]::GetFullPath($exe).ToLower()) {",
		"throw \"shortcut target '$target' does not point to '$exe'\"",
		'"SHORTCUT=$lnk" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append',
	];
	assert.deepEqual(
		required.filter((line) => !lines.includes(line)),
		[],
	);
});

/** Runs the desktop step against an app that writes `png` bytes (-1: none) and maybe keeps its lock. */
function openApp(png, keepsLock) {
	const temp = mkdtempSync(join(tmpdir(), "pl-smoke-"));
	const r = runPwsh(
		gateStep("Open the installed desktop app and assert its window comes up"),
		{
			GITHUB_WORKSPACE: temp,
			RUNNER_TEMP: temp,
			SHORTCUT: "PrismaLens.lnk",
			PNG_BYTES: String(png),
			KEEP_LOCK: keepsLock ? "1" : "",
		},
		[
			"function Start-Sleep { }",
			"function Start-Process {",
			'  [Console]::Out.WriteLine("START $($args[0]) smoke=$env:PRISMALENS_DESKTOP_SMOKE launcher=$env:PRISMALENS_DESKTOP_SMOKE_LAUNCHER workspace=$env:PRISMALENS_WORKSPACE_DIR")',
			"  if ([int]$env:PNG_BYTES -ge 0) { [IO.File]::WriteAllBytes($env:PRISMALENS_DESKTOP_SMOKE, (New-Object byte[] ([int]$env:PNG_BYTES))) }",
			'  if ($env:KEEP_LOCK) { New-Item -ItemType Directory -Force $env:PRISMALENS_WORKSPACE_DIR | Out-Null; Set-Content (Join-Path $env:PRISMALENS_WORKSPACE_DIR "prismalens.lock") "held" }',
			"}",
		].join("\n"),
	);
	return {
		...r,
		png: join(temp, "draft-desktop-smoke.png"),
		workspace: join(temp, "draft-desktop-ws"),
	};
}

test(
	"the gate opens the installed shortcut in smoke mode and passes on a screenshot over 10000 bytes with the lock released",
	needsPowerShell,
	() => {
		const r = openApp(10001, false);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(r.lines, [
			`START PrismaLens.lnk smoke=${r.png} launcher=1 workspace=${r.workspace}`,
			`ok: desktop app rendered ${r.png} (10001 bytes) and released ${join(r.workspace, "prismalens.lock")}`,
		]);
	},
);

test(
	"the gate fails when the app writes no screenshot",
	needsPowerShell,
	() => {
		const r = openApp(-1, false);
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.lines.at(-1),
			"THREW: desktop app did not render a smoke screenshot within 180s",
		);
	},
);

test("the gate fails on a screenshot of 10000 bytes", needsPowerShell, () => {
	const r = openApp(10000, false);
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.lines.at(-1),
		"THREW: desktop screenshot is too small (10000 bytes); window may be blank",
	);
});

test(
	"the gate fails when the app keeps prismalens.lock after its screenshot",
	needsPowerShell,
	() => {
		const r = openApp(10001, true);
		assert.equal(r.status, 1, r.stderr);
		assert.equal(
			r.lines.at(-1),
			`THREW: desktop app did not exit cleanly; ${join(r.workspace, "prismalens.lock")} still exists`,
		);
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

const RAW_NOTES =
	"## [0.5.7](https://example.test/compare) (2026-12-02)\n\n### Bug Fixes\n\n* **cli:** fix a flag ([abcdef1](https://example.test/abcdef1))\n";
const ATTACHED = ["SHA256SUMS", "prismalens-0.5.7-win32-x64.zip"];

/** Runs a notes step against a release holding `body` and ATTACHED; returns the notes it saved. */
function editNotes(job, name, body, mirrorUp) {
	const step = workflow("release.yml").jobs[job].steps.find(
		(s) => s.name === name,
	);
	const dir = mkdtempSync(join(tmpdir(), "pl-notes-"));
	for (const sub of ["bin", "scripts", "assets", "runner"])
		mkdirSync(join(dir, sub));
	copyFileSync(
		new URL("./release-notes.mjs", import.meta.url),
		join(dir, "scripts", "release-notes.mjs"),
	);
	// `sums` downloads the assets in an earlier step; `mirror-notes` lists them itself.
	for (const asset of job === "sums" ? ATTACHED : [])
		writeFileSync(join(dir, "assets", asset), "");
	writeFileSync(join(dir, "body.md"), body);
	writeFileSync(
		join(dir, "fetch.mjs"),
		`globalThis.fetch = async () => ({ ok: ${mirrorUp} });\n`,
	);
	writeFileSync(
		join(dir, "bin", "gh"),
		`#!/usr/bin/env bash
case "$2 $*" in
view*"--json body"*) cat body.md ;;
view*"--json assets"*) printf '%s\\n' ${ATTACHED.join(" ")} ;;
edit*) [ "$3 $4" = "v0.5.7 --notes-file" ] && cp "$5" edited.md ;;
*) exit 1 ;;
esac
`,
	);
	chmodSync(join(dir, "bin", "gh"), 0o755);
	const r = spawnSync("bash", ["-e", "-c", step.run], {
		cwd: dir,
		encoding: "utf8",
		env: {
			...process.env,
			TAG: "v0.5.7",
			VERSION: "0.5.7",
			GH_TOKEN: "x",
			GITHUB_REPOSITORY: "prismalens/prismalens",
			RUNNER_TEMP: join(dir, "runner"),
			NODE_OPTIONS: `--import=${pathToFileURL(join(dir, "fetch.mjs")).href}`,
			PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}`,
		},
	});
	assert.equal(r.status, 0, r.stderr);
	return readFileSync(join(dir, "edited.md"), "utf8");
}

const notes = (mirrored) =>
	formatReleaseNotes({
		version: "0.5.7",
		body: RAW_NOTES,
		mirrored,
		assets: new Set(ATTACHED),
	}).markdown;

test("sums saves the draft's formatted notes with GitHub links for the assets it downloaded", () => {
	assert.equal(
		editNotes("sums", "Format the draft release notes", RAW_NOTES, true),
		notes(false),
	);
});

test("mirror-notes moves the formatted notes to downloads.prismalens.io once the mirror answers, and keeps GitHub links until then", () => {
	const update = (up) =>
		editNotes(
			"mirror-notes",
			"Update release notes to use mirrored URLs",
			notes(false),
			up,
		);
	assert.deepEqual([update(true), update(false)], [notes(true), notes(false)]);
});

// A non-cone sparse checkout holds only the listed paths.
test("mirror-notes' sparse checkout holds every file its steps read", () => {
	const { steps } = workflow("release.yml").jobs["mirror-notes"];
	const checkedOut = String(steps[0].with["sparse-checkout"])
		.trim()
		.split("\n");
	const read = steps.flatMap((s) => [
		...(s.with?.["node-version-file"] ? [s.with["node-version-file"]] : []),
		...[...String(s.run ?? "").matchAll(/\bnode (scripts\/\S+)/g)].map(
			(m) => m[1],
		),
	]);
	assert.deepEqual(read, [".nvmrc", "scripts/release-notes.mjs"]);
	assert.deepEqual(
		read.filter((file) => !checkedOut.includes(file)),
		[],
	);
});
