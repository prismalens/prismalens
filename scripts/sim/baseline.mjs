// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim baseline` (LOOK2-0a): today's sim walk as one repeatable run, stamped with the
// commit it ran on. On a sim of its own: up with every condition (a freshly packed tarball),
// the conditions report, the judge evidence, the F1 journeys, then down. manifest.json
// records each step, the artifact's verified build and what each step was checked to write.
//   pnpm sim baseline [--out <dir>] [--profile all] [--themes dark,light]
//                     [--skip-judge] [--skip-f1] [--allow-dirty]
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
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
/** The sim this command owns; short, since the packed install nests deep under it. */
const OWN_SIM = join(ROOT, ".sim-bl");

/**
 * @typedef {{ name: string, args: string[], exit: number, ms: number, log: string, skipped?: boolean, diagnostic?: boolean }} Step
 * @typedef {{ sha: () => string, dirty: () => boolean, branch: () => string, now: () => Date, simDir: string, run: (args: string[], log: string, env: Record<string, string>) => Promise<number>, log: (m: string) => void }} Deps
 */

const git = (/** @type {string[]} */ args) =>
	execFileSync("git", args, {
		cwd: ROOT,
		encoding: "utf8",
		windowsHide: true,
	}).trim();

/** Runs `node sim.mjs <args>` with its output teed into `log`; resolves its exit code. */
function runSim(
	/** @type {string[]} */ args,
	/** @type {string} */ log,
	/** @type {Record<string, string>} */ env,
) {
	return new Promise((done) => {
		const file = createWriteStream(log);
		const child = spawn(process.execPath, [SIM_JS, ...args], {
			cwd: ROOT,
			env: { ...process.env, ...env },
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

/** @type {Deps} */
export const defaultDeps = {
	sha: () => git(["rev-parse", "HEAD"]),
	dirty: () => git(["status", "--porcelain"]).length > 0,
	branch: () => git(["rev-parse", "--abbrev-ref", "HEAD"]),
	now: () => new Date(),
	simDir: OWN_SIM,
	run: runSim,
	log: (m) => console.log(`[baseline] ${m}`),
};

/** @param {string[]} argv @param {string} name */
const opt = (argv, name) => {
	const i = argv.indexOf(name);
	return i > -1 ? argv[i + 1] : undefined;
};

const readJson = (/** @type {string} */ f) =>
	existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;

const digest = (/** @type {string} */ f) =>
	existsSync(f)
		? createHash("sha256").update(readFileSync(f)).digest("hex")
		: null;

/**
 * The packed artifact the sim installed: its `build` stamp (pack-cli.mjs writes the short
 * commit) checked against `sha`, and the tarball's digest.
 */
export function artifactOf(
	/** @type {string} */ simDir,
	/** @type {string} */ sha,
) {
	const pkg = readJson(
		join(simDir, "prefix", "node_modules", "prismalens", "package.json"),
	);
	// The tarball this sim installed, as its launcher logged it (scripts/pl-up-e2e.mjs).
	const appLog = join(simDir, "logs", "app.log");
	const tgz = existsSync(appLog)
		? (readFileSync(appLog, "utf8").match(
				/\[pl-up-e2e\] installing (.+?\.tgz) into/,
			)?.[1] ?? null)
		: null;
	const build = pkg?.build ?? null;
	return {
		version: pkg?.version ?? null,
		build,
		tarball: tgz,
		sha256: tgz ? digest(tgz) : null,
		verified:
			typeof build === "string" && build.length >= 7 && sha.startsWith(build),
	};
}

/** What the up step left: the sheet's stage rows that failed. */
export function stagesOf(
	/** @type {{ rows?: { id: string, ok: boolean }[] } | null} */ sheet,
) {
	const rows = sheet?.rows ?? [];
	return {
		staged: rows.length,
		failed: rows.filter((r) => !r.ok).map((r) => r.id),
	};
}

/** The files judge-evidence must have written for its evidence to count. */
export function evidenceOf(/** @type {string} */ dir) {
	const compare = join(dir, "compare");
	return {
		playwrightReport: existsSync(join(dir, "playwright.json")),
		measures: existsSync(join(dir, "measures.md")),
		checks: existsSync(join(dir, "checks.md")),
		compareImages: existsSync(compare)
			? readdirSync(compare).filter((f) => f.endsWith(".png")).length
			: 0,
		frontendBuild: existsSync(join(dir, FRONTEND_BUILD))
			? readFileSync(join(dir, FRONTEND_BUILD), "utf8").trim()
			: null,
	};
}

/** judge-evidence writes the digest of the build its matrix shot here. */
const FRONTEND_BUILD = "frontend-build.sha256";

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
	if (existsSync(join(deps.simDir, "state.json"))) {
		console.error(
			`[baseline] ${deps.simDir} holds a sim already (another baseline?); take it down with PRISMALENS_SIM_DIR=${deps.simDir} pnpm sim down`,
		);
		return 2;
	}
	const started = deps.now();
	const profile = opt(argv, "--profile") ?? "all";
	const themes = opt(argv, "--themes") ?? "dark,light";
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
	// Every step reads and writes this sim only; the commit stamps F1 too.
	const env = { PRISMALENS_SIM_DIR: deps.simDir, PRISMALENS_STAMP_COMMIT: sha };

	/** @type {Step[]} */
	const steps = [];
	const step = async (
		/** @type {string} */ name,
		/** @type {string[]} */ args,
		/** @type {{ skip?: boolean, diagnostic?: boolean }} */ o = {},
	) => {
		const log = join(out, "logs", `${name}.log`);
		const base = {
			name,
			args,
			log: relative(out, log),
			...(o.diagnostic ? { diagnostic: true } : {}),
		};
		if (o.skip) {
			steps.push({ ...base, exit: 0, ms: 0, skipped: true });
			return 0;
		}
		deps.log(`${name}: node scripts/sim/sim.mjs ${args.join(" ")}`);
		const t = Date.now();
		const exit = await deps.run(args, log, env).catch((e) => {
			deps.log(`${name} threw: ${e instanceof Error ? e.message : String(e)}`);
			return 1;
		});
		steps.push({ ...base, exit, ms: Date.now() - t });
		return exit;
	};

	const f1 = !has("--skip-f1");
	const judge = !has("--skip-judge");
	/** @type {string | null} */
	let run = null;
	/** @type {ReturnType<typeof artifactOf> | null} */
	let artifact = null;
	/** @type {ReturnType<typeof stagesOf> | null} */
	let stages = null;
	let upOk = false;
	try {
		// --rebuild: a packed sim otherwise reuses whatever tarball an earlier commit left.
		upOk = (await step("up", ["up", "--profile", profile, "--rebuild"])) === 0;
		run = readJson(join(deps.simDir, "state.json"))?.run ?? null;
		artifact = artifactOf(deps.simDir, sha);
		stages = stagesOf(readJson(join(deps.simDir, "sheet.json")));
		// Diagnostic: it fails on any untested condition, which is today's state, not this run's.
		await step(
			"report",
			[
				"report",
				"--stamps",
				join(deps.simDir, "stamps", run ?? "none"),
				"--out",
				join(out, "report"),
			],
			{ skip: !upOk, diagnostic: true },
		);
		await step(
			"judge-evidence",
			[
				"judge-evidence",
				"--out",
				join(out, "evidence"),
				"--themes",
				themes,
				...(upOk ? ["--checks-sim", deps.simDir] : []),
			],
			{ skip: !judge },
		);
		await step("f1", ["f1", "--case", "all", "--out", join(out, "f1")], {
			skip: !f1 || !upOk,
		});
	} finally {
		// The sim's own record (sheet, stamps, logs) outlives it, beside the evidence.
		for (const part of ["sheet.json", "sheet.md", "stamps", "logs"]) {
			const from = join(deps.simDir, part);
			if (existsSync(from))
				cpSync(from, join(out, "sim", part), { recursive: true });
		}
		await step("down", ["down"]);
	}
	const evidence = judge ? evidenceOf(join(out, "evidence")) : null;
	// One entry per case, null where no stamp was written (skipped, or the sim never came up).
	const f1Stamps = ["h", "f"].map((c) =>
		readJson(join(out, "f1", `f1-${c}.json`)),
	);
	/** @type {string[]} */
	const problems = [];
	for (const s of steps)
		if (!s.skipped && !s.diagnostic && s.exit !== 0)
			problems.push(`${s.name} exited ${s.exit}`);
	if (!upOk)
		problems.push("the sim did not come up, so the walk and F1 did not run");
	if (upOk && !artifact?.verified)
		problems.push(
			`the installed build is ${artifact?.build ?? "unknown"}, not ${sha.slice(0, 7)}`,
		);
	if (stages?.failed.length)
		problems.push(`stages failed: ${stages.failed.join(", ")}`);
	if (evidence) {
		if (!evidence.playwrightReport)
			problems.push("no Playwright report from the matrix");
		if (!evidence.measures) problems.push("no measures.md");
		if (!evidence.checks) problems.push("no checks.md");
		if (!evidence.compareImages) problems.push("no comparison images");
	}
	if (f1 && upOk)
		for (const [i, s] of f1Stamps.entries())
			if (!s) problems.push(`no F1-${i ? "F" : "H"} stamp`);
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
		ok: problems.length === 0,
		complete: steps.every((s) => !s.skipped),
		problems,
		artifact,
		stages,
		evidence,
		f1: f1Stamps.map((s) =>
			s ? { case: s.case, result: s.result, cause: s.cause ?? null } : null,
		),
		steps,
		paths: {
			sim: "sim",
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
	deps.log(
		`${manifest.ok ? "ok" : `not ok: ${problems.join("; ")}`}; ${join(out, "manifest.json")}`,
	);
	return manifest.ok ? 0 : 1;
}
