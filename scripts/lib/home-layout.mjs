// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What a fresh packed home may hold after a run; scripts/packed-layout.mjs checks it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The home's top-level names. A new writer adds its folder to the layout, not only here. */
export const HOME_TOP_LEVEL = Object.freeze([
	"home.json",
	"config",
	"secrets",
	"data",
	"agents",
	"repos",
	"worktrees",
	"state",
	"cache",
	"logs",
	"run",
	"tmp",
]);

export const SERVICE_LOG_CAP = 8 * 1024 * 1024;

/** 9 MB whose every line differs, so a wrong slice of it never equals the kept tail. */
export function serviceLogSeed() {
	const lines = [];
	for (let i = 0; i < 9 * 16384; i++)
		lines.push(`${String(i).padStart(8, "0")} ${"x".repeat(54)}\n`);
	return Buffer.from(lines.join(""));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `home.json` byte for byte; the id and time are generated, so their shape and window are checked.
 * @param {string} home
 * @param {{ version: string, from: number, to: number }} expected
 */
export function assertHomeMarker(home, { version, from, to }) {
	const raw = readFileSync(join(home, "home.json"), "utf8");
	const { instanceId, createdAt } = JSON.parse(raw);
	const exact = {
		format: 1,
		instanceId,
		port: 6473,
		createdBy: version,
		createdAt,
	};
	assert.equal(raw, `${JSON.stringify(exact, null, "\t")}\n`, "home.json");
	assert.match(instanceId, UUID, "home.json instanceId");
	const at = Date.parse(createdAt);
	assert.equal(new Date(at).toISOString(), createdAt, "home.json createdAt");
	assert.ok(at >= from && at <= to, `home.json createdAt ${createdAt}`);
}

export function assertTopLevel(/** @type {string} */ home) {
	const extra = readdirSync(home).filter((n) => !HOME_TOP_LEVEL.includes(n));
	assert.deepEqual(extra.sort(), [], "undeclared top-level names in the home");
}

export function assertHomeMode(
	/** @type {string} */ home,
	platform = process.platform,
) {
	if (platform === "win32") return;
	assert.equal(statSync(home).mode & 0o777, 0o700, "home mode");
}

/** No `.prismalens*`, `prismalens*` or `PrismaLens` name anywhere under `sentinel`. */
export function assertNothingOutside(/** @type {string} */ sentinel) {
	const found = readdirSync(sentinel, { recursive: true, encoding: "utf8" })
		.map((p) => relative(sentinel, join(sentinel, p)).replaceAll("\\", "/"))
		.filter((p) => /^\.?prismalens/i.test(p.split("/").at(-1) ?? ""));
	assert.deepEqual(found.sort(), [], "written outside the home");
}

/**
 * `logs/service.log.1` holds the seed's last 8 MB and `service.log` starts over. Start-up rotates
 * in the background and empties the log last, so this waits up to `waitMs` for that.
 */
export async function assertServiceLogRotated(
	/** @type {string} */ home,
	/** @type {Buffer} */ seed,
	waitMs = 10_000,
) {
	const log = join(home, "logs", "service.log");
	const deadline = Date.now() + waitMs;
	while (statSync(log).size !== 0 && Date.now() < deadline) await sleep(50);
	const kept = readdirSync(join(home, "logs")).includes("service.log.1")
		? readFileSync(`${log}.1`)
		: null;
	assert.ok(kept, "logs/service.log.1 is missing: service.log was not rotated");
	assert.equal(kept.length, SERVICE_LOG_CAP, "logs/service.log.1 size");
	assert.ok(
		kept.equals(seed.subarray(seed.length - SERVICE_LOG_CAP)),
		"logs/service.log.1 is not the seeded log's last 8 MB",
	);
	assert.equal(statSync(log).size, 0, "logs/service.log size");
}
