// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** `pnpm ci:local <job> [--shard N]`: one Linux CI job under act, with the defaults that made it match CI. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { actArgs, actVersionProblem, findJob, forAct } from "./ci-local.mjs";

const WORKFLOWS = {
	"ci.yml": {
		on: { push: {}, pull_request: {} },
		jobs: { lint: { "runs-on": "ubuntu-latest" }, e2e: { uses: "./x.yml" } },
	},
	"e2e-browser.yml": {
		on: { workflow_call: null, workflow_dispatch: {} },
		jobs: {
			e2e: { "runs-on": "ubuntu-latest" },
			"e2e-windows": { "runs-on": "windows-latest" },
		},
	},
};

test("findJob picks the one workflow that runs a job itself, skipping a job that only calls another workflow", () => {
	assert.deepEqual(findJob(WORKFLOWS, "e2e"), {
		file: "e2e-browser.yml",
		job: "e2e",
		event: "workflow_dispatch",
	});
	assert.deepEqual(findJob(WORKFLOWS, "lint"), {
		file: "ci.yml",
		job: "lint",
		event: "push",
	});
});

test("findJob takes file:job, and fails on an unknown or Windows job with its reason", () => {
	const twice = {
		...WORKFLOWS,
		"nightly.yml": { jobs: { lint: { "runs-on": "ubuntu-latest" } } },
	};
	assert.equal(findJob(twice, "ci.yml:lint").file, "ci.yml");
	assert.equal(findJob(twice, "nightly.yml:lint").file, "nightly.yml");
	assert.throws(() => findJob(WORKFLOWS, "nope"), {
		message: 'no workflow has a job "nope" that runs steps',
	});
	assert.throws(() => findJob(WORKFLOWS, "e2e-windows"), {
		message:
			"e2e-browser.yml:e2e-windows runs on windows-latest; act runs Linux jobs only",
	});
});

const onMatrix = (matrix) => ({
	"p.yml": {
		jobs: { own: { "runs-on": "${{ matrix.os }}", strategy: { matrix } } },
	},
});

test("findJob holds a job on an OS matrix to its ubuntu-latest leg, listed, included or computed", () => {
	for (const matrix of [
		{ os: ["ubuntu-latest", "macos-latest", "windows-latest"] },
		{ include: [{ os: "macos-latest" }, { os: "ubuntu-latest" }] },
		{ os: "${{ fromJSON(inputs.pr && '[\"ubuntu-latest\"]') }}" },
	])
		assert.deepEqual(findJob(onMatrix(matrix), "own").matrix, [
			"os:ubuntu-latest",
		]);
});

test("findJob fails on an OS matrix with no ubuntu-latest leg", () => {
	const matrix = {
		include: [{ os: "macos-latest" }, { os: "windows-latest" }],
	};
	assert.throws(() => findJob(onMatrix(matrix), "own"), {
		message:
			"p.yml:own has no ubuntu-latest leg in its matrix; act runs Linux jobs only",
	});
});

test("actArgs picks the job's matrix leg", () => {
	const args = actArgs(
		{ file: "p.yml", job: "own", event: "push", matrix: ["os:ubuntu-latest"] },
		{ workflow: "/tmp/w/p.yml" },
	);
	assert.deepEqual(args.slice(-2), ["--matrix", "os:ubuntu-latest"]);
});

test("actArgs runs the job's workflow and event, picks a shard, uses the host network, removes containers and caps Playwright at 2 workers", () => {
	assert.deepEqual(
		actArgs(
			{ file: "e2e-browser.yml", job: "e2e", event: "workflow_dispatch" },
			{ shard: "7", workflow: "/tmp/w/e2e-browser.yml" },
		),
		[
			"workflow_dispatch",
			"-W",
			"/tmp/w/e2e-browser.yml",
			"-j",
			"e2e",
			"--rm",
			"--network",
			"host",
			"--env",
			"PRISMALENS_E2E_WORKERS=2",
			"--matrix",
			"shard:7",
		],
	);
});

test("actArgs passes the rest of the command line through to act and omits the matrix without a shard", () => {
	assert.deepEqual(
		actArgs(
			{ file: "ci.yml", job: "lint", event: "push" },
			{ rest: ["-n"], workflow: "/tmp/w/ci.yml" },
		),
		[
			"push",
			"-W",
			"/tmp/w/ci.yml",
			"-j",
			"lint",
			"--rm",
			"--network",
			"host",
			"--env",
			"PRISMALENS_E2E_WORKERS=2",
			"-n",
		],
	);
});

test("actVersionProblem accepts only the pinned act", () => {
	assert.equal(actVersionProblem("act version 0.2.98\n"), null);
	assert.equal(
		actVersionProblem("act version 0.2.80\n"),
		"act 0.2.80 found, 0.2.98 is pinned; install it (docs/contributing/testing.md, Linux CI jobs locally)",
	);
});

test("forAct drops each job's cache-mode, which act rejects (nektos/act#6249), and keeps the rest", () => {
	assert.deepEqual(
		forAct({
			on: { push: {} },
			jobs: {
				build: { "runs-on": "ubuntu-latest", steps: [] },
				test: { "runs-on": "ubuntu-latest", "cache-mode": "read", steps: [] },
			},
		}),
		{
			on: { push: {} },
			jobs: {
				build: { "runs-on": "ubuntu-latest", steps: [] },
				test: { "runs-on": "ubuntu-latest", steps: [] },
			},
		},
	);
});
