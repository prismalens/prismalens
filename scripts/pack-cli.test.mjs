#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tests scripts/pack-cli.mjs.

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	missingExports,
	nativeCopyOffenders,
	PINNED,
	resolveBuildSha,
	resolvePublishTag,
	stagedManifest,
	tarEntries,
} from "./pack-cli.mjs";

/** A workspace package `owner` whose node_modules holds `dep` with this manifest. */
function workspaceWith(owner, dep, depManifest) {
	const root = mkdtempSync(join(tmpdir(), "pack-cli-test-"));
	const dir = join(root, "engine");
	const depDir = join(dir, "node_modules", ...dep.split("/"));
	mkdirSync(depDir, { recursive: true });
	writeFileSync(join(depDir, "package.json"), JSON.stringify(depManifest));
	return { root, workspace: new Map([[owner, { dir, manifest: {} }]]) };
}

test("a registry dependency whose optional deps are agent native copies is reported (#1269)", () => {
	const sdk = "@anthropic-ai/claude-agent-sdk";
	const { root, workspace } = workspaceWith("@prismalens/engine", sdk, {
		name: sdk,
		optionalDependencies: {
			"@anthropic-ai/claude-agent-sdk-linux-x64": "0.3.328",
			"@anthropic-ai/claude-agent-sdk-win32-x64": "0.3.328",
			"some-other-optional": "1.0.0",
		},
	});
	try {
		const union = new Map([
			[sdk, { range: "0.3.328", requiredBy: ["@prismalens/engine"] }],
		]);
		assert.deepEqual(nativeCopyOffenders(union, workspace), [
			"@anthropic-ai/claude-agent-sdk (from @prismalens/engine) would install " +
				"@anthropic-ai/claude-agent-sdk-linux-x64, @anthropic-ai/claude-agent-sdk-win32-x64",
		]);
		// Hoisted from the nested copy, the SDK leaves the union and nothing is reported.
		union.delete(sdk);
		assert.deepEqual(nativeCopyOffenders(union, workspace), []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a registry dependency with ordinary optional deps is not reported", () => {
	const { root, workspace } = workspaceWith("@prismalens/engine", "chokidar", {
		name: "chokidar",
		optionalDependencies: { fsevents: "2.3.3" },
	});
	try {
		const union = new Map([
			["chokidar", { range: "^4.0.0", requiredBy: ["@prismalens/engine"] }],
		]);
		assert.deepEqual(nativeCopyOffenders(union, workspace), []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("returns 'latest' for a plain release version without prerelease tag", () => {
	const tag = resolvePublishTag({
		tagArg: null,
		rootDir: "/nonexistent-dir",
		version: "0.5.0",
	});
	assert.equal(tag, "latest");
});

test("returns prerelease identifier from version string (0.5.0-rc.0 -> rc)", () => {
	const tag = resolvePublishTag({
		tagArg: null,
		rootDir: "/nonexistent-dir",
		version: "0.5.0-rc.0",
	});
	assert.equal(tag, "rc");
});

test("returns prerelease identifier for alpha/beta versions", () => {
	assert.equal(
		resolvePublishTag({
			tagArg: null,
			rootDir: "/nonexistent-dir",
			version: "0.5.0-alpha.1",
		}),
		"alpha",
	);
	assert.equal(
		resolvePublishTag({
			tagArg: null,
			rootDir: "/nonexistent-dir",
			version: "0.5.0-beta-2",
		}),
		"beta",
	);
});

test("fails closed (throws) on unrecognized numeric prerelease versions like 0.5.0-0", () => {
	assert.throws(
		() =>
			resolvePublishTag({
				tagArg: null,
				rootDir: "/nonexistent-dir",
				version: "0.5.0-0",
			}),
		(err) => {
			assert(err instanceof Error);
			assert.match(err.message, /0\.5\.0-0/);
			assert.match(err.message, /--tag/);
			assert.match(err.message, /Refusing to publish prerelease version/);
			return true;
		},
	);
});

test("explicit --tag permits publishing unrecognized prerelease versions", () => {
	const tag = resolvePublishTag({
		tagArg: "next",
		rootDir: "/nonexistent-dir",
		version: "0.5.0-0",
	});
	assert.equal(tag, "next");
});

test("refuses to publish prerelease version to dist-tag latest", () => {
	assert.throws(
		() =>
			resolvePublishTag({
				tag: "latest",
				version: "0.5.4-nightly.20261111.812",
			}),
		(err) => {
			assert(err instanceof Error);
			assert.equal(
				err.message,
				'Refusing to publish prerelease version "0.5.4-nightly.20261111.812" to dist-tag "latest".',
			);
			return true;
		},
	);
});

test("resolves nightly dist-tag when tag is explicit or omitted for nightly version", () => {
	assert.equal(
		resolvePublishTag({
			tag: "nightly",
			version: "0.5.4-nightly.20261111.812",
		}),
		"nightly",
	);
	assert.equal(
		resolvePublishTag({
			version: "0.5.4-nightly.20261111.812",
		}),
		"nightly",
	);
});

test("resolveBuildSha prefers GITHUB_SHA sliced to short sha in CI", () => {
	const sha = resolveBuildSha({
		env: { GITHUB_SHA: "1234567890abcdef1234567890abcdef12345678" },
	});
	assert.equal(sha, "1234567");
});

test("resolveBuildSha falls back to git rev-parse --short HEAD", () => {
	const sha = resolveBuildSha({
		env: {},
		runGit: () => "abcdef1",
	});
	assert.equal(sha, "abcdef1");
});

test("resolveBuildSha returns undefined when git fails and GITHUB_SHA is absent", () => {
	const sha = resolveBuildSha({
		env: {},
		runGit: () => {
			throw new Error("fatal: not a git repository");
		},
	});
	assert.equal(sha, undefined);
});

for (const [tar, end] of [
	["GNU tar", "\n"],
	["Windows' own tar", "\r\n"],
]) {
	test(`a listing from ${tar} gives the exact path of every entry`, () => {
		const paths = [
			"package/package.json",
			"package/node_modules/@prisma/adapter-better-sqlite3/package.json",
		];
		assert.deepEqual(tarEntries(paths.join(end) + end), paths);
	});
}

test("missingExports names each export whose target the package does not hold, patterns included", () => {
	const files = ["dist/index.js", "dist/config/a.js", "package.json"];
	assert.deepEqual(
		missingExports(
			{
				".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
				"./kinds": "./src/kinds/index.ts",
				"./config/*": "./dist/config/*.js",
				"./schemas/*": "./dist/schemas/*.js",
				"./internal/*": null,
				"./package.json": "./package.json",
			},
			files,
		),
		[
			". -> ./dist/index.d.ts",
			"./kinds -> ./src/kinds/index.ts",
			"./schemas/* -> ./dist/schemas/*.js",
		],
	);
	assert.deepEqual(missingExports("./dist/index.js", files), []);
	assert.deepEqual(missingExports("./dist/gone.js", files), [
		". -> ./dist/gone.js",
	]);
	assert.deepEqual(missingExports(undefined, files), []);
});

for (const name of ["wire", "agent-host"])
	test(`every export the packed ${name} keeps is built output, the only code the pack copies`, () => {
		const { exports } = stagedManifest(
			JSON.parse(
				readFileSync(
					new URL(`../packages/${name}/package.json`, import.meta.url),
					"utf8",
				),
			),
		);
		assert.deepEqual(
			missingExports(exports, []).filter(
				(e) => !/ -> \.\/(dist\/.*\.(js|json)|package\.json)$/.test(e),
			),
			[],
		);
	});

test("a packed package names its optional peers with a real range, and no other peer or dependency", () => {
	const staged = stagedManifest(
		{
			name: "@prismalens/wire",
			dependencies: { zod: "catalog:" },
			peerDependencies: { vitest: "catalog:", react: "^19.0.0" },
			peerDependenciesMeta: { vitest: { optional: true } },
		},
		(name, spec) => `${name} from ${spec}`,
	);
	assert.equal(staged.dependencies, undefined);
	assert.deepEqual(staged.peerDependencies, { vitest: "vitest from catalog:" });
	assert.deepEqual(staged.peerDependenciesMeta, { vitest: { optional: true } });
	assert.equal("peerDependencies" in stagedManifest({ name: "x" }), false);
});

test("the runtime, the root override, the pack and the app lock pin one better-sqlite3", () => {
	const read = (path) =>
		JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
	const version = read("../apps/runtime/package.json").dependencies[
		"better-sqlite3"
	];
	const lock = read("../apps/runtime/npm-shrinkwrap.json").packages;
	assert.match(version, /^\d+\.\d+\.\d+$/);
	assert.deepEqual(
		{
			override:
				read("../package.json").pnpm.overrides[
					"@prisma/adapter-better-sqlite3>better-sqlite3"
				],
			pack: PINNED["better-sqlite3"],
			lockRoot: lock[""].dependencies["better-sqlite3"],
			lockInstalled: lock["node_modules/better-sqlite3"].version,
		},
		{
			override: version,
			pack: version,
			lockRoot: version,
			lockInstalled: version,
		},
	);
});
