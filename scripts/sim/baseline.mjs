// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim baseline` (LOOK2-0a): today's sim walk as one repeatable run, stamped with the
// commit it ran on. Up with every condition, the conditions report, the judge evidence, the
// F1 journeys, then down; manifest.json records each step's command, exit code and time.
//   pnpm sim baseline [--out <dir>] [--profile all] [--themes dark,light]
//                     [--skip-walk] [--skip-judge] [--skip-f1] [--allow-dirty]
import { execFileSync, spawn } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { arch, platform, release } from "node:os";
import { join, relative, resolve } from "node:path";
import { ROOT } from "./lib.mjs";

const SIM_JS = join(ROOT, "scripts/sim/sim.mjs");

/**
 * @typedef {{ name: string, args: string[], exit: number, ms: number, log: string, skipped?: boolean }} Step
 * @typedef {{ sha: () => string, dirty: () => boolean, branch: () => string, now: () => Date, simDir: string, run: (args: string[], log: string) => Promise<number>, readSimState: () => { run?: string } | null, log: (m: string) => void }} Deps
 */

const git = (/** @type {string[]} */ args) =>
	execFileSync("git", args, {
		cwd: ROOT,
		encoding: "utf8",
		windowsHide: true,
	}).trim();

/** Runs `node sim.mjs <args>` with its output teed into `log`; resolves its exit code. */
function runSim(/** @type {string[]} */ args, /** @type {string} */ log) {
	return new Promise((done) => {
		const file = createWriteStream(log);
		const child = spawn(process.execPath, [SIM_JS, ...args], {
			cwd: ROOT,
			env: process.env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		for (const s of [child.stdout, child.stderr])
			s.on("data", (d) => {
				process.stdout.write(d);
				file.write(d);
			});
		child.on("error", () => file.end(() => done(1)));
		child.on("exit", (code) => file.end(() => done(code ?? 1)));
	});
}

/** @param {string} simDir */
const simState = (simDir) => () => {
	const f = join(simDir, "state.json");
	return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
};

const SIM_DIR = resolve(process.env.PRISMALENS_SIM_DIR ?? join(ROOT, ".sim"));

/** @type {Deps} */
export const defaultDeps = {
	sha: () => git(["rev-parse", "HEAD"]),
	dirty: () => git(["status", "--porcelain"]).length > 0,
	branch: () => git(["rev-parse", "--abbrev-ref", "HEAD"]),
	now: () => new Date(),
	simDir: SIM_DIR,
	run: runSim,
	readSimState: simState(SIM_DIR),
	log: (m) => console.log(`[baseline] ${m}`),
};

/** @param {string[]} argv @param {string} name */
const opt = (argv, name) => {
	const i = argv.indexOf(name);
	return i > -1 ? argv[i + 1] : undefined;
};

/** @param {string[]} argv @param {Partial<Deps>} [over] @returns {Promise<number>} */
export async function main(argv, over = {}) {
	const deps = { ...defaultDeps, ...over };
	const has = (/** @type {string} */ f) => argv.includes(f);
	const sha = deps.sha();
	const dirty = deps.dirty();
	if (dirty && !has("--allow-dirty")) {
		console.error(
			"[baseline] the tree has uncommitted changes, so no commit names what would run: commit them, or pass --allow-dirty",
		);
		return 2;
	}
	const started = deps.now();
	const profile = opt(argv, "--profile") ?? "all";
	const themes = opt(argv, "--themes") ?? "dark,light";
	// Outside the sim dir: `sim up` empties it.
	const out = resolve(
		opt(argv, "--out") ??
			join(
				ROOT,
				".sim-baseline",
				`${sha.slice(0, 12)}-${started.toISOString().replace(/[:.]/g, "-")}`,
			),
	);
	if (existsSync(out) && readdirSync(out).length > 0) {
		console.error(`[baseline] ${out} is not empty; pass a new --out`);
		return 2;
	}
	mkdirSync(join(out, "logs"), { recursive: true });

	/** @type {Step[]} */
	const steps = [];
	const step = async (
		/** @type {string} */ name,
		/** @type {string[]} */ args,
		skip = false,
	) => {
		const log = join(out, "logs", `${name}.log`);
		if (skip) {
			steps.push({
				name,
				args,
				exit: 0,
				ms: 0,
				log: relative(out, log),
				skipped: true,
			});
			return 0;
		}
		deps.log(`${name}: node scripts/sim/sim.mjs ${args.join(" ")}`);
		const t = Date.now();
		const exit = await deps.run(args, log);
		steps.push({
			name,
			args,
			exit,
			ms: Date.now() - t,
			log: relative(out, log),
		});
		return exit;
	};

	const walk = !has("--skip-walk");
	const f1 = !has("--skip-f1");
	const needSim = walk || f1;
	let run = null;
	try {
		// --rebuild: a packed sim otherwise reuses whatever tarball an earlier commit left.
		const upExit = needSim
			? await step("up", ["up", "--profile", profile, "--rebuild"])
			: await step("up", [], true);
		run = deps.readSimState()?.run ?? null;
		const simOk = needSim && upExit === 0;
		await step(
			"report",
			[
				"report",
				"--stamps",
				join(deps.simDir, "stamps", run ?? "none"),
				"--out",
				join(out, "report"),
			],
			!walk || !simOk,
		);
		await step(
			"judge-evidence",
			[
				"judge-evidence",
				"--out",
				join(out, "evidence"),
				"--themes",
				themes,
				...(simOk ? ["--checks-sim", deps.simDir] : []),
			],
			has("--skip-judge"),
		);
		await step(
			"f1",
			["f1", "--case", "all", "--out", join(out, "f1")],
			!f1 || !simOk,
		);
	} finally {
		await step("down", ["down"], !needSim);
	}
	// A step skipped because `up` failed is a failure of the run, not a choice.
	const upFailed = steps.some(
		(s) => s.name === "up" && !s.skipped && s.exit !== 0,
	);
	const failed = upFailed || steps.some((s) => !s.skipped && s.exit !== 0);
	const manifest = {
		version: 1,
		sha,
		dirty,
		branch: deps.branch(),
		run,
		startedAt: started.toISOString(),
		endedAt: deps.now().toISOString(),
		node: process.version,
		os: `${platform()} ${release()} ${arch()}`,
		profile,
		themes,
		ok: !failed,
		steps,
		paths: {
			report: "report",
			evidence: "evidence",
			compare: "evidence/compare",
			measures: "evidence/measures.md",
			f1: "f1",
			logs: "logs",
		},
	};
	writeFileSync(
		join(out, "manifest.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
	deps.log(`${failed ? "failed" : "done"}: ${join(out, "manifest.json")}`);
	return failed ? 1 : 0;
}
