#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Fails when a word of the removed incident and alert features appears outside the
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
].join("|");

const BASELINE = "scripts/removed-words.baseline.json";

/** Paths where the words are history, or what a test proves gone. */
const ALLOWED = [
	// History and third-party text.
	"packages/@prismalens/database/prisma/sqlite/schema/**/migration.sql",
	"packages/@prismalens/database/src/migrator/**",
	"**/CHANGELOG.md",
	"LICENSE",
	"**/LICENSE",
	"packages/desktop/licences/**",
	"CODE_OF_CONDUCT.md",
	"pnpm-lock.yaml",
	"**/npm-shrinkwrap.json",
	"**/*.tsbuildinfo",
	"scripts/fixtures/release-v*.json",
	// The check itself.
	"scripts/check-removed-words*",
	BASELINE,
	// Assert that a retired route, tool or field is gone.
	"scripts/packed-smoke.sh",
	"packages/api/src/modules/gateway/gateway.service.int.spec.ts",
	"packages/api/src/modules/openapi/thread-route-wire.spec.ts",
	"packages/api/src/modules/threads/threads.feed.spec.ts",
	"packages/api/src/modules/schedules/schedules.service.int.spec.ts",
	"packages/api/src/infrastructure/dispatch/investigation-run.ts",
	"packages/api/src/infrastructure/dispatch/investigation-run-lifecycle.spec.ts",
	"packages/frontend/e2e/journeys/first-use.spec.ts",
	"packages/frontend/e2e/journeys/fresh-workspace.ts",
	"packages/frontend/src/components/shell/ThreadSearch.test.tsx",
	// An agent's own Alertmanager commands, and transcripts recorded before the removal.
	"packages/@prismalens/engine/src/launch/policy.ts",
	"packages/@prismalens/engine/src/adapter/acp-adapter.test.ts",
	"packages/frontend/src/lib/run-asks.test.ts",
	"packages/frontend/src/lib/investigation-events.test.ts",
	"packages/frontend/src/lib/__fixtures__/**",
	"scripts/fakes/sessions/**",
];

/** Single lines that must stay: they read data an older version stored, or the word is not the product's. */
const ALLOWED_LINES = [
	// Old transcripts hold these tool names and report fields.
	[
		"packages/@prismalens/contracts/src/schemas/investigation-values.ts",
		/"hypothes(is_record|es)"/,
	],
	// Refuses a schedule that still names a service.
	["packages/@prismalens/contracts/src/schemas/schedule.ts", /serviceId: z/],
	["packages/@prismalens/contracts/src/schemas/schedule.test.ts", /serviceId/],
	[
		"packages/frontend/e2e/journeys/schedules.spec.ts",
		/not\.toHaveProperty\("serviceId"\)/,
	],
	// An old draft scope is refused, and an old trigger type or removal still reads.
	[
		"packages/@prismalens/contracts/src/schemas/composer.test.ts",
		/new:incident:/,
	],
	["packages/api/src/modules/attention/handover.spec.ts", /auto_critical/],
	[
		"packages/api/src/modules/investigations/investigations-ask.controller.spec.ts",
		/auto_critical/,
	],
	[
		"packages/api/src/modules/run-workspaces/run-workspaces.service.spec.ts",
		/serviceId: "old"/,
	],
	[
		"packages/frontend/src/components/run/trigger-types.test.ts",
		/auto_critical|alert_threshold|re_trigger/,
	],
	[
		"packages/frontend/src/components/thread/ThreadPage.composer.test.tsx",
		/auto_critical/,
	],
	// The stored mode of a run's context, still written for every run.
	["*", /mode: "service-check"|toBe\("service-check"\)/],
	[
		"packages/@prismalens/contracts/src/schemas/investigation.test.ts",
		/service-check (mode|context)/,
	],
	// An agent's own Alertmanager token is never passed on.
	[
		"packages/api/src/core/harness/harness.service.spec.ts",
		/ALERTMANAGER_TOKEN/,
	],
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
