#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Linux browser runners' measured durations and a selected run's completeness (#1419).
//   durations <dir>        writes apps/web/e2e/durations.json from the json reports under <dir>
//   fetch                  writes the durations main's latest full run recorded (its `e2e-durations` artifact)
//   listed <file>          fails when Playwright's --list report holds a test file no area runner (AREA_BINS) runs
//                          and the selection (SELECTION), if any, does not name as skipped
//   ran <dir>              fails when the reports under <dir> lack a test the selected run planned; the job summary
//                          names what ran and what was skipped
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DURATIONS_FILE,
	recordDurations,
	unplanned,
	unrun,
} from "./lib/e2e-areas.mjs";
import { writeJsonFormatted } from "./lib/write-json.mjs";

const ROOT = join(import.meta.dirname, "..");

/** The json reports under `dir` whose file name is `name`. */
const reports = (/** @type {string} */ dir, /** @type {string} */ name) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.filter((f) => f.endsWith(name))
		.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));

/** What the plan selected, as ci.yml passes it; undefined on a full run. */
const selection = () =>
	process.env.SELECTION ? JSON.parse(process.env.SELECTION) : undefined;

const [command, dir] = process.argv.slice(2);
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
} else if (command === "ran") {
	const runners = JSON.parse(String(process.env.AREA_BINS));
	const { areas, specs, skipped } = selection();
	const read = (/** @type {string} */ runner, /** @type {string} */ name) => {
		const file = join(String(dir), `behaviour-e2e-${runner}`, name);
		return existsSync(file)
			? JSON.parse(readFileSync(file, "utf8"))
			: undefined;
	};
	const listing = read("1", "listed.json");
	const missing = listing
		? unrun({
				listing,
				runners,
				reports: Object.fromEntries(
					Object.keys(runners).map((id) => [
						id,
						{
							main: read(id, "playwright-main.json"),
							basic: read(id, "playwright-basic.json"),
						},
					]),
				),
			})
		: ["runner 1 sent no listing of the tests"];
	const list = (/** @type {string[]} */ files) =>
		files.map((f) => `- \`${f}\``).join("\n");
	const summary = [
		`**Selected browser run:** ${specs.length} of ${specs.length + skipped.length} spec files, for ${areas.join(", ") || "no area beyond core"}; every basic journey and reset scenario too.`,
		missing.length
			? `**Planned and not run:** ${missing.length}\n\n${list(missing)}`
			: "Every planned test ran.",
		`<details><summary>${skipped.length} spec files skipped here; the push to main runs them, and the \`full-ci\` label runs them on the next push</summary>\n\n${list(skipped)}\n\n</details>`,
	].join("\n\n");
	console.log(summary);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
	if (missing.length) {
		console.error(
			`::error::the selected run did not run ${missing.length} planned item(s): ${missing.slice(0, 5).join("; ")}`,
		);
		process.exit(1);
	}
} else if (command === "listed") {
	const missing = unplanned(
		[JSON.parse(readFileSync(String(dir), "utf8"))],
		JSON.parse(String(process.env.AREA_BINS)),
		selection()?.skipped,
	);
	if (missing.length) {
		console.error(
			`::error::no area runner runs ${missing.join(", ")}: put the file under e2e/journeys or e2e/features`,
		);
		process.exit(1);
	}
	console.log(
		"every listed test file is on an area runner or named as skipped",
	);
} else {
	console.error(
		"usage: node scripts/e2e-areas.mjs durations <dir> | fetch | listed <file> | ran <dir>",
	);
	process.exit(2);
}
