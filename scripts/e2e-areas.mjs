#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The e2e area map (packages/frontend/e2e/areas.json), recorded from a full run of the Linux browser suite.
//   record <dir>   writes it from the Playwright json reports under <dir> (e2e-browser.yml's `behaviour` job)
//   fetch          writes the one main's latest full run recorded (its `e2e-areas` artifact), to commit
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAP_FILE, recordMap } from "./lib/e2e-areas.mjs";
import { writeJsonFormatted } from "./lib/write-json.mjs";

const ROOT = join(import.meta.dirname, "..");

/** The json reports under `dir` whose file name is `name`. */
const reports = (/** @type {string} */ dir, /** @type {string} */ name) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.filter((f) => f.endsWith(name))
		.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));

const [command, arg] = process.argv.slice(2);
if (command === "record") {
	const map = recordMap(
		reports(String(arg), "playwright-main.json"),
		reports(String(arg), "playwright-basic.json"),
	);
	writeJsonFormatted([[join(ROOT, MAP_FILE), map]]);
	console.log(`${Object.keys(map.specs).length} specs recorded in ${MAP_FILE}`);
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
	const dir = mkdtempSync(join(tmpdir(), "e2e-areas-"));
	try {
		execFileSync("gh", ["run", "download", run, "-n", "e2e-areas", "-D", dir], {
			stdio: "inherit",
		});
		writeJsonFormatted([
			[
				join(ROOT, MAP_FILE),
				JSON.parse(readFileSync(join(dir, "areas.json"), "utf8")),
			],
		]);
		console.log(`${MAP_FILE} from run ${run}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
} else {
	console.error(
		"usage: node scripts/e2e-areas.mjs record <reports-dir> | fetch",
	);
	process.exit(2);
}
