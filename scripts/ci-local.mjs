#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm ci:local <job|file:job> [--shard N] [-- act args]`: runs one Linux CI job under act, in the image
// .actrc pins. Defaults that made act match CI on #1377: host network, Playwright at 2 workers (act shows
// the host's CPU count) and a Docker credential config of its own. docs/contributing/testing.md.
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";

export const ACT_VERSION = "0.2.98";

/**
 * @param {Record<string, any>} workflows parsed workflow files by name
 * @param {string} wanted a job id, or `file:job`
 * @returns {{ file: string, job: string, event: string, matrix?: string[] }}
 */
export function findJob(workflows, wanted) {
	const [fileWanted, jobWanted] = wanted.includes(":")
		? wanted.split(":")
		: [null, wanted];
	const hits = Object.entries(workflows).filter(
		([file, doc]) =>
			(!fileWanted || file === fileWanted) &&
			doc?.jobs?.[jobWanted]?.["runs-on"],
	);
	if (hits.length === 0)
		throw new Error(`no workflow has a job "${jobWanted}" that runs steps`);
	if (hits.length > 1)
		throw new Error(
			`"${jobWanted}" is a job in ${hits.map(([f]) => f).join(", ")}; name one as file:job`,
		);
	const [[file, doc]] = hits;
	const runsOn = String(doc.jobs[jobWanted]["runs-on"]);
	if (/windows|macos/.test(runsOn))
		throw new Error(
			`${file}:${jobWanted} runs on ${runsOn}; act runs Linux jobs only`,
		);
	const matrix = linuxLeg(doc.jobs[jobWanted], runsOn);
	if (matrix === null)
		throw new Error(
			`${file}:${jobWanted} has no ubuntu-latest leg in its matrix; act runs Linux jobs only`,
		);
	const on = doc.on ?? {};
	return {
		...(matrix && { matrix: [matrix] }),
		file,
		job: jobWanted,
		event: "workflow_dispatch" in on ? "workflow_dispatch" : "push",
	};
}

// act skips a leg it has no image for without failing, so a matrix runner is held to ubuntu-latest.
function linuxLeg(/** @type {any} */ job, /** @type {string} */ runsOn) {
	const key = runsOn.match(/matrix\.([\w-]+)/)?.[1];
	if (!key) return undefined;
	const { [key]: axis, include } = job.strategy?.matrix ?? {};
	// A computed matrix is one expression: its text names the runners it can hold.
	return JSON.stringify([axis, include]).includes("ubuntu-latest")
		? `${key}:ubuntu-latest`
		: null;
}

/** A workflow act can load: it rejects a job's `cache-mode` until nektos/act#6249. */
export function forAct(/** @type {any} */ doc) {
	const jobs = Object.fromEntries(
		Object.entries(doc.jobs ?? {}).map(([id, job]) => {
			const { "cache-mode": _, ...rest } = /** @type {any} */ (job);
			return [id, rest];
		}),
	);
	return { ...doc, jobs };
}

/**
 * @param {{ file: string, job: string, event: string, matrix?: string[] }} target
 * @param {{ workflow: string, shard?: string, rest?: string[] }} opts `workflow` is the file act loads
 */
export const actArgs = (target, { workflow, shard, rest = [] }) => [
	target.event,
	"-W",
	workflow,
	"-j",
	target.job,
	"--rm",
	"--network",
	"host",
	"--env",
	"PRISMALENS_E2E_WORKERS=2",
	...[...(target.matrix ?? []), ...(shard ? [`shard:${shard}`] : [])].flatMap(
		(leg) => ["--matrix", leg],
	),
	...rest,
];

/** @param {string} out `act --version` output @returns {string | null} */
export function actVersionProblem(out) {
	const found = out.trim().split(/\s+/).pop();
	return found === ACT_VERSION
		? null
		: `act ${found} found, ${ACT_VERSION} is pinned; install it (docs/contributing/testing.md, Linux CI jobs locally)`;
}

async function main() {
	const root = dirname(import.meta.dirname);
	const { values, positionals } = parseArgs({
		options: { shard: { type: "string" } },
		allowPositionals: true,
	});
	const [wanted, ...rest] = positionals;
	if (!wanted) {
		console.error(
			"usage: pnpm ci:local <job|file:job> [--shard N] [-- act args]",
		);
		process.exit(2);
	}
	const dir = join(root, ".github", "workflows");
	const workflows = Object.fromEntries(
		readdirSync(dir)
			.filter((f) => /\.ya?ml$/.test(f))
			.map((f) => [f, parse(readFileSync(join(dir, f), "utf8"))]),
	);
	const target = findJob(workflows, wanted);
	const { env } = process;
	const local = join(homedir(), "bin", "act");
	const act = env.ACT || (existsSync(local) ? local : "act");
	const version = spawnSync(act, ["--version"], { encoding: "utf8" });
	const problem = version.error
		? `${act} not found; install act ${ACT_VERSION} (docs/contributing/testing.md, Linux CI jobs locally)`
		: actVersionProblem(version.stdout);
	if (problem) {
		console.error(problem);
		process.exit(1);
	}
	// A cancel must not end this process before act: the scratch is removed once act exits. A terminal
	// signals act itself, and a second signal would force it, so only SIGTERM is passed on.
	let run;
	process.on("SIGINT", () => {});
	process.on("SIGHUP", () => {});
	process.on("SIGTERM", () => {
		if (process.platform !== "win32") run?.kill("SIGTERM");
	});
	// A config of its own: the host's credential helper (wincred, a desktop keychain) fails inside WSL.
	const dockerConfig = mkdtempSync(join(tmpdir(), "ci-local-docker-"));
	try {
		writeFileSync(join(dockerConfig, "config.json"), "{}\n");
		const workflow = join(dockerConfig, target.file);
		writeFileSync(workflow, stringify(forAct(workflows[target.file])));
		const args = actArgs(target, { workflow, shard: values.shard, rest });
		console.log(`act ${args.join(" ")}`);
		process.exitCode = await new Promise((resolve, reject) => {
			run = spawn(act, args, {
				cwd: root,
				stdio: "inherit",
				env: { ...env, DOCKER_CONFIG: dockerConfig },
			});
			run.on("error", reject);
			run.on("exit", (code) => resolve(code ?? 1));
		});
	} finally {
		rmSync(dockerConfig, { recursive: true, force: true, maxRetries: 10 });
	}
}

if (import.meta.main) await main();
