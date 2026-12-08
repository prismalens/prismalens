// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One positioning source (.github/positioning.json) for the npm keywords, the repo description and its topics. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	keywordDrift,
	repoDrift,
	syncKeywords,
	topicArgs,
} from "./positioning.mjs";

const source = {
	description: "Runs your coding agents in threads.",
	npmKeywords: ["coding-agents", "incident-response"],
	topics: ["alertmanager", "coding-agents"],
};

/** A checkout holding the positioning source and the published package's manifest. */
function checkout(keywords) {
	const root = mkdtempSync(join(tmpdir(), "positioning-"));
	mkdirSync(join(root, ".github"));
	mkdirSync(join(root, "packages", "cli"), { recursive: true });
	writeFileSync(
		join(root, ".github", "positioning.json"),
		JSON.stringify(source),
	);
	writeFileSync(
		join(root, "packages", "cli", "package.json"),
		`${JSON.stringify({ name: "prismalens", keywords, version: "1.0.0" }, null, "\t")}\n`,
	);
	return root;
}

test("keywordDrift is empty when the npm keywords match the source in order", () => {
	assert.deepEqual(
		keywordDrift(checkout(["coding-agents", "incident-response"])),
		[],
	);
});

test("keywordDrift names the keywords the package adds and lacks against the source", () => {
	assert.deepEqual(keywordDrift(checkout(["coding-agents", "sre"])), [
		'packages/cli/package.json keywords drift from .github/positioning.json npmKeywords: extra "sre"; missing "incident-response". Run node scripts/positioning.mjs sync',
	]);
});

test("keywordDrift fails a reordered list, since sync writes the source's order", () => {
	assert.deepEqual(
		keywordDrift(checkout(["incident-response", "coding-agents"])),
		[
			"packages/cli/package.json keywords drift from .github/positioning.json npmKeywords: order differs. Run node scripts/positioning.mjs sync",
		],
	);
});

test("syncKeywords writes the source's keywords and keeps the manifest's other fields and tab indent", () => {
	const root = checkout(["sre"]);
	syncKeywords(root);
	assert.equal(
		readFileSync(join(root, "packages", "cli", "package.json"), "utf8"),
		'{\n\t"name": "prismalens",\n\t"keywords": [\n\t\t"coding-agents",\n\t\t"incident-response"\n\t],\n\t"version": "1.0.0"\n}\n',
	);
	assert.deepEqual(keywordDrift(root), []);
});

test("repoDrift is empty when the live description and topics match, topics in any order", () => {
	assert.deepEqual(
		repoDrift(source, {
			description: "Runs your coding agents in threads.",
			topics: ["coding-agents", "alertmanager"],
		}),
		[],
	);
});

test("repoDrift names a changed description and each extra and missing topic", () => {
	assert.deepEqual(
		repoDrift(source, {
			description: "Incident response.",
			topics: ["coding-agents", "sre"],
		}),
		[
			'repo description is "Incident response.", .github/positioning.json says "Runs your coding agents in threads."',
			'repo topics drift from .github/positioning.json: extra "sre"; missing "alertmanager"',
		],
	);
});

test("topicArgs sets the description and replaces the topics with the source's", () => {
	assert.deepEqual(topicArgs("o/r", source, ["coding-agents", "sre"]), [
		"repo",
		"edit",
		"o/r",
		"--description",
		"Runs your coding agents in threads.",
		"--add-topic",
		"alertmanager,coding-agents",
		"--remove-topic",
		"sre",
	]);
});
