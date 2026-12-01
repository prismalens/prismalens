// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What `CI gate` says about a red run (#1052). */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	classify,
	headline,
	MAX_ATTEMPTS,
	networkFailedJobs,
	networkFailure,
	onlyCancelled,
	queueWaits,
	rerunnable,
	runnerNotAcquired,
	shouldRerun,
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

test("the automatic rerun fires only when every red job but the gate never started", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const never = job("macOS", "cancelled");
	assert.equal(rerunnable(classify([never, gate])), true);
	assert.equal(rerunnable(classify([gate])), false);
	assert.equal(
		rerunnable(
			classify([never, gate, job("E2E", "failure", [["t", "failure"]])]),
		),
		false,
	);
	assert.equal(
		rerunnable(
			classify([never, gate, job("Pack", "cancelled", [["p", "cancelled"]])]),
		),
		false,
	);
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

test("a failed job is retried only when its log ends on a network fault, not a failed check", () => {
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

	const failed = job("Build & smoke (linux-x64)", "failure", [
		["smoke", "failure"],
	]);
	const gate = job("CI gate", "failure", [["report", "failure"]]);
	const reds = classify([failed, gate]);
	assert.equal(rerunnable(reds), false);
	assert.equal(
		rerunnable(reds, "CI gate", new Set(["Build & smoke (linux-x64)"])),
		true,
	);
	assert.equal(rerunnable(reds, "CI gate", new Set(["Some other job"])), false);
});

test("a failed job whose log cannot be read is unknown, never a network fault, and is not rerun", () => {
	const netLog = [
		"line",
		"Error: fetch failed",
		"##[error]Process completed with exit code 1.",
	].join("\n");
	/** @type {number[]} */
	const read = [];
	/** @type {string[]} */
	const warned = [];
	const jobs = [
		{ id: 1, ...job("Pack", "failure") },
		{ id: 2, ...job("Smoke", "failure") },
		{ id: 3, ...job("Build", "success") },
		job("No id", "failure"),
	];
	const names = networkFailedJobs(
		jobs,
		(id) => {
			read.push(id);
			if (id === 1) throw new Error("Not Found");
			return netLog;
		},
		(message) => warned.push(message),
	);
	assert.deepEqual([...names], ["Smoke"]);
	assert.deepEqual(read, [1, 2]);
	assert.equal(warned.length, 1);
	assert.match(
		warned[0],
		/"Pack" unavailable, so not rerunning it: Error: Not Found/,
	);
	const reds = classify(jobs);
	assert.equal(rerunnable(reds, "CI gate", names), false);
	assert.equal(
		rerunnable(
			classify([jobs[1]]),
			"CI gate",
			networkFailedJobs([jobs[1]], () => netLog),
		),
		true,
	);
});

test("shouldRerun retries never-started runs up to MAX_ATTEMPTS (4), network faults only on attempt 1, and blocks non-rerunnable reds", () => {
	assert.equal(MAX_ATTEMPTS, 4);

	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const neverReds = classify([job("proofs", "cancelled"), gate]);
	assert.equal(shouldRerun(neverReds, 1), true);
	assert.equal(shouldRerun(neverReds, 2), true);
	assert.equal(shouldRerun(neverReds, 3), true);
	assert.equal(shouldRerun(neverReds, 4), false);

	const netSet = new Set(["Build & smoke (linux-x64)"]);
	const netReds = classify([
		job("Build & smoke (linux-x64)", "failure", [["smoke", "failure"]]),
		gate,
	]);
	assert.equal(shouldRerun(netReds, 1, netSet), true);
	assert.equal(shouldRerun(netReds, 2, netSet), false);

	const mixedNetAndNever = classify([
		job("proofs", "cancelled"),
		job("Build & smoke (linux-x64)", "failure", [["smoke", "failure"]]),
		gate,
	]);
	assert.equal(shouldRerun(mixedNetAndNever, 1, netSet), true);
	assert.equal(shouldRerun(mixedNetAndNever, 2, netSet), false);

	const gateOnly = classify([gate]);
	assert.equal(shouldRerun(gateOnly, 1), false);

	const failedReds = classify([
		job("E2E", "failure", [["t", "failure"]]),
		gate,
	]);
	assert.equal(shouldRerun(failedReds, 1), false);

	const midCancelledReds = classify([
		job("Pack", "cancelled", [["p", "cancelled"]]),
		gate,
	]);
	assert.equal(shouldRerun(midCancelledReds, 1), false);

	const customGateReds = classify([
		job("proofs", "cancelled"),
		job("Proof gate", "failure", [["Assert", "failure"]]),
	]);
	assert.equal(shouldRerun(customGateReds, 3, new Set(), "Proof gate"), true);
	assert.equal(shouldRerun(customGateReds, 4, new Set(), "Proof gate"), false);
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

test("headline distinguishes no-runner cancellations before and after 4 attempts from real failures", () => {
	const gate = job("CI gate", "failure", [["Assert", "failure"]]);
	const oneNever = classify([job("proofs", "cancelled"), gate]);
	assert.equal(
		headline(oneNever, "proofs=abandoned", 1, 123456),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed; ci-rerun-unstarted.yml reruns them (attempt 1 of 4), and `gh run rerun 123456 --failed` is safe.",
	);

	const twoNever = classify([
		job("proofs", "cancelled"),
		job("macOS side checks", "cancelled"),
		gate,
	]);
	assert.equal(
		headline(twoNever, "proofs=abandoned, macOS side checks=abandoned", 3, 999),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs, macOS side checks. Nothing failed; ci-rerun-unstarted.yml reruns them (attempt 3 of 4), and `gh run rerun 999 --failed` is safe.",
	);

	assert.equal(
		headline(oneNever, "proofs=abandoned", 4, 123456),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed; the 4 automatic attempts are spent, and `gh run rerun 123456 --failed` is safe.",
	);
	assert.equal(
		headline(oneNever, "proofs=abandoned", 5, 123456),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed; the 4 automatic attempts are spent, and `gh run rerun 123456 --failed` is safe.",
	);

	const gateOnly = classify([gate]);
	assert.equal(
		headline(gateOnly, "CI gate=failed", 1, 123456),
		"::error::CI gate is red — these jobs did not succeed: CI gate=failed",
	);

	const mixedFailure = classify([
		job("proofs", "cancelled"),
		job("E2E", "failure", [["t", "failure"]]),
		gate,
	]);
	assert.equal(
		headline(mixedFailure, "proofs=abandoned, E2E=failure", 1, 123456),
		"::error::CI gate is red — these jobs did not succeed: proofs=abandoned, E2E=failure",
	);

	const midCancelled = classify([
		job("Pack", "cancelled", [["p", "cancelled"]]),
		gate,
	]);
	assert.equal(
		headline(midCancelled, "Pack=cancelled", 1, 123456),
		"::error::CI gate is red — these jobs did not succeed: Pack=cancelled",
	);

	const customGateReds = classify([
		job("proofs", "cancelled"),
		job("Proof gate", "failure", [["Assert", "failure"]]),
	]);
	assert.equal(
		headline(customGateReds, "proofs=abandoned", 2, 777, "Proof gate"),
		"::error title=No runner, not a code failure::GitHub gave no runner to: proofs. Nothing failed; ci-rerun-unstarted.yml reruns them (attempt 2 of 4), and `gh run rerun 777 --failed` is safe.",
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
