#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// One positioning source, .github/positioning.json: the published package's npm keywords, the repo
// description and the repo topics (they drifted apart once, see #1352). Edit the source, then:
//   node scripts/positioning.mjs sync          writes packages/cli/package.json keywords
//   node scripts/positioning.mjs sync --repo   also sets the live description and topics (needs repo admin)
//   node scripts/positioning.mjs check         fails on drift in the checkout (docs-check runs it)
//   node scripts/positioning.mjs check --repo  also fails on drift in the live repo (health.yml runs it)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SOURCE = ".github/positioning.json";
const MANIFEST = "packages/cli/package.json";

/** @typedef {{ description: string, npmKeywords: string[], topics: string[] }} Positioning */

/** @param {string} root @returns {Positioning} */
export const readSource = (root) =>
	JSON.parse(readFileSync(join(root, SOURCE), "utf8"));

/** What `have` adds and lacks against `want`, as one clause, or "" when they hold the same items. */
function setDrift(/** @type {string[]} */ want, /** @type {string[]} */ have) {
	const extra = have.filter((t) => !want.includes(t));
	const missing = want.filter((t) => !have.includes(t));
	return [
		...(extra.length ? [`extra ${extra.map((t) => `"${t}"`).join(", ")}`] : []),
		...(missing.length
			? [`missing ${missing.map((t) => `"${t}"`).join(", ")}`]
			: []),
	].join("; ");
}

/** @param {string} root @returns {string[]} */
export function keywordDrift(root) {
	const want = readSource(root).npmKeywords;
	const have =
		JSON.parse(readFileSync(join(root, MANIFEST), "utf8")).keywords ?? [];
	const drift =
		setDrift(want, have) ||
		(JSON.stringify(want) === JSON.stringify(have) ? "" : "order differs");
	return drift
		? [
				`${MANIFEST} keywords drift from ${SOURCE} npmKeywords: ${drift}. Run node scripts/positioning.mjs sync`,
			]
		: [];
}

/** @param {string} root */
export function syncKeywords(root) {
	const file = join(root, MANIFEST);
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	manifest.keywords = readSource(root).npmKeywords;
	writeFileSync(file, `${JSON.stringify(manifest, null, "\t")}\n`);
}

/**
 * @param {Positioning} source
 * @param {{ description: string, topics: string[] }} live
 * @returns {string[]}
 */
export function repoDrift(source, live) {
	const topics = setDrift(source.topics, live.topics);
	return [
		...(live.description === source.description
			? []
			: [
					`repo description is "${live.description}", ${SOURCE} says "${source.description}"`,
				]),
		...(topics ? [`repo topics drift from ${SOURCE}: ${topics}`] : []),
	];
}

/** The `gh` arguments that make the live repo match the source. */
export function topicArgs(
	/** @type {string} */ repo,
	/** @type {Positioning} */ source,
	/** @type {string[]} */ liveTopics,
) {
	const extra = liveTopics.filter((t) => !source.topics.includes(t));
	return [
		"repo",
		"edit",
		repo,
		"--description",
		source.description,
		"--add-topic",
		source.topics.join(","),
		...(extra.length ? ["--remove-topic", extra.join(",")] : []),
	];
}

/** @param {string} repo */
function liveRepo(repo) {
	const gh = (/** @type {string[]} */ args) =>
		execFileSync("gh", args, { encoding: "utf8" });
	return JSON.parse(
		gh(["api", `repos/${repo}`, "--jq", "{description, topics}"]),
	);
}

if (import.meta.main) {
	const root = dirname(import.meta.dirname);
	const [command, flag] = process.argv.slice(2);
	const { env } = process;
	const repo = env.REPO || "prismalens/prismalens";
	if (command === "sync") {
		syncKeywords(root);
		if (flag === "--repo")
			execFileSync(
				"gh",
				topicArgs(repo, readSource(root), liveRepo(repo).topics),
				{ stdio: "inherit" },
			);
	} else if (command === "check") {
		const problems = [
			...keywordDrift(root),
			...(flag === "--repo" ? repoDrift(readSource(root), liveRepo(repo)) : []),
		];
		if (problems.length) {
			console.error(problems.join("\n"));
			process.exit(1);
		}
		console.log(`positioning: matches ${SOURCE}`);
	} else {
		console.error("usage: positioning.mjs sync|check [--repo]");
		process.exit(2);
	}
}
