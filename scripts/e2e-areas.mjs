#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Linux browser runners' measured durations and the shadow plan's recall (#1419).
//   durations <dir>        writes apps/web/e2e/durations.json from the json reports under <dir>
//   fetch                  writes the durations main's latest full run recorded (its `e2e-durations` artifact)
//   recall <dir> <shadow>  the failed specs under <dir> the shadow plan (JSON) left out, to the job summary
//   listed <file>          fails when Playwright's --list report holds a test file no area runner (AREA_BINS) runs
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DURATIONS_FILE,
	failedSpecs,
	recordDurations,
	unplanned,
} from "./lib/e2e-areas.mjs";
import { writeJsonFormatted } from "./lib/write-json.mjs";

const ROOT = join(import.meta.dirname, "..");

/** The json reports under `dir` whose file name is `name`. */
const reports = (/** @type {string} */ dir, /** @type {string} */ name) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.filter((f) => f.endsWith(name))
		.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));

const [command, dir, shadowJson] = process.argv.slice(2);
if (command === "durations") {
	const durations = recordDurations(
		reports(String(dir), "playwright-main.json"),
		reports(String(dir), "playwright-basic.json"),
	);
	writeJsonFormatted([[join(ROOT, DURATIONS_FILE), durations]]);
	console.log(
		`${Object.keys(durations.specs).length} specs timed in ${DURATIONS_FILE}`,
	);
} else if (command === "fetch") {
	const run = execFileSync(
		"gh",
		[
			"run",
			"list",
			"--workflow",
			"ci.yml",
			"--branch",
			"main",
			"--event",
			"push",
			"--status",
			"success",
			"--limit",
			"1",
			"--json",
			"databaseId",
			"--jq",
			".[0].databaseId",
		],
		{ encoding: "utf8" },
	).trim();
	const tmp = mkdtempSync(join(tmpdir(), "e2e-durations-"));
	try {
		execFileSync(
			"gh",
			["run", "download", run, "-n", "e2e-durations", "-D", tmp],
			{ stdio: "inherit" },
		);
		writeJsonFormatted([
			[
				join(ROOT, DURATIONS_FILE),
				JSON.parse(readFileSync(join(tmp, "durations.json"), "utf8")),
			],
		]);
		console.log(`${DURATIONS_FILE} from run ${run}`);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
} else if (command === "recall") {
	/** @type {{ all?: string, specs?: string[], smoke?: { all?: string, specs?: string[] } }} */
	const shadow = JSON.parse(String(shadowJson));
	const failed = failedSpecs(reports(String(dir), "playwright-main.json"));
	const missed = shadow.specs
		? failed.filter((f) => !shadow.specs?.includes(f))
		: [];
	const line = shadow.all
		? `**Shadow plan:** every spec (${shadow.all}); ${failed.length} spec(s) failed a first attempt.`
		: `**Shadow plan:** ${shadow.specs?.length} specs; ${failed.length} spec(s) failed a first attempt, ${missed.length} outside the shadow plan${missed.length ? `: ${missed.join(", ")}` : ""}.`;
	const { smoke } = shadow;
	const smokeMissed = smoke?.specs
		? failed.filter((f) => !smoke.specs?.includes(f))
		: [];
	const lines = smoke
		? [
				line,
				smoke.all
					? `**Smoke candidate:** every spec (${smoke.all}).`
					: `**Smoke candidate:** ${smoke.specs?.length} specs; ${smokeMissed.length} failed spec(s) outside it${smokeMissed.length ? `: ${smokeMissed.join(", ")}` : ""}.`,
			]
		: [line];
	console.log(lines.join("\n"));
	writeFileSync(
		"shadow-recall.json",
		JSON.stringify({ shadow, failed, missed, smokeMissed }),
	);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n\n")}\n`);
} else if (command === "listed") {
	const missing = unplanned(
		[JSON.parse(readFileSync(String(dir), "utf8"))],
		JSON.parse(String(process.env.AREA_BINS)),
	);
	if (missing.length) {
		console.error(
			`::error::no area runner runs ${missing.join(", ")}: put the file under e2e/journeys or e2e/features`,
		);
		process.exit(1);
	}
	console.log("every listed test file is on an area runner");
} else {
	console.error(
		"usage: node scripts/e2e-areas.mjs durations <dir> | fetch | recall <dir> <shadow-json> | listed <file>",
	);
	process.exit(2);
}
