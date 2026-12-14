#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A fresh packed home contains exactly the declared layout and nothing is written outside it.
 * Boots the installed tarball with the user's home and data folders pointed at an empty
 * sentinel, runs one alert to its report, then restarts over a 9 MB service.log.
 *
 * Usage: packed-layout.mjs <dir-with-tarball>   (PRISMALENS_TARBALL overrides)
 * Env: PACKED_INTAKE_AGENT=fake (CI) runs the scripted agent; "live" (default) runs the
 * `opencode` on PATH, with PRISMALENS_HARNESS_MODEL naming a free model. PACKED_INTAKE_PORT.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentinelEnv } from "./home-sentinel.mjs";
import {
	deliver,
	ended,
	eventually,
	incidentsFor,
	newAlert,
	runStartedFor,
	scriptedSession,
	serviceWithRepo,
} from "./journeys/lib.mjs";
import {
	findTarball,
	openPackedTarget,
	packedConfig,
} from "./journeys/targets/packed.mjs";
import {
	assertHomeMarker,
	assertHomeMode,
	assertNothingOutside,
	assertServiceLogRotated,
	assertTopLevel,
	serviceLogSeed,
} from "./lib/home-layout.mjs";
import { tarballVersion } from "./lib/launcher-mirror.mjs";
import { targetGuard } from "./lib/target-guard.mjs";
import { threadPath } from "./lib/thread-paths.mjs";

const SERVICE = "packed-layout";
const log = (/** @type {string} */ message) =>
	console.log(`[packed-layout] ${message}`);

async function oneRun(
	/** @type {import("./journeys/types.mjs").Target} */ app,
) {
	await serviceWithRepo(app, SERVICE);
	const alert = newAlert(
		{
			alertname: `LayoutProbe${scriptedSession(app, "intake")}`,
			severity: "critical",
			service: SERVICE,
		},
		{ description: "The webhook answers 500 on an empty token file." },
	);
	await deliver(app, alert, "firing");
	const [incident] = await eventually(
		() => incidentsFor(app, alert),
		(found) => found.length === 1,
		"the incident",
	);
	const { id } = await runStartedFor(app, incident);
	const run = await eventually(
		async () => {
			const body = await app.api(threadPath(id));
			return body.investigation ?? body;
		},
		ended,
		`run ${id} to end`,
		app.runTimeoutMs,
	);
	assert.equal(run.status, "completed", `run ${id}: ${run.error ?? ""}`);
	log(`OK   run ${id} completed`);
}

async function main(
	/** @type {ReturnType<typeof targetGuard>} */ guard,
	/** @type {string} */ root,
) {
	const config = packedConfig(process.env);
	const tgz = findTarball(process.argv[2], process.env);
	const sentinel = join(root, "sentinel");
	// The OS temp stays: the product's outside-home probes are allowed there.
	const { TMPDIR, TEMP, TMP, ...homes } = sentinelEnv(sentinel);
	const env = {
		...homes,
		CODEX_HOME: join(sentinel, "codex"),
		CLAUDE_CONFIG_DIR: join(sentinel, "claude"),
		PRISMALENS_HARNESS: process.env.PRISMALENS_HARNESS ?? "opencode",
	};
	for (const dir of Object.values(homes)) mkdirSync(dir, { recursive: true });

	const from = Date.now();
	const app = await guard.adopt(
		await openPackedTarget({ ...config, tgz, env }, log),
	);
	const home = /** @type {string} */ (app.workspace);
	const marker = { version: tarballVersion(tgz), from, to: Date.now() };
	assertHomeMarker(home, marker);
	log("OK   home.json is exact on first boot");

	await oneRun(app);

	const seed = serviceLogSeed();
	mkdirSync(join(home, "logs"), { recursive: true });
	writeFileSync(join(home, "logs", "service.log"), seed);
	await app.restart();
	assertServiceLogRotated(home, seed);
	log("OK   the seeded service.log was rotated to .1");

	await app.stop?.();
	assertHomeMarker(home, marker);
	assertHomeMode(home);
	assertTopLevel(home);
	log("OK   every top-level name in the home is declared");
	assertNothingOutside(sentinel);
	log("OK   nothing named prismalens under the sentinel");
	console.log("PACKED LAYOUT OK");
}

const guard = targetGuard();
const root = mkdtempSync(join(tmpdir(), "pl-layout-"));
const finish = async (/** @type {number} */ code) => {
	await guard.cleanup(code);
	// Windows frees a killed tree's handles a moment after it exits.
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
};
process.on("SIGINT", () => void finish(130));
process.on("SIGTERM", () => void finish(143));
main(guard, root)
	.then(() => finish(0))
	.catch((error) => {
		console.error(`LAYOUT FAIL: ${error?.stack ?? error}`);
		return finish(1);
	});
