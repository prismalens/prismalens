// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
	checkArtifact,
	isUpstream,
	LIMIT,
	largest,
	pathModels,
} from "./check-artifact.mjs";
import { delta, summarize, verdict } from "./lib/budget-verdict.mjs";

const SCRIPT = fileURLToPath(new URL("./check-artifact.mjs", import.meta.url));
const MIGRATION =
	"node_modules/@prismalens/database/dist/prisma/sqlite/schema/20261007135949_investigation_kind_agent_mode/migration.sql";

test("the Scoop model of the standalone archive puts the deepest migration 212 of 220 characters deep", () => {
	const top = "prismalens-0.5.3-win32-x64";
	const models = pathModels(
		{ kind: "standalone", key: "win32-x64", version: "0.5.3", top },
		[`${top}/app/${MIGRATION}`, `${top}/bin/pl.cmd`],
	);
	const scoop = models.find((m) => m.model === "scoop");
	assert.equal(
		scoop.prefix,
		"C:\\Users\\uuuuuuuuuuuuuuuuuuuu\\scoop\\apps\\prismalens\\0.5.3\\_tmp\\",
	);
	assert.equal(scoop.prefix.length, 63);
	assert.equal(scoop.entry.length, 149);
	assert.equal(scoop.length, 212);
	const installer = models.find((m) => m.model === "installer");
	assert.equal(installer.entry, `app\\${MIGRATION.split("/").join("\\")}`);
	assert.equal(
		installer.length,
		installer.prefix.length + installer.entry.length,
	);
});

test("the compact nightly archive root fits the Windows path budget for Scoop", () => {
	const version = "0.5.6-nightly.20261121.27";
	const top = "pl";
	const models = pathModels(
		{ kind: "standalone", key: "win32-x64", version, top },
		[`${top}/app/${MIGRATION}`],
	);
	assert.deepEqual(
		models.map(({ model, length }) => [model, length]),
		[
			["installer", 211],
			["scoop", 216],
		],
	);
	assert.equal(
		models[1].prefix,
		"C:\\Users\\uuuuuuuuuuuuuuuuuuuu\\scoop\\apps\\prismalens-nightly\\0.5.6-nightly.20261121.27\\_tmp\\",
	);
});

test("a nightly archive's installer path over the limit still fails the gate", () => {
	const version = "0.5.6-nightly.20261121.27";
	const top = `prismalens-${version}-linux-x64`;
	const models = pathModels(
		{ kind: "standalone", key: "linux-x64", version, top },
		[`${top}/app/${"d/".repeat(75)}f.js`],
	);
	assert.deepEqual(
		models.map(({ model }) => model),
		["installer"],
	);
	const [installer] = models;
	assert.ok(installer.length > LIMIT, `installer ${installer.length}`);
});

test("an npm tarball named prismalens is also measured as the archive it becomes", () => {
	const models = pathModels(
		{ kind: "npm", name: "prismalens", version: "0.5.3", top: "package" },
		[`package/${MIGRATION}`],
	);
	assert.deepEqual(
		models.map((m) => m.model),
		["npm-global", "installer", "scoop"],
	);
	assert.equal(models[2].length, 212);
	const other = pathModels(
		{
			kind: "npm",
			name: "@prismalens/agent-adapters",
			version: "0.1.0",
			top: "package",
		},
		["package/dist/index.js"],
	);
	assert.deepEqual(
		other.map((m) => m.model),
		["npm-global"],
	);
	assert.ok(
		other[0].prefix.endsWith("\\node_modules\\@prismalens\\agent-adapters\\"),
	);
});

function fixture({
	deep = 10,
	licence = true,
	inlined = false,
	upstream = 0,
	own = 0,
	repeated = 0,
	blob = 0,
	packed = "",
	name = "fixture",
	texts = 0,
	sized = [],
	paths = [],
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), "check-artifact-"));
	const pkg = join(dir, "src", "package");
	const write = (rel, body) => {
		mkdirSync(dirname(join(pkg, rel)), { recursive: true });
		writeFileSync(join(pkg, rel), body);
	};
	write("package.json", JSON.stringify({ name, version: "1.0.0" }));
	for (let i = 0; i < texts; i++)
		write(`THIRD_PARTY_LICENSES/dep${i}/LICENSE`, "MIT");
	sized.forEach((size, i) => {
		write(`dist/sized${i}.js`, Buffer.alloc(size));
	});
	write(`${"d".repeat(deep)}/x.js`, "");
	for (const path of paths) write(path, "");
	write(
		"node_modules/dep/package.json",
		JSON.stringify({ name: "dep", version: "2.0.0" }),
	);
	if (licence) write("node_modules/dep/LICENSE", "MIT");
	if (inlined)
		write(
			"dist/adapters/bundled.json",
			JSON.stringify({ "a.mjs": { inlined: ["inl@1.0.0"] } }),
		);
	// Incompressible bytes, so growth shows in the archive's size.
	const noise = (n) => randomBytes(n);
	for (let i = 0; i < upstream; i++)
		write(`dist/adapters/up${i}.mjs`, noise(4000 + i));
	for (let i = 0; i < own; i++) write(`dist/own${i}.js`, noise(4000 + i));
	const payload = noise(4000);
	for (let i = 0; i < repeated; i++)
		write(`dist/adapters/same${i}.mjs`, payload);
	if (blob) write("dist/blob.js", noise(blob));
	if (packed) write("dist/adapters/words.mjs", packed);
	const src = join(dir, "src");
	const tarball = join(dir, "fixture-1.0.0.tgz");
	if (packed) {
		// As npm packs: gzip at level 9, tighter than the checker's own estimate.
		execFileSync("tar", ["-cf", "../fixture.tar", "package"], { cwd: src });
		const tar = readFileSync(join(dir, "fixture.tar"));
		writeFileSync(tarball, gzipSync(tar, { level: 9 }));
	} else
		execFileSync("tar", ["-czf", "../fixture-1.0.0.tgz", "package"], {
			cwd: src,
		});
	return { tarball, dir };
}

function run(tarball, budgets, dir, ...flags) {
	const file = join(dir, "budgets.json");
	writeFileSync(file, JSON.stringify(budgets));
	return spawnSync(
		process.execPath,
		[SCRIPT, tarball, "--budgets", file, ...flags],
		// A fixture's lines must not reach the CI job's summary.
		{ encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } },
	);
}

test("an artifact within its budget, its limit and its licences passes", () => {
	const { tarball, dir } = fixture();
	const r = run(tarball, { fixture: { bytes: 1e6, files: 10 } }, dir);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /npm-global \d+\/220 /);
});

test("a test fixture in our own built code fails; a dependency's own does not", () => {
	const { tarball, dir } = fixture({
		paths: [
			"dist/__fixtures__/a.js",
			"node_modules/@prismalens/host/dist/x/__fixtures__/b.js",
			"node_modules/dep/__fixtures__/c.js",
		],
	});
	const r = run(tarball, { fixture: { bytes: 1e6, files: 10 } }, dir);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.deepEqual(
		r.stdout.split("\n").filter((line) => line.startsWith("::error::")),
		[
			"::error::fixture-1.0.0.tgz: a test fixture is packed: package/dist/__fixtures__/a.js",
			"::error::fixture-1.0.0.tgz: a test fixture is packed: package/node_modules/@prismalens/host/dist/x/__fixtures__/b.js",
		],
	);
});

test("a missing budget key, a breach and a missing licence each fail", () => {
	const { tarball, dir } = fixture({ licence: false });
	let r = run(tarball, {}, dir);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /::error::.*no budget for fixture/);
	assert.match(r.stdout, /::error::.*no licence text: dep@2\.0\.0/);
	r = run(tarball, { fixture: { bytes: 1, files: 1 } }, dir);
	assert.match(r.stdout, /over the ceiling: fixture: \d+ bytes, ceiling 1,/);
	assert.match(r.stdout, /over the ceiling: fixture: 3 files, ceiling 1,/);
});

test("a package's own inlined dependency without a licence text fails", () => {
	const { tarball, dir } = fixture({ inlined: true });
	const r = run(tarball, { fixture: { bytes: 1e6, files: 10 } }, dir);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stdout, /no licence text: inl@1.0.0/);
});

test("a path one char over the limit fails", () => {
	// npm-global prefix for "fixture" plus "<d...>/x.js".
	const prefix =
		"C:\\Users\\uuuuuuuuuuuuuuuuuuuu\\AppData\\Roaming\\npm\\node_modules\\fixture\\"
			.length;
	const atLimit = LIMIT - prefix - "/x.js".length;
	let { tarball, dir } = fixture({ deep: atLimit });
	assert.equal(
		run(tarball, { fixture: { bytes: 1e6, files: 10 } }, dir).status,
		0,
	);
	({ tarball, dir } = fixture({ deep: atLimit + 1 }));
	const r = run(tarball, { fixture: { bytes: 1e6, files: 10 } }, dir);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /npm-global: 221 chars is over 220/);
});

test("a budget breach names the largest unpacked files, biggest first", () => {
	const root = mkdtempSync(join(tmpdir(), "pl-largest-"));
	writeFileSync(join(root, "small.js"), "a");
	writeFileSync(join(root, "big.js"), "a".repeat(100));
	writeFileSync(join(root, "mid.js"), "a".repeat(10));
	assert.deepEqual(largest(root, ["small.js", "big.js", "mid.js"], 2), [
		{ entry: "big.js", size: 100 },
		{ entry: "mid.js", size: 10 },
	]);
});

test("upstream agent packages are reported and never budgeted; the same growth in our own files fails", () => {
	const base = fixture();
	const budget = {
		fixture: { bytes: statSync(base.tarball).size + 2000, files: 5 },
	};
	assert.equal(run(base.tarball, budget, base.dir).status, 0);
	const up = fixture({ upstream: 6 });
	let r = run(up.tarball, budget, up.dir);
	assert.equal(r.status, 0, r.stdout);
	assert.match(
		r.stdout,
		/upstream agent packages \d+ bytes, 6 files, not budgeted/,
	);
	const own = fixture({ own: 6 });
	r = run(own.tarball, budget, own.dir);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /over the ceiling: fixture: \d+ bytes, ceiling \d+,/);
	assert.match(r.stdout, /over the ceiling: fixture: 10 files, ceiling 5,/);
});

test("repeated upstream payloads never hide our own growth past the byte budget", () => {
	const { tarball, dir } = fixture({ repeated: 10, blob: 20_000 });
	const r = run(tarball, { fixture: { bytes: 10_000, files: 10 } }, dir);
	assert.equal(r.status, 1, r.stdout);
	assert.match(
		r.stdout,
		/over the ceiling: fixture: \d+ bytes, ceiling 10000,/,
	);
	assert.doesNotMatch(r.stdout, /over the ceiling: fixture: \d+ files/);
});

test("our own bytes stay counted when the archive packs upstream tighter than the estimate", () => {
	// Two letters at random: level 9 packs them thousands of bytes tighter than level 6.
	const letters = [...randomBytes(400_000)].map((b) => "ab"[b & 1]).join("");
	const { tarball, dir } = fixture({ packed: letters });
	const r = run(tarball, { fixture: { bytes: 1, files: 10 } }, dir);
	assert.equal(r.status, 1, r.stdout);
	assert.match(
		r.stdout,
		/over the ceiling: fixture: [1-9]\d* bytes, ceiling 1,/,
	);
});

test("the licence texts packed for upstream packages are upstream; any other file is ours", () => {
	const upstream = [
		"package/node_modules/@prismalens/agent-adapters/THIRD_PARTY_LICENSES/@anthropic-ai/claude-agent-sdk/LICENSE.md",
		"prismalens-1.0.0-linux-x64/app/node_modules/@prismalens/agent-adapters/THIRD_PARTY_LICENSES/zod/LICENSE",
	];
	const ours = [
		"package/LICENSE",
		"package/THIRD_PARTY_LICENSES/zod/LICENSE",
		"package/dist/THIRD_PARTY_LICENSES/x.js",
		"package/node_modules/dep/THIRD_PARTY_LICENSES/x",
	];
	assert.deepEqual(
		[...upstream, ...ours].filter((e) => isUpstream(e, "prismalens")),
		upstream,
	);
});

test("root licence texts are upstream in the adapters tarball alone; another package's are its own", () => {
	const checked = (name) => {
		const { tarball, dir } = fixture({ name, texts: 3 });
		const r = run(tarball, { [name]: { bytes: 1e6, files: 4 } }, dir);
		return [r.status, /(\d+) files of our own/.exec(r.stdout)?.[1]];
	};
	assert.deepEqual(["fixture", "@prismalens/agent-adapters"].map(checked), [
		[1, "7"],
		[0, "4"],
	]);
});

// A fixture holds 4 files of its own; `texts` adds one more each, so `texts: 101` is 105 files.
const FILES = (n, ceiling, baseline, change) =>
	`fixture: ${n} files, ceiling ${ceiling}, baseline ${baseline} (${change} vs baseline)`;
const held = (files, baseline) => ({
	fixture: { bytes: 1e6, files, baseline: { bytes: 1e6, files: baseline } },
});
const lowerHint = (unit) =>
	`fixture ${unit} is below the baseline: lower it with \`node scripts/check-artifact.mjs <artifact> --write\``;

test("verdict: over past the ceiling by one, warn above the baseline up to the ceiling, ok at or below the baseline", () => {
	assert.deepEqual(
		[90, 100, 101, 120, 121].map((n) => verdict(n, 120, 100)),
		["ok", "ok", "warn", "warn", "over"],
	);
});

test("verdict: without a baseline the ceiling holds exactly, with no tolerance", () => {
	assert.deepEqual(
		[100, 101].map((n) => verdict(n, 100)),
		["ok", "over"],
	);
});

test("delta: signs the change and picks B, KB, MB, files or a share", () => {
	assert.deepEqual(
		[
			delta(100, 100, "bytes"),
			delta(1999, 1000, "bytes"),
			delta(1000, 2400, "bytes"),
			delta(3_500_000, 1_000_000, "bytes"),
			delta(95, 100, "files"),
			delta(0.21, 0.2, "share"),
		],
		[
			"+0 B vs baseline",
			"+999 B vs baseline",
			"-1.4 KB vs baseline",
			"+2.5 MB vs baseline",
			"-5 files vs baseline",
			"+0.01 vs baseline",
		],
	);
});

test("summarize: appends a list to GITHUB_STEP_SUMMARY, and nothing for no lines", () => {
	const file = join(mkdtempSync(join(tmpdir(), "pl-summary-")), "s.md");
	writeFileSync(file, "before\n");
	const was = process.env.GITHUB_STEP_SUMMARY;
	process.env.GITHUB_STEP_SUMMARY = file;
	try {
		summarize([]);
		summarize(["a", "b"]);
	} finally {
		process.env.GITHUB_STEP_SUMMARY = was ?? "";
	}
	assert.equal(readFileSync(file, "utf8"), "before\n- a\n- b\n");
});

test("checkArtifact: a count above its baseline and at its ceiling is a warning with the change, and no problem", () => {
	const { tarball } = fixture({ texts: 101 });
	const r = checkArtifact(tarball, held(105, 100));
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.warnings, [FILES(105, 105, 100, "+5 files")]);
	assert.equal(r.summary[1], FILES(105, 105, 100, "+5 files"));
});

test("checkArtifact: a count one over its ceiling is a problem and no warning", () => {
	const { tarball } = fixture({ texts: 101 });
	const r = checkArtifact(tarball, held(104, 100));
	assert.deepEqual(r.problems, [
		`over the ceiling: ${FILES(105, 104, 100, "+5 files")}`,
	]);
	assert.deepEqual(r.warnings, []);
});

test("checkArtifact: bytes above the baseline warn, and one over the ceiling fails", () => {
	const { tarball } = fixture();
	const size = statSync(tarball).size;
	const what = (ceiling) =>
		`fixture: ${size} bytes, ceiling ${ceiling}, baseline ${size - 1} (+1 B vs baseline)`;
	const budget = (bytes) => ({
		fixture: { bytes, files: 4, baseline: { bytes: size - 1, files: 4 } },
	});
	const warned = checkArtifact(tarball, budget(size));
	assert.deepEqual(warned.warnings, [what(size)]);
	assert.deepEqual(warned.problems, []);
	const over = checkArtifact(tarball, budget(size - 1));
	assert.deepEqual(over.problems, [`over the ceiling: ${what(size - 1)}`]);
	assert.deepEqual(over.warnings, []);
});

test("checkArtifact: below the baseline neither warns nor fails and says how to lower it", () => {
	const { tarball } = fixture();
	const r = checkArtifact(tarball, held(10, 10));
	assert.deepEqual([r.problems, r.warnings], [[], []]);
	assert.deepEqual(
		r.lines.filter((l) => l.includes("below the baseline")),
		[lowerHint("bytes"), lowerHint("files")],
	);
});

// Written out of size order, over the 4 files of every fixture and 96 small texts: 105 files in all.
const SIZED = [3000, 9000, 1000, 7000, 5000];
const BIGGEST_FIRST = [
	"  largest unpacked: 9000 bytes package/dist/sized1.js",
	"  largest unpacked: 7000 bytes package/dist/sized3.js",
	"  largest unpacked: 5000 bytes package/dist/sized4.js",
	"  largest unpacked: 3000 bytes package/dist/sized0.js",
	"  largest unpacked: 1000 bytes package/dist/sized2.js",
];

test("checkArtifact: the five largest unpacked files print above a baseline, biggest first, and none at it", () => {
	const { tarball } = fixture({ texts: 96, sized: SIZED });
	const largestLines = (budgets) =>
		checkArtifact(tarball, budgets).lines.filter((l) =>
			l.startsWith("  largest unpacked: "),
		);
	assert.deepEqual(largestLines(held(200, 100)), BIGGEST_FIRST);
	assert.deepEqual(largestLines(held(200, 105)), []);
});

test("CLI: above the baseline prints a ::warning:: line, exits 0 and writes both measures to the job summary", () => {
	const { tarball, dir } = fixture({ texts: 101 });
	const file = join(dir, "budgets.json");
	const summary = join(dir, "summary.md");
	writeFileSync(file, JSON.stringify(held(105, 100)));
	const r = spawnSync(process.execPath, [SCRIPT, tarball, "--budgets", file], {
		encoding: "utf8",
		env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const line = FILES(105, 105, 100, "+5 files");
	assert.ok(
		r.stdout.split("\n").includes(`::warning::fixture-1.0.0.tgz: ${line}`),
		r.stdout,
	);
	assert.doesNotMatch(r.stdout, /::error::/);
	const written = readFileSync(summary, "utf8").split("\n");
	const size = statSync(tarball).size;
	const under = delta(size, 1e6, "bytes");
	assert.deepEqual(written, [
		`- fixture: ${size} bytes, ceiling 1000000, baseline 1000000 (${under})`,
		`- ${line}`,
		"",
	]);
});

test("CLI: over the ceiling prints the ::error:: line and exits 1", () => {
	const { tarball, dir } = fixture({ texts: 101 });
	const r = run(tarball, held(104, 104), dir);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.ok(
		r.stdout
			.split("\n")
			.includes(
				`::error::fixture-1.0.0.tgz: over the ceiling: ${FILES(105, 104, 104, "+1 files")}`,
			),
		r.stdout,
	);
});

test("CLI: a baseline warning does not excuse a missing licence text", () => {
	const { tarball, dir } = fixture({ texts: 101, licence: false });
	const r = run(tarball, held(200, 100), dir);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(
		r.stdout,
		/::warning::fixture-1\.0\.0\.tgz: fixture: 104 files,/,
	);
	assert.match(
		r.stdout,
		/::error::fixture-1\.0\.0\.tgz: no licence text: dep@2\.0\.0/,
	);
});

test("CLI --write: lowers each baseline to the smaller measure and leaves the ceilings", () => {
	const { tarball, dir } = fixture();
	const r = run(tarball, held(10, 10), dir, "--write");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const size = statSync(tarball).size;
	assert.deepEqual(
		JSON.parse(readFileSync(join(dir, "budgets.json"), "utf8")),
		{
			fixture: {
				bytes: 1e6,
				files: 10,
				baseline: { bytes: size, files: 4 },
			},
		},
	);
	assert.ok(
		r.stdout.split("\n").includes("  lowered fixture files baseline: 10 -> 4"),
		r.stdout,
	);
});

test("CLI --write: never raises a baseline", () => {
	const { tarball, dir } = fixture();
	const budgets = {
		fixture: { bytes: 1e6, files: 10, baseline: { bytes: 1, files: 1 } },
	};
	const r = run(tarball, budgets, dir, "--write");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.deepEqual(
		JSON.parse(readFileSync(join(dir, "budgets.json"), "utf8")),
		budgets,
	);
});

const repo = (rel) =>
	readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

test("the linux-x64 ceilings are 12640 files and 102131731 bytes", () => {
	const { files, bytes } = JSON.parse(repo("scripts/artifact-budgets.json"))[
		"linux-x64"
	];
	assert.deepEqual({ files, bytes }, { files: 12640, bytes: 102131731 });
});

test("no budget step passes a PR or exact switch", () => {
	const switches = [
		"ci.yml",
		"build-standalone-cli.yml",
		"build-desktop-app.yml",
		"registry-guard.yml",
	].flatMap(
		(f) =>
			repo(`.github/workflows/${f}`).match(/PR_BUDGET|--exact|--pr\b/g) ?? [],
	);
	assert.deepEqual(switches, []);
});

test("CLI: an entry with no byte ceiling fails instead of passing unlimited", () => {
	const { tarball, dir } = fixture();
	const r = run(tarball, { fixture: { files: 10 } }, dir);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(
		r.stdout,
		/::error::fixture-1\.0\.0\.tgz: over the ceiling: fixture: \d+ bytes, ceiling undefined,/,
	);
});

test("CLI --budgets: the lowering command names that budget file", () => {
	const { tarball, dir } = fixture();
	const r = run(tarball, held(10, 10), dir);
	const file = join(dir, "budgets.json");
	assert.ok(
		r.stdout
			.split("\n")
			.includes(
				`  fixture files is below the baseline: lower it with \`node scripts/check-artifact.mjs <artifact> --budgets "${file}" --write\``,
			),
		r.stdout,
	);
});
