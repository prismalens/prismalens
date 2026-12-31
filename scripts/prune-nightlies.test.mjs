// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	appCask,
	archiveName,
	formula,
	MAC_APP_ZIP,
	NIGHTLY_MANIFESTS,
	parseSums,
	scoopAppManifest,
	scoopManifest,
	WINDOWS_APP_ZIP,
} from "./install/package-manifests.mjs";
import {
	keepCount,
	manifestTags,
	packumentOf,
	plan,
	protectedTags,
} from "./prune-nightlies.mjs";

const nightly = (day, run) =>
	`v0.5.7-nightly.202611${String(day).padStart(2, "0")}.${run}`;
const releases = [
	{ tagName: "v0.5.6", isPrerelease: false, isDraft: false },
	{ tagName: "v0.5.5", isPrerelease: false, isDraft: false },
	{ tagName: "v0.5.0-rc.3", isPrerelease: true, isDraft: false },
	{ tagName: nightly(30, 99), isPrerelease: true, isDraft: true },
	...Array.from({ length: 14 }, (_, i) => ({
		tagName: nightly(i + 1, i + 1),
		isPrerelease: true,
		isDraft: false,
	})),
];
const registry = {
	versions: {
		"0.5.6": { prismalens: { release: { tag: nightly(2, 2) } } },
		"0.5.5": {},
	},
};

/** No nightly manifest in the tap or the bucket yet, so the CLI tests never read GitHub. */
const noManifests = Object.fromEntries(
	NIGHTLY_MANIFESTS.map(({ repo, path }) => [`${repo}/${path}`, null]),
);

test("keeps the newest 10 nightlies and any a published launcher names; never a stable release", () => {
	const { remove } = plan(releases, protectedTags(registry), 10);
	assert.deepEqual(remove, [nightly(4, 4), nightly(3, 3), nightly(1, 1)]);
	for (const stable of ["v0.5.6", "v0.5.5", "v0.5.0-rc.3", nightly(30, 99)])
		assert.ok(!remove.includes(stable), stable);
	assert.deepEqual(
		plan(
			releases.filter((r) => !r.tagName.includes("nightly")),
			new Set(),
			0,
		).remove,
		[],
	);
});

test("the dry run prints exactly what it would delete", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-prune-"));
	writeFileSync(join(dir, "releases.json"), JSON.stringify(releases));
	writeFileSync(join(dir, "registry.json"), JSON.stringify(registry));
	writeFileSync(join(dir, "manifests.json"), JSON.stringify(noManifests));
	const out = execFileSync(
		process.execPath,
		[
			fileURLToPath(new URL("./prune-nightlies.mjs", import.meta.url)),
			"--dry-run",
			"--releases",
			join(dir, "releases.json"),
			"--registry",
			join(dir, "registry.json"),
			"--manifests",
			join(dir, "manifests.json"),
		],
		{ encoding: "utf8" },
	);
	assert.equal(
		out,
		`would delete ${nightly(4, 4)}\nwould delete ${nightly(3, 3)}\nwould delete ${nightly(1, 1)}\n`,
	);
});

test("an unreadable registry answer or a bad --keep stops the prune before any deletion", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-prune-"));
	writeFileSync(join(dir, "releases.json"), JSON.stringify(releases));
	writeFileSync(
		join(dir, "error.json"),
		JSON.stringify({ error: "unavailable" }),
	);
	writeFileSync(join(dir, "registry.json"), JSON.stringify(registry));
	const script = fileURLToPath(
		new URL("./prune-nightlies.mjs", import.meta.url),
	);
	const run = (...args) =>
		spawnSync(
			process.execPath,
			[script, "--dry-run", "--releases", join(dir, "releases.json"), ...args],
			{ encoding: "utf8" },
		);
	const unavailable = run("--registry", join(dir, "error.json"));
	assert.equal(unavailable.status, 1, unavailable.stdout);
	assert.equal(unavailable.stdout, "");
	assert.match(unavailable.stderr, /no versions; nothing is pruned without it/);
	for (const bad of [
		["--keep", "ten"],
		["--keep"],
		["--keep", "-1"],
		["--keep", "1.5"],
	]) {
		const r = run("--registry", join(dir, "registry.json"), ...bad);
		assert.equal(r.status, 2, `${bad.join(" ")}: ${r.stdout}`);
		assert.equal(r.stdout, "");
		assert.match(r.stderr, /--keep takes a whole number/);
	}
	assert.throws(() => packumentOf(503, null), /HTTP 503/);
	assert.equal(keepCount("0"), 0);
});

/** The four nightly manifests as package-manifests.mjs writes them, each downloading from its own tag. */
function frozenManifests(tags) {
	const input = (tag) => {
		const version = tag.slice(1);
		const names = [
			...[
				"darwin-arm64",
				"darwin-x64",
				"linux-arm64",
				"linux-x64",
				"win32-x64",
			].map((t) => archiveName(version, t)),
			MAC_APP_ZIP,
			WINDOWS_APP_ZIP,
		];
		const sums = parseSums(
			names.map((n) => `${"a".repeat(64)}  ${n}`).join("\n"),
		);
		return {
			version,
			baseUrl: `https://github.com/prismalens/prismalens/releases/download/${tag}`,
			sums,
		};
	};
	return {
		"homebrew-tap/Formula/prismalens-nightly.rb": formula(input(tags.formula)),
		"scoop-bucket/bucket/prismalens-nightly.json": scoopManifest(
			input(tags.scoop),
		),
		"homebrew-tap/Casks/prismalens-app@nightly.rb": appCask(input(tags.cask)),
		"scoop-bucket/bucket/prismalens-app-nightly.json": scoopAppManifest(
			input(tags.scoopApp),
		),
	};
}

// With --keep 8, nightlies 1-6 are past the newest eight; 2 is a launcher's, each manifest holds one of the rest but 6.
const FROZEN = {
	formula: nightly(1, 1),
	scoop: nightly(3, 3),
	cask: nightly(4, 4),
	scoopApp: nightly(5, 5),
};
const FROZEN_BY_KEY = {
	"homebrew-tap/Formula/prismalens-nightly.rb": FROZEN.formula,
	"scoop-bucket/bucket/prismalens-nightly.json": FROZEN.scoop,
	"homebrew-tap/Casks/prismalens-app@nightly.rb": FROZEN.cask,
	"scoop-bucket/bucket/prismalens-app-nightly.json": FROZEN.scoopApp,
};

test("the nightly manifests the prune reads are the four package-manifests.mjs writes for a nightly", () => {
	assert.deepEqual(
		NIGHTLY_MANIFESTS.map(({ repo, path }) => `${repo}/${path}`).sort(),
		Object.keys(frozenManifests(FROZEN)).sort(),
	);
});

test("each frozen Homebrew and Scoop manifest's tag survives a prune that would otherwise delete it", () => {
	const fromManagers = manifestTags(Object.values(frozenManifests(FROZEN)));
	assert.deepEqual(
		[...fromManagers].sort(),
		[FROZEN.formula, FROZEN.scoop, FROZEN.cask, FROZEN.scoopApp].sort(),
	);
	const protect = protectedTags(registry);
	assert.deepEqual(plan(releases, protect, 8).remove, [
		nightly(6, 6),
		nightly(5, 5),
		nightly(4, 4),
		nightly(3, 3),
		nightly(1, 1),
	]);
	assert.deepEqual(
		plan(releases, new Set([...protect, ...fromManagers]), 8).remove,
		[nightly(6, 6)],
	);
});

test("the dry run spares every manifest's own tag, and any manifest it cannot read stops the prune before any deletion", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-prune-"));
	writeFileSync(join(dir, "releases.json"), JSON.stringify(releases));
	writeFileSync(join(dir, "registry.json"), JSON.stringify(registry));
	const manifests = frozenManifests(FROZEN);
	const script = fileURLToPath(
		new URL("./prune-nightlies.mjs", import.meta.url),
	);
	const run = (name, given) => {
		writeFileSync(join(dir, name), JSON.stringify(given));
		return spawnSync(
			process.execPath,
			[
				script,
				"--dry-run",
				"--keep",
				"8",
				"--releases",
				join(dir, "releases.json"),
				"--registry",
				join(dir, "registry.json"),
				"--manifests",
				join(dir, name),
			],
			{ encoding: "utf8" },
		);
	};
	const spared = run("all.json", manifests);
	assert.equal(spared.status, 0, spared.stderr);
	assert.equal(spared.stdout, `would delete ${nightly(6, 6)}\n`);
	for (const [key, tag] of Object.entries(FROZEN_BY_KEY)) {
		// Not in its repository yet: it names no tag, so its tag goes with nightly 6.
		const absent = run("absent.json", { ...manifests, [key]: null });
		assert.equal(absent.status, 0, `${key}: ${absent.stderr}`);
		const gone = [nightly(6, 6), tag].sort((a, b) => b.localeCompare(a));
		assert.equal(
			absent.stdout,
			gone.map((t) => `would delete ${t}\n`).join(""),
			key,
		);
		const { [key]: _, ...rest } = manifests;
		const failed = run("unread.json", rest);
		assert.equal(failed.status, 1, `${key}: ${failed.stdout}`);
		assert.equal(failed.stdout, "", key);
		assert.equal(
			failed.stderr.trim(),
			`${key} could not be read; nothing is pruned without it`,
		);
	}
});
