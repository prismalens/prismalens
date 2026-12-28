#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Fails when a word of the removed incident, alert and investigation features appears outside the
// allowed paths. The baseline holds the lines still to be renamed; it only shrinks.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const WORDS = [
	String.raw`\bincidents?(?![a-z])`,
	"[a-z]Incident",
	"incident[-_]",
	"alert[-_ ]?(manager|source|mapping|payload)",
	"alerts?[- ]started",
	String.raw`\b(an|the|new|test|firing) alert\b`,
	String.raw`\balerts\b(?=[ ,]*(and|,)? ?incidents)`,
	String.raw`/api/(alerts|events|webhooks|incidents)\b`,
	"[\"'`]/incidents\\b",
	String.raw`EventList(Panel|View)?\b`,
	String.raw`attention\.away`,
	"/attention/away",
	"timeline_(entries|read)",
	String.raw`service[- ]checks?\b`,
	String.raw`\bserviceId\b`,
	String.raw`\bServiceTier`,
	String.raw`\bincidentId\b`,
	"auto_(critical|tier)|alert_threshold|re_trigger",
	"hypothes[ie]s",
	"(webhook-thread|incident-panel)",
	"investigation",
	"root_?cause",
	"when_?asks",
	String.raw`\brunbook(s|Id)?["']?: `,
	"finding_ready",
].join("|");

const BASELINE = "scripts/removed-words.baseline.json";

/** Paths where the words are history. */
const ALLOWED = [
	// History and third-party text.
	"packages/@prismalens/database/prisma/sqlite/schema/**/migration.sql",
	"apps/runtime/src/store/migrator/**",
	"**/CHANGELOG.md",
	"LICENSE",
	"**/LICENSE",
	"apps/desktop/licences/**",
	"CODE_OF_CONDUCT.md",
	"pnpm-lock.yaml",
	"**/npm-shrinkwrap.json",
	"**/*.tsbuildinfo",
	"scripts/fixtures/release-v*.json",
	// The check itself.
	"scripts/check-removed-words*",
	BASELINE,
];

/** Single lines that must stay: the word is not the product's. */
const ALLOWED_LINES = [
	// A token of the person's own is never passed on.
	["apps/runtime/src/agents/engine/launch/policy.ts", /ALERTMANAGER_TOKEN/],
	[
		"apps/runtime/src/agents/harness/harness.service.spec.ts",
		/ALERTMANAGER_TOKEN/,
	],
	// What a published release said, and the longest migration path one shipped.
	["scripts/release-notes.test.mjs", /Investigation and run views/],
	[
		"scripts/check-artifact.test.mjs",
		/20261007135949_investigation_kind_agent_mode/,
	],
	// The table a released 0.5 home keeps its threads in; goes with that proof after 0.6.0.
	["scripts/predecessor-upgrade-proof.mjs", /^\tinvestigations: \{$/],
	// The ARIA alert role and the alert dialog.
	["*", /\balert dialog\b/],
	["*", /(as|in|without) an alert (with its message|and retries|when submit)/],
];

const WORD = new RegExp(WORDS, "i");

/** The line without its allowed matches: another removed word on it still counts. */
const stillUses = (file, text) =>
	WORD.test(
		ALLOWED_LINES.reduce(
			(rest, [at, line]) =>
				at === "*" || at === file
					? rest.replace(new RegExp(line.source, "g"), "")
					: rest,
			text,
		),
	);

/** Matching lines per tracked file under `root`. */
export function removedWords(root) {
	const found = spawnSync(
		"git",
		[
			"grep",
			"-n",
			"-z",
			"-I",
			"-i",
			"-P",
			WORDS,
			"--",
			".",
			...ALLOWED.map((path) => `:(exclude,glob)${path}`),
		],
		{ cwd: root, encoding: "utf8", windowsHide: true },
	);
	// git grep exits 1 when nothing matches.
	if (found.status !== 0 && found.status !== 1)
		throw new Error(`git grep failed: ${found.stderr || found.error}`);
	const counts = {};
	for (const line of found.stdout.split("\n").filter(Boolean)) {
		const [file, , text] = line.split("\0");
		if (stillUses(file, text ?? "")) counts[file] = (counts[file] ?? 0) + 1;
	}
	return counts;
}

/** One line per file that has more matching lines than its baseline. */
export function problems(counts, baseline) {
	return Object.entries(counts)
		.filter(([file, count]) => count > (baseline[file] ?? 0))
		.map(
			([file, count]) =>
				`${file}: ${count} line(s) use a removed word, ${baseline[file] ?? 0} allowed`,
		);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const root = process.cwd();
	const counts = removedWords(root);
	const path = join(root, BASELINE);
	if (process.argv.includes("--write")) {
		writeFileSync(path, `${JSON.stringify(counts, null, "\t")}\n`);
	} else {
		const baseline = existsSync(path)
			? JSON.parse(readFileSync(path, "utf8"))
			: {};
		const found = problems(counts, baseline);
		if (found.length) {
			console.error(
				`${found.join("\n")}\nFind them: git grep -niP <word>. ${BASELINE} never grows.`,
			);
			process.exit(1);
		}
		console.log("removed words: ok");
	}
}
