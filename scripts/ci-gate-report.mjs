#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Says what kind of red each `CI` job is and how long jobs waited for a runner (#1052), so nobody
// reads a log to learn that a job never started. `CI gate` runs it; ci-rerun-unstarted.yml reuses it.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * @typedef {{ id?: number, name: string, conclusion: string | null, created_at?: string, started_at?: string | null,
 *   completed_at?: string | null, html_url?: string, steps?: { name: string, conclusion: string | null }[] }} Job
 * @typedef {{ kind: "failed" | "timed out" | "never started" | "cancelled mid-run", name: string, step: string, url: string }} Red
 */

/** A job that ran no step and was cancelled never got a runner, or its run was cancelled first. */
export function classify(/** @type {Job[]} */ jobs) {
	/** @type {Red[]} */
	const reds = [];
	for (const job of jobs) {
		const steps = job.steps ?? [];
		const step =
			steps.find(
				(s) => s.conclusion === "failure" || s.conclusion === "cancelled",
			)?.name ?? "-";
		const url = job.html_url ?? "";
		const base = { name: job.name, step, url };
		if (job.conclusion === "failure") reds.push({ kind: "failed", ...base });
		else if (job.conclusion === "timed_out")
			reds.push({ kind: "timed out", ...base });
		else if (job.conclusion === "cancelled")
			reds.push({
				kind: steps.length === 0 ? "never started" : "cancelled mid-run",
				...base,
			});
	}
	return reds;
}

/** Only cancellations, no failed step: running the red jobs again is all it takes. */
export function onlyCancelled(/** @type {Red[]} */ reds) {
	return (
		reds.length > 0 &&
		reds.every(
			(r) => r.kind === "never started" || r.kind === "cancelled mid-run",
		)
	);
}

/** A network fault the runner hit, never a result of the code under test. */
const NETWORK_ERRORS = [
	/\bfetch failed\b/,
	/\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED)\b/,
	/\bsocket hang up\b/,
	/\b(502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/,
];
/** Anything that says a check itself failed: then the job is not retried. */
const CHECK_FAILED = [
	/AssertionError/,
	/SMOKE FAIL/,
	/^\s*(not ok|FAIL|×) /m,
	/Test Files .* failed/,
];

/**
 * A failed job whose last lines before its error name a network fault, and no failed check:
 * the download or upload broke, not the code. Read from the job's log.
 */
export function networkFailure(/** @type {string} */ log) {
	const lines = log.split("\n");
	const end = lines.findIndex((l) => l.includes("##[error]"));
	const tail = lines
		.slice(
			Math.max(0, (end < 0 ? lines.length : end) - 40),
			end < 0 ? undefined : end + 1,
		)
		.join("\n");
	return (
		NETWORK_ERRORS.some((re) => re.test(tail)) &&
		!CHECK_FAILED.some((re) => re.test(log))
	);
}

/**
 * A step GitHub or a setup action owns: checkout, toolchain setup, caches and artifacts, never the
 * code's own. A named one is listed; the ci-gate-report test keeps this list exact both ways.
 */
const INFRA_STEP_NAMES = new Set([
	"0.5.11 home fixture (saved for the jobs that read it)",
	"Download standalone archives",
	"Download tarballs",
	"Keep a focused run's reports",
	"Keep the failing rows for the report job",
	"Keep the traces",
	"Keep this shard's report for behaviour coverage",
	"Playwright browsers (saved for the jobs that run them)",
	"Restore Playwright's browsers",
	"Restore the build from the caller's build job",
	"Restore main's pnpm store",
	"Restore the 0.5.11 home fixture",
	"Restore the build from the build job",
	"Restore the turbo cache",
	"Setup Node",
	"Setup pnpm",
	"Turbo cache (saved for the jobs that need this one)",
	"Upload Playwright Report",
	"Upload standalone archive artifact",
	"Upload the report",
	"Upload the specs' results and the sim's logs",
]);
export const INFRA_STEP = {
	test: (/** @type {string} */ name) =>
		INFRA_STEP_NAMES.has(name) ||
		/^(Set up job|Run (actions\/(checkout|setup-\w+|cache(\/\w+)?|download-artifact|upload-artifact)|pnpm\/action-setup)@)/.test(
			name,
		),
};

/**
 * Ids of red jobs with positive evidence the infrastructure failed, not the code: a job no runner
 * ever took, by GitHub's own annotation, or a network fault in a step the code does not own. A
 * cancellation without that annotation, a 503 from the code's own step, or evidence that cannot be
 * read counts as a failure (#1372).
 */
export function infraFaults(
	/** @type {Job[]} */ jobs,
	/** @type {{ readLog: (id: number) => string, annotations: (id: number) => string[] }} */ evidence,
	/** @type {(message: string) => void} */ warn = () => {},
) {
	/** @type {Set<number>} */
	const ids = new Set();
	for (const job of jobs) {
		if (job.id === undefined) continue;
		const id = job.id;
		const steps = job.steps ?? [];
		if (job.conclusion === "cancelled" && steps.length === 0) {
			const messages = attempt(
				job,
				"annotations",
				() => evidence.annotations(id),
				warn,
			);
			if (messages && runnerNotAcquired(messages)) ids.add(id);
		} else if (job.conclusion === "failure") {
			const step = steps.find((s) => s.conclusion === "failure")?.name ?? "";
			if (!INFRA_STEP.test(step)) continue;
			const log = attempt(job, "log", () => evidence.readLog(id), warn);
			if (log !== undefined && networkFailure(log)) ids.add(id);
		}
	}
	return ids;
}

/**
 * `read`'s answer, or undefined after a warning when it throws: evidence that cannot be read proves nothing.
 * @template T
 * @param {Job} job @param {string} what @param {() => T} read @param {(message: string) => void} warn
 * @returns {T | undefined}
 */
function attempt(job, what, read, warn) {
	try {
		return read();
	} catch (error) {
		warn(
			`${what} of "${job.name}" unavailable, so it counts as a failure: ${error}`,
		);
		return undefined;
	}
}

/** A red job: one that failed, timed out or was cancelled. */
const isRed = (/** @type {Job} */ j) =>
	j.conclusion === "failure" ||
	j.conclusion === "timed_out" ||
	j.conclusion === "cancelled";

/** Every red job but `CI gate` itself is an infrastructure fault (`infra`, by job id): a rerun proves nothing about the code. */
export function rerunnable(
	/** @type {Job[]} */ jobs,
	/** @type {Set<number>} */ infra,
	gate = "CI gate",
) {
	const rest = jobs.filter((j) => isRed(j) && j.name !== gate);
	return (
		rest.length > 0 && rest.every((j) => j.id !== undefined && infra.has(j.id))
	);
}

/** Jobs that waited at least `minutes` between being queued and starting (or being cancelled). */
export function queueWaits(/** @type {Job[]} */ jobs, minutes = 10) {
	/** @type {{ name: string, minutes: number }[]} */
	const waits = [];
	for (const job of jobs) {
		// GitHub sets `started_at` to `created_at` on a job no runner ever took, so its wait ends at `completed_at`.
		const neverRan =
			job.conclusion === "cancelled" && (job.steps ?? []).length === 0;
		const began = neverRan
			? (job.completed_at ?? job.started_at)
			: (job.started_at ?? job.completed_at);
		if (!job.created_at || !began) continue;
		const waited = (Date.parse(began) - Date.parse(job.created_at)) / 60000;
		if (waited >= minutes)
			waits.push({ name: job.name, minutes: Math.floor(waited) });
	}
	return waits.sort((a, b) => b.minutes - a.minutes);
}

/** GitHub's annotation on a job whose hosted runner never came: a capacity shortage on its side. */
export function runnerNotAcquired(/** @type {string[]} */ messages) {
	return messages.some((m) => /not acquired by Runner of type hosted/.test(m));
}

/**
 * The gate's one-line verdict. When every red job carries GitHub's no-runner annotation (`shortage`
 * names them) it says so, and that a rerun is safe; a job merely cancelled before it started is not
 * proof. `bad` is the gate's own `job=result` list.
 */
export function headline(
	/** @type {Red[]} */ reds,
	/** @type {string} */ bad,
	/** @type {string} */ runId,
	/** @type {Set<string>} */ shortage,
	gate = "CI gate",
) {
	const rest = reds.filter((r) => r.name !== gate);
	if (rest.length === 0 || rest.some((r) => !shortage.has(r.name)))
		return `::error::CI gate is red — these jobs did not succeed: ${bad}`;
	const names = rest.map((r) => r.name).join(", ");
	return `::error title=No runner, not a code failure::GitHub gave no runner to: ${names}. Nothing failed, and \`gh run rerun ${runId} --failed\` is safe.`;
}

/**
 * The jobs that were red on an earlier attempt, a cancellation included, and pass now: green by
 * rerun, not by a fix (#1372). Only an attempt with infrastructure evidence (`infra`, by job id)
 * is spared. A quarantined test fails no job (docs/contributing/testing.md).
 */
export function rerunToGreen(
	/** @type {Job[]} */ earlier,
	/** @type {Job[]} */ now,
	/** @type {Set<number>} */ infra = new Set(),
	gate = "CI gate",
) {
	const passed = new Set(
		now.filter((j) => j.conclusion === "success").map((j) => j.name),
	);
	const flipped = earlier.filter(
		(j) =>
			isRed(j) &&
			j.name !== gate &&
			!(j.id !== undefined && infra.has(j.id)) &&
			passed.has(j.name),
	);
	return [...new Set(classify(flipped).map((r) => `${r.name} / ${r.step}`))];
}

/** @param {string[]} args */
const gh = (args) =>
	execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function listJobs(
	/** @type {NodeJS.ProcessEnv} */ env,
	/** @type {number | undefined} */ attempt = undefined,
) {
	const out = gh([
		"api",
		"--paginate",
		attempt
			? `repos/${env.REPO}/actions/runs/${env.RUN_ID}/attempts/${attempt}/jobs?per_page=100`
			: `repos/${env.REPO}/actions/runs/${env.RUN_ID}/jobs?per_page=100`,
		"--jq",
		"[.jobs[] | {id, name, conclusion, created_at, started_at, completed_at, html_url, steps: [.steps[]? | {name, conclusion}]}]",
	]);
	/** @type {Job[]} */
	return out
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => JSON.parse(line));
}

/** GitHub's annotations on a job's check run; none when they cannot be read. */
function annotations(
	/** @type {NodeJS.ProcessEnv} */ env,
	/** @type {number} */ id,
) {
	try {
		return annotationsOf(env, id);
	} catch {
		return [];
	}
}

/** GitHub's annotations on a job's check run; throws when they cannot be read. */
function annotationsOf(
	/** @type {NodeJS.ProcessEnv} */ env,
	/** @type {number} */ id,
) {
	return gh([
		"api",
		`repos/${env.REPO}/check-runs/${id}/annotations`,
		"--jq",
		".[].message",
	])
		.split("\n")
		.filter(Boolean);
}

function main(/** @type {NodeJS.ProcessEnv} */ env) {
	const jobs = listJobs(env);
	const reds = classify(jobs);
	const waits = queueWaits(jobs);
	/** @type {Map<string, string>} */
	const shortage = new Map();
	for (const job of jobs) {
		const red = reds.find((r) => r.name === job.name);
		if (red?.kind !== "never started" || job.id === undefined) continue;
		const messages = annotations(env, job.id);
		if (runnerNotAcquired(messages)) shortage.set(job.name, messages.join(" "));
	}
	if (env.BAD)
		console.log(
			headline(reds, env.BAD, String(env.RUN_ID), new Set(shortage.keys())),
		);
	const lines = reds.map(
		(r) =>
			`  ${r.kind}: ${r.name}${
				r.kind !== "never started"
					? ` / ${r.step}`
					: shortage.has(r.name)
						? ` got no runner from GitHub, not a code failure. GitHub said: ${shortage.get(r.name)}`
						: " was cancelled before a runner took it (no runner free, or the run was cancelled), not a code failure"
			} -> ${r.url}`,
	);
	for (const w of waits) lines.push(`  queued ${w.minutes} min: ${w.name}`);
	console.log(lines.join("\n"));
	if (waits.length > 0)
		console.log(
			"::notice::Jobs waited 10 min or more for a runner. The Free plan runs 20 jobs at once and 5 on macOS (#1052).",
		);
	if (reds.length > 0 && onlyCancelled(reds))
		console.log(
			`::notice::Only cancelled jobs, no failed step. Rerun just them: gh run rerun ${env.RUN_ID} --failed`,
		);
	if (env.GITHUB_STEP_SUMMARY && lines.length > 0)
		appendFileSync(
			env.GITHUB_STEP_SUMMARY,
			`### CI gate\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`,
		);
	if (env.RERUN === "1") {
		const infra = infraFaults(jobs, evidenceOf(env), (message) =>
			console.log(`::warning::${message}`),
		);
		if (!rerunnable(jobs, infra))
			return console.log(
				"not rerunning: a red job has no evidence of an infrastructure fault",
			);
		if (env.DRY_RUN === "1")
			return console.log(
				`dry run: would rerun the failed jobs of run ${env.RUN_ID}`,
			);
		console.log(`rerunning the failed jobs of run ${env.RUN_ID} once`);
		gh([
			"run",
			"rerun",
			String(env.RUN_ID),
			"--failed",
			"-R",
			String(env.REPO),
		]);
	}
}

const readLog =
	(/** @type {NodeJS.ProcessEnv} */ env) => (/** @type {number} */ id) =>
		// Logs carry colour codes, which `gh api` refuses to print without this flag.
		gh([
			"api",
			"--allow-escape-sequences",
			`repos/${env.REPO}/actions/jobs/${id}/logs`,
		]);

const evidenceOf = (/** @type {NodeJS.ProcessEnv} */ env) => ({
	readLog: readLog(env),
	annotations: (/** @type {number} */ id) => annotationsOf(env, id),
});

/** `reruns`: fails the gate when a job passed only on a rerun of this run (RUN_ATTEMPT > 1). */
function reruns(/** @type {NodeJS.ProcessEnv} */ env) {
	const attempt = Number(env.RUN_ATTEMPT ?? 1);
	if (!(attempt > 1))
		return console.log("first attempt: no job passed on a rerun");
	const earlier = Array.from({ length: attempt - 1 }, (_, i) =>
		listJobs(env, i + 1),
	).flat();
	// Judged per job id: one attempt's infrastructure fault never excuses another attempt's failure.
	const infra = infraFaults(earlier, evidenceOf(env), (m) =>
		console.log(`::warning::${m}`),
	);
	const flipped = rerunToGreen(earlier, listJobs(env, attempt), infra);
	if (flipped.length === 0)
		return console.log("no job that failed on an earlier attempt passes now");
	console.log(
		`::error title=Passed only on a rerun::${flipped.join("; ")} failed on an earlier attempt of this run and passes now. A rerun is not a pass: fix the cause and push (#1372).`,
	);
	process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	(process.argv[2] === "reruns" ? reruns : main)(process.env);
