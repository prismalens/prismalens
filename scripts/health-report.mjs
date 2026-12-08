#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The weekly health report health.yml posts on the open `Repo health` issue: nightly failures by job,
// every budget's headroom, runs that passed only on a rerun, tests skipped by name and positioning
// drift. Red, or under 1% headroom, lands under "Needs action". `--dry-run` prints instead of posting.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { countWords } from "./docs-check.mjs";
import { keywordDrift, readSource, repoDrift } from "./positioning.mjs";

export const TITLE = "Repo health";
const RERUN_WORKFLOWS = ["CI", "Nightly", "Standalone CLI build"];

/** @typedef {{ budget: string, measured: number, ceiling: number }} BudgetRow */

/** check-artifact.mjs prints one line per artifact: `<key> <n> bytes, <n> files of our own (ceiling <n> bytes, <n> files)`. */
const ARTIFACT_LINE =
	/\s(\S+) (\d+) bytes, (\d+) files of our own \(ceiling (\d+) bytes, (\d+) files\)/;

/** @param {string} log @returns {BudgetRow[]} */
export function artifactRows(log) {
	return log.split("\n").flatMap((line) => {
		const m = line.match(ARTIFACT_LINE);
		if (!m) return [];
		const [, key, bytes, files, maxBytes, maxFiles] = m;
		return [
			{
				budget: `${key} bytes`,
				measured: Number(bytes),
				ceiling: Number(maxBytes),
			},
			{
				budget: `${key} files`,
				measured: Number(files),
				ceiling: Number(maxFiles),
			},
		];
	});
}

/**
 * @param {Record<string, number>} budgets docs-budgets.json's words per file
 * @param {(file: string) => number} words
 * @returns {BudgetRow[]}
 */
export const docRows = (budgets, words) =>
	Object.entries(budgets).map(([file, ceiling]) => ({
		budget: `${file} words`,
		measured: words(file),
		ceiling,
	}));

/** @param {{ conclusion: string, failed: string[] }[]} runs */
export function nightlyRows(runs) {
	/** @type {Map<string, number>} */
	const byJob = new Map();
	for (const r of runs)
		for (const name of r.failed) byJob.set(name, (byJob.get(name) ?? 0) + 1);
	return {
		nights: runs.length,
		red: runs.filter((r) => r.conclusion !== "success").length,
		jobs: [...byJob].sort((a, b) => b[1] - a[1]),
	};
}

const SKIPPED = /\b(?:test|it|describe)\.(?:skip|fixme)\(|@quarantine\b/;

/** @param {{ file: string, text: string }[]} files */
export const skippedTests = (files) =>
	files.flatMap(({ file, text }) =>
		text
			.split("\n")
			.flatMap((line, i) =>
				SKIPPED.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [],
			),
	);

const headroom = (/** @type {BudgetRow} */ r) =>
	((r.ceiling - r.measured) / r.ceiling) * 100;

const plural = (
	/** @type {number} */ n,
	/** @type {string} */ one,
	/** @type {string} */ many,
) => `${n} ${n === 1 ? one : many}`;

/**
 * @param {{ window: string, budgets: BudgetRow[], nightly: ReturnType<typeof nightlyRows>,
 *   reruns: { name: string, url: string, failed: string[] }[], skipped: string[], drift: string[] }} report
 */
export function render({ window, budgets, nightly, reruns, skipped, drift }) {
	const sorted = [...budgets].sort((a, b) => headroom(a) - headroom(b));
	const action = [
		...sorted.flatMap((r) =>
			r.measured > r.ceiling
				? [`Budget ${r.budget} over: ${r.measured} of ${r.ceiling}`]
				: headroom(r) < 1
					? [
							`Budget ${r.budget} under 1% headroom: ${r.measured} of ${r.ceiling} (${headroom(r).toFixed(2)}%)`,
						]
					: [],
		),
		...(nightly.red
			? [
					`Nightly red ${nightly.red} of ${plural(nightly.nights, "night", "nights")}`,
				]
			: []),
		...(reruns.length
			? [`${plural(reruns.length, "run", "runs")} passed only on a rerun`]
			: []),
		...(skipped.length
			? [`${plural(skipped.length, "test", "tests")} skipped by name`]
			: []),
		...drift,
	];
	const list = (/** @type {string[]} */ items) =>
		items.length ? items.map((i) => `- ${i}`) : ["None."];
	return [
		`## Health, ${window}`,
		"",
		"### Needs action",
		...(action.length ? action.map((a) => `- ${a}`) : ["Nothing."]),
		"",
		`### Nightly (last ${nightly.nights})`,
		...(nightly.jobs.length
			? [
					"| Job | Red nights |",
					"| --- | --- |",
					...nightly.jobs.map(([job, n]) => `| ${job} | ${n} |`),
				]
			: ["No failed jobs."]),
		"",
		"### Budgets, least headroom first",
		"| Budget | Measured | Ceiling | Headroom |",
		"| --- | --- | --- | --- |",
		...sorted.map(
			(r) =>
				`| ${r.budget} | ${r.measured} | ${r.ceiling} | ${headroom(r).toFixed(2)}% |`,
		),
		"",
		"### Reruns",
		...list(
			reruns.map(
				(r) =>
					`[${r.name}](${r.url}): first attempt failed ${r.failed.join(", ")}`,
			),
		),
		"",
		"### Skipped by name",
		...list(skipped),
		"",
	].join("\n");
}

const gh = (/** @type {string[]} */ args) =>
	execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const ghJson = (/** @type {string[]} */ args) => JSON.parse(gh(args));

/** @param {string} repo @param {number} id @param {number} [attempt] */
const failedJobs = (repo, id, attempt) =>
	ghJson([
		"api",
		"--paginate",
		"--slurp",
		`repos/${repo}/actions/runs/${id}${attempt ? `/attempts/${attempt}` : ""}/jobs?per_page=100`,
	])
		.flatMap((/** @type {{ jobs: any[] }} */ p) => p.jobs)
		.filter((/** @type {any} */ j) => j.conclusion === "failure")
		.map((/** @type {any} */ j) => j.name);

/** The newest successful run of `workflow` on main, or null. */
function lastGreen(/** @type {string} */ repo, /** @type {string} */ workflow) {
	const [run] = ghJson([
		"api",
		`repos/${repo}/actions/workflows/${workflow}/runs?branch=main&status=success&per_page=1`,
		"--jq",
		"[.workflow_runs[] | {id}]",
	]);
	return run?.id ?? null;
}

/** Every check-artifact line in a run's jobs whose name matches `jobName`. */
function measuredIn(
	/** @type {string} */ repo,
	/** @type {number | null} */ id,
	/** @type {RegExp} */ jobName,
) {
	if (!id) return [];
	const jobs = ghJson([
		"api",
		`repos/${repo}/actions/runs/${id}/jobs?per_page=100`,
	]).jobs;
	return jobs
		.filter((/** @type {any} */ j) => jobName.test(j.name))
		.flatMap((/** @type {any} */ j) =>
			artifactRows(
				gh([
					"api",
					"--allow-escape-sequences",
					`repos/${repo}/actions/jobs/${j.id}/logs`,
				]),
			),
		);
}

function main() {
	const root = dirname(import.meta.dirname);
	const { env } = process;
	const repo = env.REPO || "prismalens/prismalens";
	const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
	const window = `${since} to ${new Date().toISOString().slice(0, 10)}`;

	const nights = ghJson([
		"api",
		`repos/${repo}/actions/workflows/nightly.yml/runs?branch=main&status=completed&per_page=7`,
		"--jq",
		"[.workflow_runs[] | {id, conclusion}]",
	]).map((/** @type {{ id: number, conclusion: string }} */ r) => ({
		conclusion: r.conclusion,
		failed: r.conclusion === "success" ? [] : failedJobs(repo, r.id),
	}));

	const { budgets: docBudgets } = JSON.parse(
		readFileSync(join(root, "scripts", "docs-budgets.json"), "utf8"),
	);
	const budgets = [
		...measuredIn(repo, lastGreen(repo, "ci.yml"), /^Pack npm tarball$/),
		...measuredIn(
			repo,
			lastGreen(repo, "build-standalone-cli.yml"),
			/^Build & smoke/,
		),
		...docRows(docBudgets, (f) =>
			countWords(readFileSync(join(root, f), "utf8")),
		),
	];

	const reruns = ghJson([
		"api",
		"--paginate",
		"--slurp",
		`repos/${repo}/actions/runs?created=>=${since}&status=success&per_page=100`,
	])
		.flatMap((/** @type {{ workflow_runs: any[] }} */ p) => p.workflow_runs)
		.filter(
			(/** @type {any} */ r) =>
				r.run_attempt > 1 && RERUN_WORKFLOWS.includes(r.name),
		)
		.map((/** @type {any} */ r) => ({
			name: `${r.name} ${r.id}`,
			url: r.html_url,
			failed: failedJobs(repo, r.id, 1),
		}));

	const files = execFileSync(
		"git",
		[
			"ls-files",
			"packages/*.spec.ts",
			"packages/*.spec.tsx",
			"packages/*.test.ts",
			"packages/*.test.tsx",
			"packages/*.spec.mjs",
			"packages/*.test.mjs",
		],
		{
			cwd: root,
			encoding: "utf8",
		},
	)
		.split("\n")
		.filter(Boolean)
		.map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));

	const live = ghJson([
		"api",
		`repos/${repo}`,
		"--jq",
		"{description, topics}",
	]);
	const body = render({
		window,
		budgets,
		nightly: nightlyRows(nights),
		reruns,
		skipped: skippedTests(files),
		drift: [...keywordDrift(root), ...repoDrift(readSource(root), live)],
	});

	console.log(body);
	if (process.argv.includes("--dry-run")) return;
	const bodyFile = join(tmpdir(), "health-report.md");
	writeFileSync(bodyFile, body);
	const [issue] = ghJson([
		"issue",
		"list",
		"--repo",
		repo,
		"--state",
		"open",
		"--search",
		`"${TITLE}" in:title`,
		"--json",
		"number,title",
	]).filter((/** @type {{ title: string }} */ i) => i.title === TITLE);
	const number =
		issue?.number ??
		gh([
			"issue",
			"create",
			"--repo",
			repo,
			"--title",
			TITLE,
			"--body",
			"The weekly health report (`.github/workflows/health.yml`, `scripts/health-report.mjs`) comments here every Monday. Each item under Needs action gets an owner.",
		])
			.trim()
			.split("/")
			.pop();
	gh([
		"issue",
		"comment",
		String(number),
		"--repo",
		repo,
		"--body-file",
		bodyFile,
	]);
	console.log(`posted on #${number}`);
}

if (import.meta.main) main();
