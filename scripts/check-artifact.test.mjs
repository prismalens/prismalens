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
	const file = join(dir, "sizes.json");
	writeFileSync(file, JSON.stringify(budgets));
	return spawnSync(
		process.execPath,
		[SCRIPT, tarball, "--sizes", file, ...flags],
		// A fixture's lines must not reach the CI job's summary.
		{ encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } },
	);
}

test("an artifact within its path limit and with its licences passes", () => {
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

test("a missing reference and a missing licence each fail", () => {
	const { tarball, dir } = fixture({ licence: false });
	const r = run(tarball, {}, dir);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /::error::.*no reference bytes for fixture/);
	assert.match(r.stdout, /::error::.*no reference files for fixture/);
	assert.match(r.stdout, /::error::.*no licence text: dep@2\.0\.0/);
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

test("growth names the largest unpacked files, biggest first", () => {
	const root = mkdtempSync(join(tmpdir(), "pl-largest-"));
	writeFileSync(join(root, "small.js"), "a");
	writeFileSync(join(root, "big.js"), "a".repeat(100));
	writeFileSync(join(root, "mid.js"), "a".repeat(10));
	assert.deepEqual(largest(root, ["small.js", "big.js", "mid.js"], 2), [
		{ entry: "big.js", size: 100 },
		{ entry: "mid.js", size: 10 },
	]);
});

test("upstream agent packages are counted apart; the same growth in our own files warns and passes", () => {
	const base = fixture();
	const sizes = {
		fixture: { bytes: statSync(base.tarball).size + 2000, files: 5 },
	};
	assert.doesNotMatch(run(base.tarball, sizes, base.dir).stdout, /::warning::/);
	const up = fixture({ upstream: 6 });
	let r = run(up.tarball, sizes, up.dir);
	assert.equal(r.status, 0, r.stdout);
	assert.match(r.stdout, /upstream agent packages \d+ bytes, 6 files\n/);
	assert.doesNotMatch(r.stdout, /::warning::/);
	const own = fixture({ own: 6 });
	r = run(own.tarball, sizes, own.dir);
	assert.equal(r.status, 0, r.stdout);
	assert.match(r.stdout, /::warning::.*fixture: \d+ bytes, reference \d+ /);
	assert.match(r.stdout, /::warning::.*fixture: 10 files, reference 5 /);
});

test("repeated upstream payloads never hide our own byte growth", () => {
	const { tarball, dir } = fixture({ repeated: 10, blob: 20_000 });
	const r = run(tarball, { fixture: { bytes: 10_000, files: 10 } }, dir);
	assert.equal(r.status, 0, r.stdout);
	assert.match(r.stdout, /::warning::.*fixture: \d+ bytes, reference 10000 /);
	assert.doesNotMatch(r.stdout, /::warning::.*fixture: \d+ files/);
});

test("our own bytes stay counted when the archive packs upstream tighter than the estimate", () => {
	// Two letters at random: level 9 packs them thousands of bytes tighter than level 6.
	const letters = [...randomBytes(400_000)].map((b) => "ab"[b & 1]).join("");
	const { tarball, dir } = fixture({ packed: letters });
	const r = run(tarball, { fixture: { bytes: 1, files: 10 } }, dir);
	assert.equal(r.status, 0, r.stdout);
	assert.match(r.stdout, /::warning::.*fixture: [1-9]\d* bytes, reference 1 /);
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
		[0, "7"],
		[0, "4"],
	]);
});

// A fixture holds 4 files of its own; `texts` adds one more each, so `texts: 101` is 105 files.
const FILES = (n, reference, change) =>
	`fixture: ${n} files, reference ${reference} (${change} vs baseline)`;
const held = (files, bytes = 1e6) => ({ fixture: { bytes, files } });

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

test("checkArtifact: growth far past the reference is a warning with the change, and no problem", () => {
	const { tarball } = fixture({ texts: 101 });
	const r = checkArtifact(tarball, held(5, 1));
	const size = statSync(tarball).size;
	const bytes = `fixture: ${size} bytes, reference 1 (${delta(size, 1, "bytes")})`;
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.warnings, [bytes, FILES(105, 5, "+100 files")]);
	assert.deepEqual(r.summary, r.warnings);
});

test("checkArtifact: at or below the reference neither warns nor fails, and still reports both changes", () => {
	const { tarball } = fixture();
	const r = checkArtifact(tarball, held(10));
	const size = statSync(tarball).size;
	assert.deepEqual([r.problems, r.warnings], [[], []]);
	assert.deepEqual(r.summary, [
		`fixture: ${size} bytes, reference 1000000 (${delta(size, 1e6, "bytes")})`,
		FILES(4, 10, "-6 files"),
	]);
});

test("checkArtifact: measures equal to the reference neither warn nor fail, and report no change", () => {
	const { tarball } = fixture();
	const size = statSync(tarball).size;
	const r = checkArtifact(tarball, held(4, size));
	assert.deepEqual([r.problems, r.warnings], [[], []]);
	assert.deepEqual(r.summary, [
		`fixture: ${size} bytes, reference ${size} (${delta(size, size, "bytes")})`,
		FILES(4, 4, "+0 files"),
	]);
});

test("checkArtifact: a missing or unreadable reference is a problem, not a silent pass", () => {
	const { tarball } = fixture();
	const none = (unit) => `no reference ${unit} for fixture in the sizes file`;
	assert.deepEqual(checkArtifact(tarball, {}).problems, [
		none("bytes"),
		none("files"),
	]);
	assert.deepEqual(
		checkArtifact(tarball, { fixture: { bytes: 1e6, files: "4" } }).problems,
		[none("files")],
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

test("checkArtifact: the five largest unpacked files print above the reference, biggest first, and none at it", () => {
	const { tarball } = fixture({ texts: 96, sized: SIZED });
	const largestLines = (sizes) =>
		checkArtifact(tarball, sizes).lines.filter((l) =>
			l.startsWith("  largest unpacked: "),
		);
	assert.deepEqual(largestLines(held(100)), BIGGEST_FIRST);
	assert.deepEqual(largestLines(held(105)), []);
});

test("CLI: growth prints a ::warning:: line, exits 0 and writes both measures to the job summary", () => {
	const { tarball, dir } = fixture({ texts: 101 });
	const file = join(dir, "sizes.json");
	const summary = join(dir, "summary.md");
	writeFileSync(file, JSON.stringify(held(5)));
	const r = spawnSync(process.execPath, [SCRIPT, tarball, "--sizes", file], {
		encoding: "utf8",
		env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const line = FILES(105, 5, "+100 files");
	assert.ok(
		r.stdout.split("\n").includes(`::warning::fixture-1.0.0.tgz: ${line}`),
		r.stdout,
	);
	assert.doesNotMatch(r.stdout, /::error::/);
	const size = statSync(tarball).size;
	assert.deepEqual(readFileSync(summary, "utf8").split("\n"), [
		`- fixture: ${size} bytes, reference 1000000 (${delta(size, 1e6, "bytes")})`,
		`- ${line}`,
		"",
	]);
});

test("CLI: a size warning does not excuse a missing licence text", () => {
	const { tarball, dir } = fixture({ texts: 101, licence: false });
	const r = run(tarball, held(5), dir);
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

test("CLI: a corrupt archive or sizes file fails", () => {
	const { tarball, dir } = fixture();
	const broken = join(dir, "broken-1.0.0.tgz");
	writeFileSync(broken, "not an archive");
	const archive = run(broken, held(10), dir);
	assert.notEqual(archive.status, 0, archive.stdout);
	const file = join(dir, "corrupt.json");
	writeFileSync(file, "{");
	const r = spawnSync(process.execPath, [SCRIPT, tarball, "--sizes", file], {
		encoding: "utf8",
	});
	assert.notEqual(r.status, 0, r.stdout);
	assert.match(r.stderr, /SyntaxError/);
});

test("CLI --write: records the measures as the reference, larger or smaller", () => {
	const { tarball, dir } = fixture();
	const r = run(tarball, held(10, 1), dir, "--write");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const size = statSync(tarball).size;
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "sizes.json"), "utf8")), {
		fixture: { bytes: size, files: 4 },
	});
	assert.ok(
		r.stdout.split("\n").includes(`  recorded fixture: ${size} bytes, 4 files`),
		r.stdout,
	);
});

const repo = (rel) =>
	readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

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
