// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// install.sh takes SHA256SUMS from GitHub only and verifies an archive from any base against it,
// run against a fake curl that serves a mirror directory and a GitHub directory.
import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { test } from "node:test";
import { ARCHIVE, GITHUB, MIRROR, release, run, skip } from "./sh-harness.mjs";

test("a mirror's altered archive with matching SHA256SUMS is refused: the checksum comes from GitHub", {
	skip,
}, () => {
	const t = run();
	release(t.mirror, "altered");
	release(t.github, "genuine");
	const result = t.go();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(t.pl(), "genuine");
	assert.deepEqual(t.requests(), [
		`${GITHUB}/v0.5.6/SHA256SUMS plain`,
		`${MIRROR}/v0.5.6/${ARCHIVE} stall`,
		`${GITHUB}/v0.5.6/${ARCHIVE} plain`,
	]);
});

test("without GitHub's SHA256SUMS nothing installs, though the mirror has the archive and its own sums", {
	skip,
}, () => {
	const t = run();
	release(t.mirror, "mirror");
	const result = t.go();
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/Couldn't fetch SHA256SUMS for 0\.5\.6 from github\.com, the only source of checksums, so nothing was installed\./,
	);
	assert.deepEqual(t.requests(), [`${GITHUB}/v0.5.6/SHA256SUMS plain`]);
	assert.equal(t.installed(), false);
});

test("a mirror whose transfer breaks hands over to GitHub, and only the mirror is given a stall limit", {
	skip,
}, () => {
	const t = run({ FAIL_MIRROR_ARCHIVE: "1" });
	release(t.mirror, "mirror");
	release(t.github, "genuine");
	const result = t.go();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(t.pl(), "genuine");
	assert.deepEqual(t.requests(), [
		`${GITHUB}/v0.5.6/SHA256SUMS plain`,
		`${MIRROR}/v0.5.6/${ARCHIVE} stall`,
		`${GITHUB}/v0.5.6/${ARCHIVE} plain`,
	]);
});

test("a mirror that never finishes the size request still serves the archive, labelled with no size: that request has a time limit", {
	skip,
}, () => {
	const t = run({ HANG_SIZE: "1" });
	release(t.github, "genuine");
	cpSync(t.github, t.mirror, { recursive: true });
	const result = t.go();
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		result.stdout + result.stderr,
		/Downloading PrismaLens 0\.5\.6 for linux-x64 from downloads\.prismalens\.io\n/,
	);
	assert.equal(t.pl(), "genuine");
	assert.deepEqual(t.requests(), [
		`${GITHUB}/v0.5.6/SHA256SUMS plain`,
		`${MIRROR}/v0.5.6/${ARCHIVE} stall`,
	]);
});

test("the Unix installer accepts the stable successor and refuses numeric nightly and stable downgrades", {
	skip,
}, () => {
	const t = run();
	const nightly = "0.5.7-nightly.20261201.10";
	const priorNightly = "0.5.7-nightly.20261201.9";
	release(t.github, "stable predecessor");
	release(t.github, "nightly", { version: nightly });
	release(t.github, "older nightly", { version: priorNightly });
	release(t.github, "stable successor", { version: "0.5.7" });
	const first = t.go();
	assert.equal(first.status, 0, first.stderr);
	assert.equal(t.pl(), "stable predecessor");
	const toNightly = t.go(nightly);
	assert.equal(toNightly.status, 0, toNightly.stderr);
	assert.equal(t.pl(), "nightly");
	const olderNightly = t.go(priorNightly);
	assert.equal(olderNightly.status, 1, olderNightly.stderr);
	assert.ok(
		olderNightly.stderr.includes(
			`${priorNightly} is older than the ${nightly} installed.`,
		),
		olderNightly.stderr,
	);
	assert.equal(t.pl(), "nightly");
	const toStable = t.go("0.5.7");
	assert.equal(toStable.status, 0, toStable.stderr);
	assert.equal(t.pl(), "stable successor");
	const downgrade = t.go(nightly);
	assert.equal(downgrade.status, 1, downgrade.stderr);
	assert.ok(
		downgrade.stderr.includes(`${nightly} is older than the 0.5.7 installed.`),
		downgrade.stderr,
	);
	assert.equal(t.pl(), "stable successor");
});
