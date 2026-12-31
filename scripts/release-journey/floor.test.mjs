// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { journeyFloorProblem } from "./lib.mjs";

const REFUSAL = "release journey starts at 0.6.0; 0.5.x has no upgrade path";
const JOURNEY = pathToFileURL(join(import.meta.dirname, "journey.mjs")).href;

test("journeyFloorProblem refuses 0.5.11, 0.5.7-nightly.3 and v0.5.11 with the floor message", () => {
	assert.equal(journeyFloorProblem("0.5.11"), REFUSAL);
	assert.equal(journeyFloorProblem("0.5.7-nightly.3"), REFUSAL);
	assert.equal(journeyFloorProblem("v0.5.11"), REFUSAL);
});

test("journeyFloorProblem passes 0.6.0, 0.6.0-nightly.4, 1.0.0 and an unpinned run", () => {
	assert.equal(journeyFloorProblem("0.6.0"), null);
	assert.equal(journeyFloorProblem("0.6.0-nightly.4"), null);
	assert.equal(journeyFloorProblem("1.0.0"), null);
	assert.equal(journeyFloorProblem(undefined), null);
});

test("journeyFloorProblem refuses a pin that is not major.minor.patch", () => {
	assert.equal(
		journeyFloorProblem("0.6"),
		"the pinned version '0.6' is not major.minor.patch",
	);
});

/** runJourney with a platform whose every step records itself, under a scratch home. */
function runPinned(version) {
	const dir = mkdtempSync(join(tmpdir(), "pl-journey-floor-"));
	const home = join(dir, "home");
	const marks = join(dir, "marks");
	mkdirSync(home);
	mkdirSync(marks);
	const script = `
		import { writeFileSync } from "node:fs";
		import { join } from "node:path";
		import { runJourney } from ${JSON.stringify(JOURNEY)};
		const mark = (name) => () => {
			writeFileSync(join(${JSON.stringify(marks)}, name), "");
			throw new Error("the platform was reached: " + name);
		};
		await runJourney({
			os: "stub",
			installs: ["stub"],
			preflight: mark("preflight"),
			install: mark("install"),
		});
	`;
	const r = spawnSync(
		process.execPath,
		["--input-type=module", "-e", script, "--", "--version", version],
		{
			env: {
				...process.env,
				HOME: home,
				USERPROFILE: home,
				APPDATA: join(dir, "appdata"),
				LOCALAPPDATA: join(dir, "localappdata"),
				XDG_CONFIG_HOME: join(dir, "xdg-config"),
				XDG_DATA_HOME: join(dir, "xdg-data"),
				XDG_STATE_HOME: join(dir, "xdg-state"),
				XDG_CACHE_HOME: join(dir, "xdg-cache"),
				PRISMALENS_HOME: undefined,
			},
			encoding: "utf8",
			timeout: 60_000,
			windowsHide: true,
		},
	);
	return {
		r,
		marks: readdirSync(marks),
		homeEntries: readdirSync(home),
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

for (const version of ["0.5.11", "0.5.7-nightly.3"]) {
	test(`runJourney --version ${version} exits 1 with the floor message before any folder, install or process`, () => {
		const run = runPinned(version);
		try {
			assert.equal(run.r.status, 1, `${run.r.stdout}${run.r.stderr}`);
			assert.equal(run.r.stderr.trim(), REFUSAL);
			assert.equal(run.r.stdout.trim(), "");
			assert.deepEqual(run.marks, []);
			assert.deepEqual(run.homeEntries, []);
		} finally {
			run.cleanup();
		}
	});
}
