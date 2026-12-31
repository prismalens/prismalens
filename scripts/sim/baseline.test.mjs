// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { artifactOf, evidenceOf, main, stagesOf } from "./baseline.mjs";

const SHA = "abc1234deadbeef";
const BUILD = "abc1234";
const AT = "2026-12-04T15:00:00.000Z";
const BRANCH = "t3/look2-0a-rig";

function writeInstalled(simDir, build = BUILD, version = "0.5.9") {
	const dir = join(simDir, "prefix", "node_modules", "prismalens");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ version, build }));
}

function writeSimSide(
	simDir,
	{ sheetOk = true, withState = true, withArtifacts = true } = {},
) {
	if (withState) {
		writeFileSync(
			join(simDir, "state.json"),
			JSON.stringify({
				run: "r1",
				url: "http://127.0.0.1:4010",
				workspace: "D:/ws",
			}),
		);
	}
	writeFileSync(
		join(simDir, "sheet.json"),
		JSON.stringify({
			rows: [
				{ id: "a", ok: true },
				{ id: "b", ok: sheetOk },
			],
		}),
	);
	if (withArtifacts) {
		mkdirSync(join(simDir, "stamps", "r1"), { recursive: true });
		writeFileSync(join(simDir, "stamps", "r1", "mark.json"), '{"v":1}\n');
		mkdirSync(join(simDir, "logs"), { recursive: true });
		writeFileSync(join(simDir, "logs", "demo.log"), "hello-log\n");
	}
}

function writeEvidence(out, omit) {
	const ev = join(out, "evidence");
	mkdirSync(join(ev, "compare"), { recursive: true });
	if (omit !== "playwright.json")
		writeFileSync(join(ev, "playwright.json"), "{}\n");
	if (omit !== "measures.md") writeFileSync(join(ev, "measures.md"), "# m\n");
	if (omit !== "checks.md") writeFileSync(join(ev, "checks.md"), "# c\n");
	if (omit !== "png") writeFileSync(join(ev, "compare", "one.png"), "png");
}

function writeF1(out, omit) {
	const dir = join(out, "f1");
	mkdirSync(dir, { recursive: true });
	if (omit !== "h") {
		writeFileSync(
			join(dir, "f1-h.json"),
			JSON.stringify({ case: "F1-H", result: "pass" }),
		);
	}
	if (omit !== "f") {
		writeFileSync(
			join(dir, "f1-f.json"),
			JSON.stringify({
				case: "F1-F",
				result: "skipped",
				cause: "F1-F: L3",
			}),
		);
	}
}

function simEnv(simDir) {
	return {
		PRISMALENS_SIM_DIR: simDir,
		PRISMALENS_STAMP_COMMIT: SHA,
	};
}

async function runBaseline(t, opt = {}) {
	const root = mkdtempSync(join(tmpdir(), "sim-baseline-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const simDir = join(root, "sim");
	const out = join(root, "out");
	mkdirSync(simDir);
	if (opt.seedOut !== undefined) {
		mkdirSync(out);
		writeFileSync(join(out, "old.txt"), opt.seedOut);
	}
	if (opt.stateBefore) {
		writeFileSync(join(simDir, "state.json"), '{"run":"old"}\n');
	}
	const calls = [];
	const exits = opt.exits ?? {};
	const throwOn = opt.throwOn ?? null;
	const code = await main(["--out", out, ...(opt.argv ?? [])], {
		sha: () => SHA,
		dirty: () => opt.dirty === true,
		branch: () => BRANCH,
		now: () => new Date(AT),
		simDir,
		log: () => {},
		run: async (args, logPath, env) => {
			calls.push({ args: [...args], logPath, env });
			const name = args[0];
			if (name === "up") {
				writeInstalled(simDir, opt.build ?? BUILD);
				writeSimSide(simDir, {
					sheetOk: opt.sheetOk !== false,
					withState: opt.withState !== false,
					withArtifacts: opt.withArtifacts !== false,
				});
				if (throwOn === "up") throw new Error("up exploded");
			}
			if (name === "judge-evidence") writeEvidence(out, opt.omitEvidence);
			if (name === "f1") {
				writeF1(out, opt.omitF1);
				if (throwOn === "f1") throw new Error("f1 exploded");
			}
			if (throwOn === name && name !== "up" && name !== "f1") {
				throw new Error(`${name} exploded`);
			}
			return exits[name] ?? 0;
		},
	});
	const manifestPath = join(out, "manifest.json");
	const manifest = existsSync(manifestPath)
		? JSON.parse(readFileSync(manifestPath, "utf8"))
		: null;
	return { code, calls, simDir, out, manifest };
}

function stepBody(step) {
	const { ms, ...body } = step;
	return { ...body, log: body.log.replaceAll("\\", "/") };
}

test("stagesOf(null) is zero staged and no failures, and a sheet counts every row and lists the ids that are not ok", () => {
	assert.deepEqual(stagesOf(null), { staged: 0, failed: [] });
	assert.deepEqual(
		stagesOf({
			rows: [
				{ id: "a", ok: true },
				{ id: "b", ok: false },
			],
		}),
		{ staged: 2, failed: ["b"] },
	);
});

test("artifactOf verifies only a string build of at least 7 characters that sha starts with, and version and build are null when package.json is missing", (t) => {
	const root = mkdtempSync(join(tmpdir(), "sim-artifact-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	assert.deepEqual(artifactOf(root, "abcdefg000"), {
		version: null,
		build: null,
		tarball: null,
		sha256: null,
		verified: false,
	});

	writeInstalled(root, "abcdefg", "0.5.9");
	assert.deepEqual(artifactOf(root, "abcdefg000"), {
		version: "0.5.9",
		build: "abcdefg",
		tarball: null,
		sha256: null,
		verified: true,
	});

	writeInstalled(root, "abcdef", "0.5.9");
	assert.deepEqual(artifactOf(root, "abcdefZZZ"), {
		version: "0.5.9",
		build: "abcdef",
		tarball: null,
		sha256: null,
		verified: false,
	});

	writeInstalled(root, "abcdefg", "0.5.9");
	assert.deepEqual(artifactOf(root, "XXXabcdefg"), {
		version: "0.5.9",
		build: "abcdefg",
		tarball: null,
		sha256: null,
		verified: false,
	});

	writeInstalled(root, "abcdefgEXTRA", "0.5.9");
	assert.equal(artifactOf(root, "abcdefg").verified, false);

	writeInstalled(root, 1234567, "1.2.3");
	const numbered = artifactOf(root, "1234567zzz");
	assert.equal(numbered.verified, false);
	assert.equal(numbered.version, "1.2.3");
	assert.equal(numbered.build, 1234567);
});

test("evidenceOf is false and zero with no files, and true with playwright.json, measures.md, checks.md and a count of compare pngs", (t) => {
	const root = mkdtempSync(join(tmpdir(), "sim-evidence-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const empty = join(root, "empty");
	const full = join(root, "full");
	mkdirSync(empty);
	mkdirSync(join(full, "compare"), { recursive: true });
	writeFileSync(join(full, "playwright.json"), "{}\n");
	writeFileSync(join(full, "measures.md"), "# m\n");
	writeFileSync(join(full, "checks.md"), "# c\n");
	writeFileSync(join(full, "compare", "a.png"), "a");
	writeFileSync(join(full, "compare", "b.png"), "b");
	writeFileSync(join(full, "compare", "notes.txt"), "no");
	assert.deepEqual(evidenceOf(empty), {
		playwrightReport: false,
		measures: false,
		checks: false,
		compareImages: 0,
		frontendBuild: null,
	});
	assert.deepEqual(evidenceOf(full), {
		playwrightReport: true,
		measures: true,
		checks: true,
		compareImages: 2,
		frontendBuild: null,
	});
});

test("main returns 2, calls nothing and writes no manifest when the tree is dirty and --allow-dirty is absent", async (t) => {
	const run = await runBaseline(t, { dirty: true });
	assert.equal(run.calls.length, 0);
	assert.equal(run.code, 2);
	assert.equal(run.manifest, null);
});

test("main returns 0 and records dirty true when --allow-dirty is passed for a dirty tree", async (t) => {
	const run = await runBaseline(t, {
		dirty: true,
		argv: ["--allow-dirty"],
	});
	assert.equal(run.code, 0);
	assert.equal(run.manifest.dirty, true);
	assert.equal(run.manifest.ok, true);
	assert.deepEqual(run.calls[0].args, ["up", "--profile", "all", "--rebuild"]);
});

test("main returns 2, calls nothing and writes no manifest when simDir state.json already exists", async (t) => {
	const run = await runBaseline(t, { stateBefore: true });
	assert.equal(run.calls.length, 0);
	assert.equal(run.code, 2);
	assert.equal(run.manifest, null);
});

test("main returns 2, calls nothing and writes no manifest when --out exists and is not empty", async (t) => {
	const run = await runBaseline(t, { seedOut: "keep\n" });
	assert.equal(run.calls.length, 0);
	assert.equal(run.code, 2);
	assert.equal(run.manifest, null);
	assert.equal(readFileSync(join(run.out, "old.txt"), "utf8"), "keep\n");
});

test("main on a clean tree runs up, report, judge-evidence, f1 and down with the sim dir and commit in the environment, logs each step, writes an ok manifest for profile all and themes dark,light, and copies sheet, stamps and logs into out/sim", async (t) => {
	const run = await runBaseline(t);
	const { simDir, out, manifest, calls } = run;
	const up = ["up", "--profile", "all", "--rebuild"];
	const report = [
		"report",
		"--stamps",
		join(simDir, "stamps", "r1"),
		"--out",
		join(out, "report"),
	];
	const judge = [
		"judge-evidence",
		"--out",
		join(out, "evidence"),
		"--themes",
		"dark,light",
		"--checks-sim",
		simDir,
	];
	const f1 = ["f1", "--case", "all", "--out", join(out, "f1")];
	const down = ["down"];
	assert.equal(run.code, 0);
	assert.deepEqual(
		calls.map((call) => call.args),
		[up, report, judge, f1, down],
	);
	assert.deepEqual(
		calls.map((call) => call.logPath),
		["up", "report", "judge-evidence", "f1", "down"].map((name) =>
			join(out, "logs", `${name}.log`),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.env),
		[
			simEnv(simDir),
			simEnv(simDir),
			simEnv(simDir),
			simEnv(simDir),
			simEnv(simDir),
		],
	);
	const { steps, ...rest } = manifest;
	assert.deepEqual(rest, {
		version: 1,
		sha: SHA,
		dirty: false,
		branch: BRANCH,
		run: "r1",
		startedAt: AT,
		endedAt: AT,
		node: process.version,
		os: `${platform()} ${release()} ${arch()}`,
		profile: "all",
		themes: "dark,light",
		ok: true,
		complete: true,
		problems: [],
		artifact: {
			version: "0.5.9",
			build: BUILD,
			tarball: null,
			sha256: null,
			verified: true,
		},
		stages: { staged: 2, failed: [] },
		evidence: {
			playwrightReport: true,
			measures: true,
			checks: true,
			compareImages: 1,
			frontendBuild: null,
		},
		f1: [
			{ case: "F1-H", result: "pass", cause: null },
			{ case: "F1-F", result: "skipped", cause: "F1-F: L3" },
		],
		paths: {
			sim: "sim",
			report: "report",
			evidence: "evidence",
			compare: "evidence/compare",
			measures: "evidence/measures.md",
			f1: "f1",
			logs: "logs",
		},
	});
	assert.deepEqual(
		steps.map((step) => Number.isFinite(step.ms)),
		[true, true, true, true, true],
	);
	assert.deepEqual(steps.map(stepBody), [
		{ name: "up", args: up, exit: 0, log: "logs/up.log" },
		{
			name: "report",
			args: report,
			exit: 0,
			log: "logs/report.log",
			diagnostic: true,
		},
		{
			name: "judge-evidence",
			args: judge,
			exit: 0,
			log: "logs/judge-evidence.log",
		},
		{ name: "f1", args: f1, exit: 0, log: "logs/f1.log" },
		{ name: "down", args: down, exit: 0, log: "logs/down.log" },
	]);
	assert.equal(
		readFileSync(join(out, "sim", "sheet.json"), "utf8"),
		readFileSync(join(simDir, "sheet.json"), "utf8"),
	);
	assert.equal(
		readFileSync(join(out, "sim", "stamps", "r1", "mark.json"), "utf8"),
		readFileSync(join(simDir, "stamps", "r1", "mark.json"), "utf8"),
	);
	assert.equal(
		readFileSync(join(out, "sim", "logs", "demo.log"), "utf8"),
		readFileSync(join(simDir, "logs", "demo.log"), "utf8"),
	);
});

test("main passes --profile and --themes through to up and judge-evidence and records them on the manifest", async (t) => {
	const run = await runBaseline(t, {
		argv: ["--profile", "api", "--themes", "dark"],
	});
	assert.equal(run.code, 0);
	assert.deepEqual(run.calls[0].args, ["up", "--profile", "api", "--rebuild"]);
	assert.deepEqual(run.calls[2].args, [
		"judge-evidence",
		"--out",
		join(run.out, "evidence"),
		"--themes",
		"dark",
		"--checks-sim",
		run.simDir,
	]);
	assert.equal(run.manifest.profile, "api");
	assert.equal(run.manifest.themes, "dark");
});

test("main --skip-judge skips judge-evidence and --skip-f1 skips f1, marks those steps skipped with exit 0, sets evidence null and complete false, and still returns 0", async (t) => {
	const run = await runBaseline(t, {
		argv: ["--skip-judge", "--skip-f1"],
	});
	assert.equal(run.code, 0);
	assert.deepEqual(
		run.calls.map((call) => call.args[0]),
		["up", "report", "down"],
	);
	assert.equal(run.manifest.ok, true);
	assert.equal(run.manifest.complete, false);
	assert.deepEqual(run.manifest.problems, []);
	assert.equal(run.manifest.evidence, null);
	assert.deepEqual(run.manifest.steps.map(stepBody), [
		{
			name: "up",
			args: ["up", "--profile", "all", "--rebuild"],
			exit: 0,
			log: "logs/up.log",
		},
		{
			name: "report",
			args: [
				"report",
				"--stamps",
				join(run.simDir, "stamps", "r1"),
				"--out",
				join(run.out, "report"),
			],
			exit: 0,
			log: "logs/report.log",
			diagnostic: true,
		},
		{
			name: "judge-evidence",
			args: [
				"judge-evidence",
				"--out",
				join(run.out, "evidence"),
				"--themes",
				"dark,light",
				"--checks-sim",
				run.simDir,
			],
			exit: 0,
			log: "logs/judge-evidence.log",
			skipped: true,
		},
		{
			name: "f1",
			args: ["f1", "--case", "all", "--out", join(run.out, "f1")],
			exit: 0,
			log: "logs/f1.log",
			skipped: true,
		},
		{ name: "down", args: ["down"], exit: 0, log: "logs/down.log" },
	]);
});

test("main records null for each missing f1 stamp when up fails before f1 and when --skip-f1 skips f1", async (t) => {
	const upFailed = await runBaseline(t, { exits: { up: 1 } });
	assert.deepEqual(upFailed.manifest.f1, [null, null]);
	const skipped = await runBaseline(t, { argv: ["--skip-f1"] });
	assert.equal(skipped.code, 0);
	assert.deepEqual(skipped.manifest.f1, [null, null]);
});

test("main skips report and f1 when up exits non-zero, runs judge-evidence without --checks-sim, runs down, marks the run incomplete and returns 1", async (t) => {
	const run = await runBaseline(t, { exits: { up: 1 } });
	assert.deepEqual(
		run.calls.map((call) => call.args[0]),
		["up", "judge-evidence", "down"],
	);
	assert.deepEqual(run.calls[1].args, [
		"judge-evidence",
		"--out",
		join(run.out, "evidence"),
		"--themes",
		"dark,light",
	]);
	assert.equal(run.calls[1].args.includes("--checks-sim"), false);
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	assert.equal(run.manifest.complete, false);
	// A non-zero up is both "a step exited non-zero" and "up failed".
	assert.equal(run.manifest.problems.length, 2);
	assert.equal(run.manifest.steps[0].name, "up");
	assert.equal(run.manifest.steps[0].exit, 1);
	assert.equal(run.manifest.steps[1].name, "report");
	assert.equal(run.manifest.steps[1].skipped, true);
	assert.equal(run.manifest.steps[1].exit, 0);
	assert.equal(run.manifest.steps[1].diagnostic, true);
	assert.equal(run.manifest.steps[3].name, "f1");
	assert.equal(run.manifest.steps[3].skipped, true);
	assert.equal(run.manifest.steps[3].exit, 0);
	assert.equal(run.manifest.steps[4].name, "down");
	assert.equal(run.manifest.steps[4].exit, 0);
});

test("main records a thrown up as exit 1, skips report and f1, runs judge-evidence without --checks-sim and still runs down", async (t) => {
	const run = await runBaseline(t, { throwOn: "up" });
	assert.deepEqual(
		run.calls.map((call) => call.args[0]),
		["up", "judge-evidence", "down"],
	);
	assert.equal(run.calls[1].args.includes("--checks-sim"), false);
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	// A thrown up is recorded as exit 1, so both up causes are entries.
	assert.equal(run.manifest.problems.length, 2);
	assert.equal(run.manifest.steps[0].name, "up");
	assert.equal(run.manifest.steps[0].exit, 1);
	assert.equal(run.manifest.steps[1].skipped, true);
	assert.equal(run.manifest.steps[1].exit, 0);
	assert.equal(run.manifest.steps[3].skipped, true);
	assert.equal(run.manifest.steps[4].name, "down");
	assert.equal(run.manifest.steps[4].exit, 0);
});

test("main records a thrown f1 as exit 1 and still runs down", async (t) => {
	const run = await runBaseline(t, { throwOn: "f1" });
	assert.deepEqual(
		run.calls.map((call) => call.args[0]),
		["up", "report", "judge-evidence", "f1", "down"],
	);
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	assert.equal(run.manifest.problems.length, 1);
	assert.equal(run.manifest.steps[3].name, "f1");
	assert.equal(run.manifest.steps[3].exit, 1);
	assert.equal(run.manifest.steps[4].name, "down");
	assert.equal(run.manifest.steps[4].exit, 0);
});

test("main records report as diagnostic, and a non-zero or thrown report does not fail the run", async (t) => {
	const exited = await runBaseline(t, { exits: { report: 1 } });
	assert.equal(exited.code, 0);
	assert.equal(exited.manifest.ok, true);
	assert.deepEqual(exited.manifest.problems, []);
	assert.equal(exited.manifest.steps[1].name, "report");
	assert.equal(exited.manifest.steps[1].exit, 1);
	assert.equal(exited.manifest.steps[1].diagnostic, true);

	const thrown = await runBaseline(t, { throwOn: "report" });
	assert.equal(thrown.code, 0);
	assert.equal(thrown.manifest.ok, true);
	assert.deepEqual(thrown.manifest.problems, []);
	assert.equal(thrown.manifest.steps[1].name, "report");
	assert.equal(thrown.manifest.steps[1].exit, 1);
	assert.equal(thrown.manifest.steps[1].diagnostic, true);
	assert.equal(thrown.calls.at(-1).args[0], "down");
});

test("main returns 1 and ok false when down exits non-zero", async (t) => {
	const run = await runBaseline(t, { exits: { down: 1 } });
	assert.equal(run.calls.at(-1).args[0], "down");
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	assert.equal(run.manifest.problems.length, 1);
	assert.equal(run.manifest.steps[4].name, "down");
	assert.equal(run.manifest.steps[4].exit, 1);
});

test("main returns 1 and ok false when the installed build is not a prefix of sha, including a build shorter than 7 characters", async (t) => {
	const mismatched = await runBaseline(t, { build: "zzzzzzz" });
	assert.equal(mismatched.code, 1);
	assert.equal(mismatched.manifest.ok, false);
	assert.equal(mismatched.manifest.problems.length, 1);
	assert.equal(mismatched.manifest.artifact.verified, false);
	assert.equal(mismatched.manifest.artifact.build, "zzzzzzz");

	const short = await runBaseline(t, { build: "abc123" });
	assert.equal(short.code, 1);
	assert.equal(short.manifest.ok, false);
	assert.equal(short.manifest.problems.length, 1);
	assert.equal(short.manifest.artifact.verified, false);
	assert.equal(short.manifest.artifact.build, "abc123");
	assert.equal(short.manifest.artifact.version, "0.5.9");
});

test("main returns 1 and ok false when a sheet row is not ok, and stages lists that id", async (t) => {
	const run = await runBaseline(t, { sheetOk: false });
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	assert.equal(run.manifest.problems.length, 1);
	assert.deepEqual(run.manifest.stages, { staged: 2, failed: ["b"] });
});

test("main returns 1 and ok false when judge-evidence ran and playwright.json, measures.md, checks.md or a compare png is missing", async (t) => {
	const missing = async (omit) => {
		const run = await runBaseline(t, { omitEvidence: omit });
		return {
			code: run.code,
			ok: run.manifest.ok,
			problems: run.manifest.problems.length,
		};
	};
	assert.deepEqual(await missing("playwright.json"), {
		code: 1,
		ok: false,
		problems: 1,
	});
	assert.deepEqual(await missing("measures.md"), {
		code: 1,
		ok: false,
		problems: 1,
	});
	assert.deepEqual(await missing("checks.md"), {
		code: 1,
		ok: false,
		problems: 1,
	});
	assert.deepEqual(await missing("png"), {
		code: 1,
		ok: false,
		problems: 1,
	});
});

test("main returns 1 and ok false when f1 ran and f1-h.json or f1-f.json is missing, with null for the missing stamp", async (t) => {
	const missingH = await runBaseline(t, { omitF1: "h" });
	assert.equal(missingH.code, 1);
	assert.equal(missingH.manifest.ok, false);
	assert.equal(missingH.manifest.problems.length, 1);
	assert.deepEqual(missingH.manifest.f1, [
		null,
		{ case: "F1-F", result: "skipped", cause: "F1-F: L3" },
	]);

	const missingF = await runBaseline(t, { omitF1: "f" });
	assert.equal(missingF.code, 1);
	assert.equal(missingF.manifest.ok, false);
	assert.equal(missingF.manifest.problems.length, 1);
	assert.deepEqual(missingF.manifest.f1, [
		{ case: "F1-H", result: "pass", cause: null },
		null,
	]);
});

test("main lists one problem per cause when the build is unverified and a sheet row failed", async (t) => {
	const run = await runBaseline(t, { build: "zzzzzzz", sheetOk: false });
	assert.equal(run.code, 1);
	assert.equal(run.manifest.ok, false);
	assert.equal(run.manifest.problems.length, 2);
	assert.equal(run.manifest.artifact.verified, false);
	assert.deepEqual(run.manifest.stages.failed, ["b"]);
});

test("main points report at stamps/none when up leaves no run in state.json", async (t) => {
	const run = await runBaseline(t, { withState: false });
	assert.equal(run.code, 0);
	const report = run.calls.find((call) => call.args[0] === "report");
	assert.deepEqual(report.args, [
		"report",
		"--stamps",
		join(run.simDir, "stamps", "none"),
		"--out",
		join(run.out, "report"),
	]);
});
