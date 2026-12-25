// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CHAIN_FLOOR,
	candidateVersion,
	chainPlan,
	draftPlan,
	hops,
	releasesFrom,
} from "./upgrade-chain.mjs";

const FROZEN = ["0.4.0", "0.5.0-rc.3", "0.5.0", "0.5.1", "0.5.11"];
const PUBLISHED = [...FROZEN, "0.6.0-rc.1", "0.6.0", "0.6.1", "0.6.10"];

test("the chain walks the stable releases from 0.6.0, oldest first, in version order, and never a frozen 0.5.x one", () => {
	assert.equal(CHAIN_FLOOR, "0.6.0");
	assert.deepEqual(releasesFrom(PUBLISHED), ["0.6.0", "0.6.1", "0.6.10"]);
	assert.deepEqual(releasesFrom(FROZEN), []);
});

test("a tarball ahead of npm keeps its own version; one npm already has moves to the next patch", () => {
	assert.equal(candidateVersion("0.6.11", PUBLISHED), "0.6.11");
	assert.equal(candidateVersion("0.6.1", PUBLISHED), "0.6.11");
	assert.equal(candidateVersion("0.7.0-rc.1", PUBLISHED), "0.7.0-rc.1");
	assert.equal(candidateVersion("1.0.0", []), "1.0.0");
});

test("a draft keeps its own version and upgrades from the releases below it, even when npm holds a newer one", () => {
	assert.deepEqual(draftPlan("0.6.11", PUBLISHED), {
		candidate: "0.6.11",
		releases: ["0.6.0", "0.6.1", "0.6.10"],
	});
	assert.deepEqual(draftPlan("0.6.2", PUBLISHED), {
		candidate: "0.6.2",
		releases: ["0.6.0", "0.6.1"],
	});
	assert.deepEqual(draftPlan("0.6.0", FROZEN), {
		candidate: "0.6.0",
		releases: [],
	});
});

test("a draft whose exact version npm already lists is refused", () => {
	assert.throws(() => draftPlan("0.6.1", PUBLISHED), {
		message:
			"0.6.1 is already on npm; a release proof needs an unpublished one",
	});
});

test("each release steps to the next, the newest to the candidate, and the oldest also skips to it", () => {
	assert.deepEqual(hops(["0.6.0", "0.6.1", "0.6.2"], "0.6.3"), [
		{ from: "0.6.0", to: "0.6.1", kind: "step" },
		{ from: "0.6.1", to: "0.6.2", kind: "step" },
		{ from: "0.6.2", to: "0.6.3", kind: "step" },
		{ from: "0.6.0", to: "0.6.3", kind: "skip" },
	]);
	assert.deepEqual(hops(["0.6.0"], "0.6.1"), [
		{ from: "0.6.0", to: "0.6.1", kind: "step" },
	]);
});

test("0.6.0, with only frozen releases on npm, is the first release: no predecessor, cold install only", () => {
	assert.deepEqual(chainPlan("0.6.0", FROZEN), {
		candidate: "0.6.0",
		releases: [],
		first: true,
	});
	assert.deepEqual(chainPlan("0.6.0", FROZEN, { draft: true }), {
		candidate: "0.6.0",
		releases: [],
		first: true,
	});
	assert.deepEqual(chainPlan("0.6.0-rc.2", []), {
		candidate: "0.6.0-rc.2",
		releases: [],
		first: true,
	});
});

test("a release after 0.6.0 upgrades from its predecessors and is not a first release", () => {
	assert.deepEqual(chainPlan("0.6.11", PUBLISHED), {
		candidate: "0.6.11",
		releases: ["0.6.0", "0.6.1", "0.6.10"],
		first: false,
	});
	assert.deepEqual(chainPlan("0.6.2", PUBLISHED, { draft: true }), {
		candidate: "0.6.2",
		releases: ["0.6.0", "0.6.1"],
		first: false,
	});
});

test("a later release that npm lists no predecessor for is refused, not proven against nothing", () => {
	assert.throws(() => chainPlan("0.6.1", FROZEN, { draft: true }), {
		message:
			"npm lists no release from 0.6.0 below 0.6.1; only 0.6.0 itself is a first release",
	});
});

test("main's tarball, still versioned 0.5.11, is proven as the 0.6.0 release it will ship as", () => {
	assert.equal(candidateVersion("0.5.11", FROZEN), "0.6.0");
	assert.deepEqual(chainPlan("0.5.11", FROZEN), {
		candidate: "0.6.0",
		releases: [],
		first: true,
	});
});

test("a frozen 0.5.x draft is refused by name", () => {
	assert.throws(() => chainPlan("0.5.12", FROZEN, { draft: true }), {
		message:
			"0.5.12 is below 0.6.0: the 0.5.x line is frozen and has no upgrade proof",
	});
});

test("a registry answer that is not a list of version strings is refused", () => {
	for (const bad of [null, "0.6.0", {}, ["0.6.0", 7]])
		assert.throws(
			() =>
				chainPlan(
					"0.6.0",
					/** @type {string[]} */ (/** @type {unknown} */ (bad)),
				),
			{
				message: `npm view prismalens versions returned ${JSON.stringify(bad)}, not a list of versions`,
			},
		);
});
