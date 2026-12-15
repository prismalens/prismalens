#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseVersion } from "./release.mjs";

const CLAUDE = "@agentclientprotocol/claude-agent-acp";
const CODEX = "@agentclientprotocol/codex-acp";

const LATEST = { [CLAUDE]: "0.109.0", [CODEX]: "2.12.1" };

const published = (adapters = { ...LATEST }) => ({
	version: "1.2.9",
	prismalens: { adapters },
});

test("returns null when both adapters match the published ones", () => {
	assert.equal(releaseVersion(published(), { ...LATEST }), null);
});

for (const [title, latest] of [
	["the Claude adapter changes", { ...LATEST, [CLAUDE]: "0.110.0" }],
	["the Codex adapter changes", { ...LATEST, [CODEX]: "2.12.2" }],
	["both adapters change", { [CLAUDE]: "0.110.0", [CODEX]: "2.13.0" }],
]) {
	test(`returns the next patch version when ${title}`, () => {
		assert.equal(releaseVersion(published(), latest), "1.2.10");
	});
}

for (const [title, manifest] of [
	["prismalens", { version: "1.2.9" }],
	["prismalens.adapters", { version: "1.2.9", prismalens: {} }],
	["the Claude adapter", published({ [CODEX]: LATEST[CODEX] })],
	["the Codex adapter", published({ [CLAUDE]: LATEST[CLAUDE] })],
]) {
	test(`returns the next patch version when the manifest lacks ${title}`, () => {
		assert.equal(releaseVersion(manifest, { ...LATEST }), "1.2.10");
	});
}

// The error names the refused value, so an unrelated TypeError cannot pass.
const refuses = (manifest, latest, bad) =>
	assert.throws(
		() => releaseVersion(manifest, latest),
		(error) => error instanceof Error && error.message.includes(bad),
	);

for (const bad of ["1.2", "v1.2.9", "1.2.9.1", "1.2.9-beta.1", "1.2.x"]) {
	test(`refuses the published package version ${bad}`, () => {
		refuses({ ...published(), version: bad }, { ...LATEST }, bad);
	});
}

for (const [vendor, name] of [
	["Claude", CLAUDE],
	["Codex", CODEX],
]) {
	for (const bad of ["^3.0.0", "3.0", "latest"]) {
		test(`refuses the latest ${vendor} adapter version ${bad}`, () => {
			refuses(published(), { ...LATEST, [name]: bad }, bad);
		});

		test(`refuses the published ${vendor} adapter version ${bad}`, () => {
			refuses(published({ ...LATEST, [name]: bad }), { ...LATEST }, bad);
		});
	}
}
