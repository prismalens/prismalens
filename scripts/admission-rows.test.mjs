// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const api = () => import("./admission-rows.mjs");
const nightly = "0.6.0-nightly.20261213.7";
const ids = (rows) => rows.map((r) => r.id);
const nightlyIds = [
	"connect/linux",
	"installer/darwin",
	"installer/darwin-x64",
	"installer/linux",
	"installer/linux-arm64",
	"installer/win32",
	"native-appimage/linux",
	"native-deb/linux",
	"native-dmg/darwin",
	"native-nsis/win32",
	"portable/darwin",
	"portable/linux",
	"portable/win32",
];
const releaseIds = [
	"connect/linux",
	"homebrew/darwin",
	"installer/darwin",
	"installer/darwin-x64",
	"installer/linux",
	"installer/linux-arm64",
	"installer/win32",
	"native-appimage/linux",
	"native-deb/linux",
	"native-dmg/darwin",
	"native-nsis/win32",
	"npm/darwin",
	"npm/linux",
	"npm/win32",
	"portable/darwin",
	"portable/linux",
	"portable/win32",
	"scoop/win32",
];
const sha = "a".repeat(64);
const other = "b".repeat(64);
const required = (owner, os) => ({
	id: `${owner}/${os}`,
	owner,
	os,
	runner: "ubuntu-latest",
	artifacts: ["asset"],
});
const result = (owner, os, overrides = {}) => ({
	schema: 1,
	row: `${owner}/${os}`,
	owner,
	os,
	channel: "release",
	tag: "v0.6.0",
	version: "0.6.0",
	mode: "first-support",
	source: null,
	target: { sums: sha, assets: { asset: sha } },
	checks: { install: "pass", boot: "pass", nm01: "pass" },
	result: "pass",
	run: { id: "1", attempt: 1 },
	...overrides,
});
const input = (extra = {}) => ({
	required: [required("native-deb", "linux")],
	results: [result("native-deb", "linux")],
	sumsSha256: sha,
	sums: { asset: sha },
	tag: "v0.6.0",
	version: "0.6.0",
	channel: "release",
	lineage: null,
	published: [],
	...extra,
});

test("nightly plan pins row ids, runners and installer artifacts", async () => {
	const { requiredRows } = await api();
	const rows = requiredRows({ channel: "nightly", version: nightly });
	assert.deepEqual(ids(rows), nightlyIds);
	assert.deepEqual(
		rows.find((r) => r.id === "installer/linux"),
		{
			id: "installer/linux",
			owner: "installer",
			os: "linux",
			arch: "x64",
			runner: "ubuntu-latest",
			artifacts: [
				`prismalens-${nightly}-linux-x64.tar.gz`,
				"PrismaLens-Linux-X64-unsigned.zip",
				"install.sh",
				"install.ps1",
			],
		},
	);
	assert.equal(
		rows.find((r) => r.id === "native-dmg/darwin").runner,
		"macos-latest",
	);
	assert.equal(
		rows.find((r) => r.id === "native-nsis/win32").runner,
		"windows-latest",
	);
});
test("release enabled jobs pin all eighteen rows", async () => {
	const { requiredRows } = await api();
	assert.deepEqual(
		ids(
			requiredRows({
				channel: "release",
				version: "0.6.0",
				enabled: ["npm", "package-managers"],
			}),
		),
		releaseIds,
	);
});
test("lineage wins over published evidence", async () => {
	const { predecessor } = await api();
	assert.deepEqual(
		predecessor({
			owner: "native-deb",
			channel: "release",
			lineage: {
				schema: 1,
				entries: [
					{ owner: "native-deb", channel: "release", version: "0.6.1" },
				],
			},
			published: [
				{
					tag: "v0.6.2",
					isPrerelease: false,
					assets: ["prismalens-app_0.6.2_amd64-unsigned.deb"],
				},
			],
		}),
		{ version: "0.6.1" },
	);
});
test("artifact predecessor matches owner, channel and 0.6 series", async () => {
	const { predecessor } = await api();
	const published = [
		{
			tag: "v0.5.9",
			isPrerelease: false,
			assets: ["prismalens-app_0.5.9_amd64-unsigned.deb"],
		},
		{
			tag: "v0.6.1-nightly.1",
			isPrerelease: true,
			assets: ["prismalens-app_0.6.1-nightly.1_amd64-unsigned.deb"],
		},
		{
			tag: "v0.6.2",
			isPrerelease: false,
			assets: ["prismalens-app_0.6.2_amd64-unsigned.deb"],
		},
	];
	assert.deepEqual(
		predecessor({
			owner: "native-deb",
			channel: "release",
			lineage: null,
			published,
		}),
		{ version: "0.6.2" },
	);
	assert.deepEqual(
		predecessor({
			owner: "native-deb",
			channel: "nightly",
			lineage: null,
			published,
		}),
		{ version: "0.6.1-nightly.1" },
	);
	assert.equal(
		predecessor({
			owner: "native-dmg",
			channel: "release",
			lineage: null,
			published,
		}),
		null,
	);
});
test("job-only predecessors require a stable 0.6 release", async () => {
	const { predecessor } = await api();
	assert.equal(
		predecessor({
			owner: "homebrew",
			channel: "nightly",
			lineage: null,
			published: [
				{ tag: "v0.6.0-nightly.1", isPrerelease: true, assets: [] },
				{ tag: "v0.5.9", isPrerelease: false, assets: [] },
			],
		}),
		null,
	);
	assert.deepEqual(
		predecessor({
			owner: "homebrew",
			channel: "nightly",
			lineage: null,
			published: [{ tag: "v0.6.0", isPrerelease: false, assets: [] }],
		}),
		{ version: "0.6.0" },
	);
});
test("passing matching row is admitted", async () => {
	const { verdict } = await api();
	assert.deepEqual(verdict(input()), { reason: "admitted", findings: [] });
});
test("missing and failed results do not satisfy required rows", async () => {
	const { verdict } = await api();
	assert.equal(
		verdict(input({ results: [] })).reason,
		"missing-row:native-deb/linux",
	);
	assert.equal(
		verdict(
			input({ results: [result("native-deb", "linux", { result: "fail" })] }),
		).reason,
		"missing-row:native-deb/linux",
	);
});
test("missing predecessor row reports update mode", async () => {
	const { verdict } = await api();
	assert.equal(
		verdict(
			input({
				results: [],
				lineage: {
					schema: 1,
					entries: [
						{ owner: "native-deb", channel: "release", version: "0.6.0" },
					],
				},
			}),
		).reason,
		"missing-row:update/native-deb",
	);
});
test("digest mismatch covers sums, missing and different assets, and target identity", async () => {
	const { verdict } = await api();
	const cases = [
		{ target: { sums: other, assets: { asset: sha } } },
		{ target: { sums: sha, assets: { absent: sha } } },
		{ target: { sums: sha, assets: { asset: other } } },
		{ tag: "v0.6.1" },
		{ version: "0.6.1" },
		{ channel: "nightly" },
	];
	assert.deepEqual(
		cases.map(
			(override) =>
				verdict(input({ results: [result("native-deb", "linux", override)] }))
					.reason,
		),
		Array(6).fill("digest-mismatch:native-deb/linux"),
	);
});
test("precedence and lowest suffix select the reason while findings include all problems", async () => {
	const { verdict } = await api();
	const lineage = {
		schema: 1,
		entries: [{ owner: "native-deb", channel: "release", version: "0.6.0" }],
	};
	const v = verdict(
		input({
			required: [
				required("installer", "linux"),
				required("native-deb", "linux"),
				required("portable", "linux"),
			],
			results: [
				result("native-deb", "linux"),
				result("portable", "linux", { target: { sums: other, assets: {} } }),
			],
			lineage,
		}),
	);
	assert.equal(v.reason, "first-support-invalid:native-deb/release");
	assert.deepEqual(v.findings, [
		"first-support-invalid:native-deb/release",
		"digest-mismatch:portable/linux",
		"missing-row:installer/linux",
	]);
	const ties = verdict(
		input({
			required: [
				required("portable", "linux"),
				required("installer", "darwin"),
			],
			results: [],
		}),
	);
	assert.equal(ties.reason, "missing-row:installer/darwin");
	const digests = verdict(
		input({
			required: [],
			results: [
				result("portable", "linux", { tag: "wrong" }),
				result("installer", "darwin", { tag: "wrong" }),
			],
		}),
	);
	assert.equal(digests.reason, "digest-mismatch:installer/darwin");
	const updates = verdict(
		input({
			required: [
				required("native-deb", "linux"),
				required("installer", "darwin"),
			],
			results: [],
			lineage,
		}),
	);
	assert.equal(updates.reason, "missing-row:installer/darwin");
});
test("CLI plan emits matrix and verdict exits according to recomputed requirements", () => {
	const dir = mkdtempSync(join(tmpdir(), "admission-test-"));
	try {
		const script = resolve("scripts/admission-rows.mjs");
		const run = (...args) =>
			spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
		const plan = run("plan", "--channel", "nightly", "--version", nightly);
		assert.equal(plan.status, 0, plan.stderr);
		const parsed = JSON.parse(plan.stdout);
		assert.deepEqual(ids(parsed.rows), nightlyIds);
		assert.deepEqual(parsed.matrix, { include: parsed.rows });
		const rowsDir = join(dir, "rows");
		mkdirSync(rowsDir);
		const sumsFile = join(dir, "SHA256SUMS");
		writeFileSync(sumsFile, `${sha}  asset\n`);
		const out = join(dir, "admission.json");
		const args = [
			"verdict",
			"--channel",
			"nightly",
			"--version",
			nightly,
			"--tag",
			`v${nightly}`,
			"--sums-sha256",
			sha,
			"--sums",
			sumsFile,
			"--rows",
			rowsDir,
			"--out",
			out,
		];
		const missing = run(...args);
		assert.equal(missing.status, 1, missing.stderr);
		assert.equal(missing.stdout.trim(), "missing-row:connect/linux");
		assert.equal(
			JSON.parse(readFileSync(out, "utf8")).reason,
			"missing-row:connect/linux",
		);
		for (const row of parsed.rows) {
			const sub = join(rowsDir, row.id.replace("/", "-"));
			mkdirSync(sub);
			const assets = Object.fromEntries(
				row.artifacts.map((name) => [name, sha]),
			);
			writeFileSync(
				join(sub, "row.json"),
				JSON.stringify(
					result(row.owner, row.os, {
						row: row.id,
						channel: "nightly",
						tag: `v${nightly}`,
						version: nightly,
						target: { sums: sha, assets },
					}),
				),
			);
		}
		writeFileSync(
			sumsFile,
			parsed.rows
				.flatMap((row) => row.artifacts.map((name) => `${sha}  ${name}`))
				.join("\n") + "\n",
		);
		const admitted = run(...args);
		assert.equal(admitted.status, 0, admitted.stderr);
		assert.equal(admitted.stdout.trim(), "admitted");
		const report = JSON.parse(readFileSync(out, "utf8"));
		assert.equal(report.schema, 1);
		assert.equal(report.reason, "admitted");
		assert.deepEqual(ids(report.required), nightlyIds);
		assert.equal(report.results.length, nightlyIds.length);
		assert.equal(report.sumsSha256, sha);
		assert.equal(report.tag, `v${nightly}`);
		assert.equal(report.version, nightly);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("enabled npm stages each platform artifact and disabled jobs add no package manager rows", async () => {
	const { requiredRows } = await api();
	const rows = requiredRows({
		channel: "release",
		version: "0.6.0",
		enabled: ["npm", "package-managers"],
	});
	assert.deepEqual(
		rows.filter((r) => r.owner === "npm").map((r) => [r.os, r.artifacts]),
		[
			["darwin", ["prismalens-0.6.0-darwin-arm64.tar.gz"]],
			["linux", ["prismalens-0.6.0-linux-x64.tar.gz"]],
			["win32", ["prismalens-0.6.0-win32-x64.zip"]],
		],
	);
	assert.deepEqual(
		requiredRows({ channel: "release", version: "0.6.0", enabled: [] }).filter(
			(r) => ["npm", "homebrew", "scoop"].includes(r.owner),
		),
		[],
	);
});
test("a release asset from 0.5.9 alone is not a predecessor", async () => {
	const { predecessor } = await api();
	assert.equal(
		predecessor({
			owner: "native-deb",
			channel: "release",
			lineage: null,
			published: [
				{
					tag: "v0.5.9",
					isPrerelease: false,
					assets: ["prismalens-app_0.5.9_amd64-unsigned.deb"],
				},
			],
		}),
		null,
	);
});
test("digest mismatch precedes missing row without a first-support error", async () => {
	const { verdict } = await api();
	assert.deepEqual(
		verdict(
			input({
				required: [
					required("installer", "linux"),
					required("portable", "linux"),
				],
				results: [result("portable", "linux", { tag: "wrong" })],
			}),
		),
		{
			reason: "digest-mismatch:portable/linux",
			findings: [
				"digest-mismatch:portable/linux",
				"missing-row:installer/linux",
			],
		},
	);
});

test("artifact arches create separate linux rows and share null-arch artifacts", async () => {
	const { requiredRows } = await api();
	const owners = [
		{
			id: "x",
			admission: { os: ["linux"], artifacts: ["x64", "arm64", "script"] },
		},
	];
	const rows = [
		{ name: "x64.tar.gz", row: { id: "x64", os: "linux", arch: "x64" } },
		{ name: "arm64.tar.gz", row: { id: "arm64", os: "linux", arch: "arm64" } },
		{ name: "install.sh", row: { id: "script", os: null, arch: null } },
	];
	assert.deepEqual(
		requiredRows({ channel: "nightly", version: nightly, owners, rows }),
		[
			{
				id: "x/linux",
				owner: "x",
				os: "linux",
				arch: "x64",
				runner: "ubuntu-latest",
				artifacts: ["x64.tar.gz", "install.sh"],
			},
			{
				id: "x/linux-arm64",
				owner: "x",
				os: "linux",
				arch: "arm64",
				runner: "ubuntu-24.04-arm",
				artifacts: ["arm64.tar.gz", "install.sh"],
			},
		],
	);
});
test("an enabled job-only owner uses the native arch and id", async () => {
	const { requiredRows } = await api();
	assert.deepEqual(
		requiredRows({
			channel: "release",
			version: "0.6.0",
			enabled: ["job"],
			owners: [
				{
					id: "x",
					admission: { os: ["darwin"], jobs: ["job"], artifacts: [] },
				},
			],
			rows: [],
		}),
		[
			{
				id: "x/darwin",
				owner: "x",
				os: "darwin",
				arch: "arm64",
				runner: "macos-latest",
				artifacts: [],
			},
		],
	);
});
test("an unsupported win32 arm64 runner is refused", async () => {
	const { requiredRows } = await api();
	assert.throws(
		() =>
			requiredRows({
				channel: "release",
				version: "0.6.0",
				owners: [{ id: "x", admission: { os: ["win32"], artifacts: ["a"] } }],
				rows: [{ name: "a", row: { id: "a", os: "win32", arch: "arm64" } }],
			}),
		{ message: "no runner for win32-arm64" },
	);
});
test("nightly CLI plan lists the exact row and runner pairs", () => {
	const run = spawnSync(
		process.execPath,
		[
			resolve("scripts/admission-rows.mjs"),
			"plan",
			"--channel",
			"nightly",
			"--version",
			"0.6.0-nightly.20261213.1",
		],
		{ encoding: "utf8" },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(
		JSON.parse(run.stdout).rows.map(({ id, runner }) => [id, runner]),
		[
			["connect/linux", "ubuntu-latest"],
			["installer/darwin", "macos-latest"],
			["installer/darwin-x64", "macos-15-intel"],
			["installer/linux", "ubuntu-latest"],
			["installer/linux-arm64", "ubuntu-24.04-arm"],
			["installer/win32", "windows-latest"],
			["native-appimage/linux", "ubuntu-latest"],
			["native-deb/linux", "ubuntu-latest"],
			["native-dmg/darwin", "macos-latest"],
			["native-nsis/win32", "windows-latest"],
			["portable/darwin", "macos-latest"],
			["portable/linux", "ubuntu-latest"],
			["portable/win32", "windows-latest"],
		],
	);
});
test("release CLI plan with npm and package managers has eighteen rows", () => {
	const run = spawnSync(
		process.execPath,
		[
			resolve("scripts/admission-rows.mjs"),
			"plan",
			"--channel",
			"release",
			"--version",
			"0.6.0",
			"--enabled",
			"npm",
			"--enabled",
			"package-managers",
		],
		{ encoding: "utf8" },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(JSON.parse(run.stdout).rows.length, 18);
});

test("connect row uses the Linux AppImage and CLI artifacts", async () => {
	const { requiredRows } = await api();
	const rows = [
		{
			name: "desktop.AppImage",
			row: { id: "appimage-linux-x64", os: "linux", arch: "x64" },
		},
		{
			name: "cli.tar.gz",
			row: { id: "cli-linux-x64", os: "linux", arch: "x64" },
		},
	];
	assert.deepEqual(
		requiredRows({ channel: "nightly", version: nightly, owners: [], rows }),
		[
			{
				id: "connect/linux",
				owner: null,
				os: "linux",
				arch: "x64",
				runner: "ubuntu-latest",
				artifacts: ["desktop.AppImage", "cli.tar.gz"],
				proof: "connect",
			},
		],
	);
});
test("missing connect row has no update prefix with a stable predecessor", async () => {
	const { verdict } = await api();
	const row = {
		id: "connect/linux",
		owner: null,
		os: "linux",
		arch: "x64",
		runner: "ubuntu-latest",
		artifacts: ["asset"],
		proof: "connect",
	};
	assert.equal(
		verdict(
			input({
				required: [row],
				results: [],
				published: [{ tag: "v0.6.0", isPrerelease: false, assets: [] }],
			}),
		).reason,
		"missing-row:connect/linux",
	);
});
test("connect row with a wrong digest is rejected", async () => {
	const { verdict } = await api();
	const row = {
		id: "connect/linux",
		owner: null,
		os: "linux",
		arch: "x64",
		runner: "ubuntu-latest",
		artifacts: ["asset"],
		proof: "connect",
	};
	assert.equal(
		verdict(
			input({
				required: [row],
				results: [
					result(null, "linux", {
						row: "connect/linux",
						mode: "fresh",
						target: { sums: sha, assets: { asset: other } },
					}),
				],
			}),
		).reason,
		"digest-mismatch:connect/linux",
	);
});
