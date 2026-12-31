// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What `CI gate` says about a red run (#1052). */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import {
	classify,
	headline,
	INFRA_STEP,
	infraFaults,
	networkFailure,
	onlyCancelled,
	queueWaits,
	rerunnable,
	rerunToGreen,
	runnerNotAcquired,
} from "./ci-gate-report.mjs";

const job = (
	/** @type {string} */ name,
	/** @type {string | null} */ conclusion,
	/** @type {[string, string][]} */ steps = [],
) => ({
	name,
	conclusion,
	html_url: `https://example/${name}`,
	steps: steps.map(([n, c]) => ({ name: n, conclusion: c })),
});

test("every kind of red is named, a green or skipped job is not", () => {
	const reds = classify([
		job("Build", "success", [["build", "success"]]),
		job("macOS side checks", "cancelled"),
		job("E2E", "failure", [
			["checkout", "success"],
			["Run Playwright", "failure"],
		]),
		job("Windows tests", "timed_out", [["test", "cancelled"]]),
		job("Pack", "cancelled", [
			["build", "success"],
			["pack", "cancelled"],
		]),
		job("Lint", "skipped"),
	]);
	assert.deepEqual(
		reds.map((r) => [r.kind, r.name, r.step]),
		[
			["never started", "macOS side checks", "-"],
			["failed", "E2E", "Run Playwright"],
			["timed out", "Windows tests", "test"],
			["cancelled mid-run", "Pack", "pack"],
		],
	);
});

test("only cancellations call for a plain rerun; one real failure does not", () => {
	const never = classify([job("macOS", "cancelled")]);
	const mid = classify([job("Pack", "cancelled", [["pack", "cancelled"]])]);
	const failed = classify([job("E2E", "failure", [["t", "failure"]])]);
	assert.equal(onlyCancelled(never), true);
	assert.equal(onlyCancelled([...never, ...mid]), true);
	assert.equal(onlyCancelled([...never, ...failed]), false);
	assert.equal(onlyCancelled([]), false);
});

test("a long wait for a runner is reported, a short one is not", () => {
	const at = (/** @type {string} */ t) => `2026-11-05T${t}Z`;
	const waits = queueWaits([
		{
			name: "fast",
			conclusion: "success",
			created_at: at("10:00:00"),
			started_at: at("10:00:20"),
		},
		{
			name: "slow",
			conclusion: "success",
			created_at: at("10:00:00"),
			started_at: at("10:25:30"),
		},
		{
			name: "never ran",
			conclusion: "cancelled",
			created_at: at("10:00:00"),
			started_at: null,
			completed_at: at("10:22:00"),
		},
	]);
	assert.deepEqual(waits, [
		{ name: "slow", minutes: 25 },
		{ name: "never ran", minutes: 22 },
	]);
});

test("a log shows a network fault only when its last lines name one and no check failed", () => {
	const download =
		"==> Target: linux-x64\nERROR: fetch failed\n##[error]Process completed with exit code 1.";
	const reset =
		"npm error code ECONNRESET\n##[error]Process completed with exit code 1.";
	const assertion =
		"AssertionError: expected 1 to be 2\nERROR: fetch failed\n##[error]Process completed with exit code 1.";
	const smoke =
		"SMOKE FAIL: the pl up HTTP contract is broken\n##[error]Process completed with exit code 1.";
	const plain =
		"rm: cannot remove 'ws': Directory not empty\n##[error]Process completed with exit code 1.";
	assert.deepEqual(
		[download, reset, assertion, smoke, plain].map(networkFailure),
		[true, true, false, false, false],
	);
});

test("runnerNotAcquired detects hosted runner acquisition failure and ignores capacity notices or empty lists", () => {
	const failureMsg =
		"The job was not acquired by Runner of type hosted even after multiple attempts";
	const noticeMsg =
		"Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.";
	assert.equal(runnerNotAcquired([noticeMsg, failureMsg]), true);
	assert.equal(runnerNotAcquired([failureMsg]), true);
	assert.equal(runnerNotAcquired([noticeMsg]), false);
	assert.equal(runnerNotAcquired([]), false);
});

test("headline reports no-runner cancellations with gh run rerun when every non-gate red is in shortage, joining multiple names and respecting a custom gate", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const oneNever = classify([job("proofs", "cancelled"), gate]);
	assert.equal(
		headline(oneNever, "proofs=abandoned", 123456, new Set(["proofs"])),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed, and `gh run rerun 123456 --failed` is safe.",
	);

	const twoNever = classify([
		job("proofs", "cancelled"),
		job("macOS side checks", "cancelled"),
		gate,
	]);
	assert.equal(
		headline(
			twoNever,
			"proofs=abandoned, macOS side checks=abandoned",
			999,
			new Set(["proofs", "macOS side checks"]),
		),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs, macOS side checks. Nothing failed, and `gh run rerun 999 --failed` is safe.",
	);

	const customGateReds = classify([
		job("proofs", "cancelled"),
		job("Proof gate", "failure", [["Assert", "failure"]]),
	]);
	assert.equal(
		headline(
			customGateReds,
			"proofs=abandoned",
			777,
			new Set(["proofs"]),
			"Proof gate",
		),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed, and `gh run rerun 777 --failed` is safe.",
	);
});

test("headline returns the generic red headline for a never-started red not in shortage", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const unconfirmed = classify([job("proofs", "cancelled")]);
	assert.equal(
		headline(unconfirmed, "proofs=abandoned", 123456, new Set()),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned",
	);

	const unconfirmedWithGate = classify([job("proofs", "cancelled"), gate]);
	assert.equal(
		headline(unconfirmedWithGate, "proofs=abandoned", 123456, new Set()),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned",
	);
});

test("headline returns the generic red headline when only one of two never-started reds is in shortage", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const partialNoGate = classify([
		job("proofs", "cancelled"),
		job("macOS side checks", "cancelled"),
	]);
	assert.equal(
		headline(
			partialNoGate,
			"proofs=abandoned, macOS side checks=abandoned",
			999,
			new Set(["proofs"]),
		),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned, macOS side checks=abandoned",
	);

	const partialWithGate = classify([
		job("proofs", "cancelled"),
		job("macOS side checks", "cancelled"),
		gate,
	]);
	assert.equal(
		headline(
			partialWithGate,
			"proofs=abandoned, macOS side checks=abandoned",
			999,
			new Set(["proofs"]),
		),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned, macOS side checks=abandoned",
	);
});

test("headline returns the generic red headline for a gate-only red, empty reds, a failed red, a mid-run cancelled red, or mixed failures", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const gateOnly = classify([gate]);
	assert.equal(
		headline(gateOnly, "CI gate=failed", 123456, new Set()),
		"::error::CI gate is red — these jobs did not succeed: CI gate=failed",
	);
	assert.equal(
		headline(gateOnly, "CI gate=failed", 123456, new Set(["CI gate"])),
		"::error::CI gate is red — these jobs did not succeed: CI gate=failed",
	);
	assert.equal(
		headline([], "proofs=cancelled", 123456, new Set(["proofs"])),
		"::error::CI gate is red — these jobs did not succeed: proofs=cancelled",
	);

	const failedOnly = classify([
		job("E2E", "failure", [["t", "failure"]]),
		gate,
	]);
	assert.equal(
		headline(failedOnly, "E2E=failure", 123456, new Set()),
		"::error::CI gate is red — these jobs did not succeed: E2E=failure",
	);

	const mixedFailure = classify([
		job("proofs", "cancelled"),
		job("E2E", "failure", [["t", "failure"]]),
		gate,
	]);
	assert.equal(
		headline(
			mixedFailure,
			"proofs=abandoned, E2E=failure",
			123456,
			new Set(["proofs"]),
		),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned, E2E=failure",
	);

	const midCancelled = classify([
		job("Pack", "cancelled", [["p", "cancelled"]]),
		gate,
	]);
	assert.equal(
		headline(midCancelled, "Pack=cancelled", 123456, new Set()),
		"::error::CI gate is red — these jobs did not succeed: Pack=cancelled",
	);
});

test("queueWaits measures cancelled unstarted jobs to completed_at even when started_at equals created_at while other jobs still use started_at", () => {
	const unstartedWithStartedAt = {
		name: "proofs",
		conclusion: "cancelled",
		created_at: "2026-12-01T16:08:01Z",
		started_at: "2026-12-01T16:08:01Z",
		completed_at: "2026-12-01T16:23:03Z",
		steps: [],
		runner_name: "",
	};
	const cancelledMidRun = {
		name: "Pack",
		conclusion: "cancelled",
		created_at: "2026-12-01T16:00:00Z",
		started_at: "2026-12-01T16:02:00Z",
		completed_at: "2026-12-01T16:20:00Z",
		steps: [{ name: "pack", conclusion: "cancelled" }],
		runner_name: "GitHub Actions 1",
	};
	const finishedQuickStart = {
		name: "Lint",
		conclusion: "success",
		created_at: "2026-12-01T16:00:00Z",
		started_at: "2026-12-01T16:00:00Z",
		completed_at: "2026-12-01T16:20:00Z",
		steps: [{ name: "lint", conclusion: "success" }],
		runner_name: "GitHub Actions 2",
	};
	assert.deepEqual(
		queueWaits([unstartedWithStartedAt, cancelledMidRun, finishedQuickStart]),
		[{ name: "proofs", minutes: 15 }],
	);
	assert.deepEqual(queueWaits([unstartedWithStartedAt], 16), []);
});

test("rerunToGreen names each job that failed or timed out on an earlier attempt and passes now, with its failed step", () => {
	const earlier = [
		job("E2E / Playwright (shard 3/8)", "failure", [
			["Run Playwright", "failure"],
		]),
		job("Unit tests (api-1)", "timed_out", [
			["Test the api's shard", "cancelled"],
		]),
		job("Lint (Biome)", "success", [["Biome", "success"]]),
		job("CI gate", "failure", [["Assert", "failure"]]),
	];
	const now = [
		job("E2E / Playwright (shard 3/8)", "success"),
		job("Unit tests (api-1)", "success"),
		job("Lint (Biome)", "success"),
		job("CI gate", "success"),
	];
	assert.deepEqual(rerunToGreen(earlier, now), [
		"E2E / Playwright (shard 3/8) / Run Playwright",
		"Unit tests (api-1) / Test the api's shard",
	]);
});

test("rerunToGreen spares a job with infrastructure evidence or one that still fails", () => {
	const earlier = [
		{ id: 10, ...job("Pack", "cancelled") },
		{ id: 11, ...job("Install", "failure", [["pnpm install", "failure"]]) },
		job("E2E", "failure", [["Run Playwright", "failure"]]),
	];
	const now = [
		job("Pack", "success"),
		job("Install", "success"),
		job("E2E", "failure"),
	];
	assert.deepEqual(rerunToGreen(earlier, now, new Set([10, 11])), []);
});

test("rerunToGreen spares only the attempt with infrastructure evidence: an assertion failure on another attempt still counts", () => {
	const earlier = [
		{ id: 1, ...job("Unit tests", "failure", [["Test", "failure"]]) },
		{ id: 2, ...job("Unit tests", "failure", [["Install", "failure"]]) },
	];
	assert.deepEqual(
		rerunToGreen(earlier, [job("Unit tests", "success")], new Set([2])),
		["Unit tests / Test"],
	);
});

/** One red job per case, with the evidence GitHub would hand the classifier (#1372). */
const NET_503 =
	"Error: Request failed: 503 Service Unavailable\n##[error]Process completed with exit code 1.";
const SHORTAGE =
	"The job was not acquired by Runner of type hosted even after multiple attempts";
const cases = {
	product503: {
		id: 21,
		...job("Unit tests", "failure", [
			["Setup Node", "success"],
			["Test the api's shard", "failure"],
		]),
	},
	download503: {
		id: 22,
		...job("E2E 1/8", "failure", [
			["Restore the build from the build job", "failure"],
		]),
	},
	shortage: { id: 23, ...job("macOS proof", "cancelled") },
	userCancel: { id: 24, ...job("Windows proof", "cancelled") },
	noEvidence: {
		id: 25,
		...job("Pack", "failure", [
			["Run actions/download-artifact@v5", "failure"],
		]),
	},
	noAnnotations: { id: 26, ...job("Linux proof", "cancelled") },
};
const evidence = {
	readLog: (/** @type {number} */ id) => {
		if (id === 25) throw new Error("log expired");
		return NET_503;
	},
	annotations: (/** @type {number} */ id) => {
		if (id === 26) throw new Error("annotations unavailable");
		return id === 23 ? [SHORTAGE] : [];
	},
};

test("only a runner GitHub never gave or a network fault in an infra-owned step is infrastructure: a product step's 503, a user's cancellation and missing evidence are not", () => {
	/** @type {string[]} */
	const warned = [];
	const infra = infraFaults(Object.values(cases), evidence, (m) =>
		warned.push(m),
	);
	assert.deepEqual([...infra].sort(), [22, 23]);
	assert.deepEqual(warned, [
		'log of "Pack" unavailable, so it counts as a failure: Error: log expired',
		'annotations of "Linux proof" unavailable, so it counts as a failure: Error: annotations unavailable',
	]);
});

test("the automatic rerun fires for a download-step 503 or a diagnosed runner shortage, never for a product 503, a user cancellation or missing evidence", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const rerun = (/** @type {object[]} */ red) =>
		rerunnable([...red, gate], infraFaults(red, evidence));
	assert.equal(rerun([cases.download503]), true);
	assert.equal(rerun([cases.shortage]), true);
	assert.equal(rerun([cases.download503, cases.shortage]), true);
	assert.equal(rerun([cases.product503]), false);
	assert.equal(rerun([cases.userCancel]), false);
	assert.equal(rerun([cases.noEvidence]), false);
	assert.equal(rerun([cases.noAnnotations]), false);
	assert.equal(rerun([cases.shortage, cases.product503]), false);
	assert.equal(rerunnable([gate], new Set()), false);
});

test("the gate counts a product 503, a user cancellation or missing evidence that passes on a rerun as rerun-to-green, and spares a download-step 503 or a diagnosed shortage", () => {
	const earlier = Object.values(cases);
	const now = earlier.map((j) => job(j.name, "success"));
	assert.deepEqual(rerunToGreen(earlier, now, infraFaults(earlier, evidence)), [
		"Unit tests / Test the api's shard",
		"Windows proof / -",
		"Pack / Run actions/download-artifact@v5",
		"Linux proof / -",
	]);
});

test("a network fault in a custom-named cache step, such as Restore Playwright's browsers, is infrastructure", () => {
	const restore = {
		id: 31,
		...job("E2E 2/8", "failure", [
			["Restore Playwright's browsers", "failure"],
		]),
	};
	const log =
		"Error: read ECONNRESET\n##[error]Process completed with exit code 1.";
	assert.deepEqual(
		[...infraFaults([restore], { readLog: () => log, annotations: () => [] })],
		[31],
	);
});

test("the infrastructure rule names exactly the workflow steps that run a checkout, setup, cache or artifact action", () => {
	const INFRA_ACTION =
		/^(actions\/(checkout|setup-\w+|cache(\/\w+)?|download-artifact|upload-artifact)|pnpm\/action-setup)@/;
	const dir = new URL("../.github/workflows/", import.meta.url);
	/** @type {string[]} */
	const missed = [];
	for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
		const wf = parse(readFileSync(new URL(file, dir), "utf8"));
		for (const [id, j] of Object.entries(wf?.jobs ?? {}))
			for (const step of /** @type {{ uses?: string, name?: string }[]} */ (
				j.steps ?? []
			)) {
				const infra = !!step.uses && INFRA_ACTION.test(step.uses);
				const shown = step.name ?? (step.uses ? `Run ${step.uses}` : "");
				if (infra !== INFRA_STEP.test(shown))
					missed.push(
						`${file} ${id}: ${shown} (${infra ? "infra step not named" : "code step named infra"})`,
					);
			}
	}
	assert.deepEqual(missed, []);
});
