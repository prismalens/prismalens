// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	assertHomeMarker,
	assertNothingOutside,
	assertServiceLogRotated,
	assertTopLevel,
	serviceLogSeed,
} from "./home-layout.mjs";

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "layout-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "logs"));
	return dir;
}

test("an unrotated, half-rotated or wrongly sliced service.log fails", async (t) => {
	const home = fixture(t);
	const seed = serviceLogSeed();
	const log = join(home, "logs", "service.log");
	const check = () => assertServiceLogRotated(home, seed, 50);
	writeFileSync(log, seed);
	await assert.rejects(check, {
		message: "logs/service.log.1 is missing: service.log was not rotated",
	});
	writeFileSync(`${log}.1`, seed.subarray(0, 8 * 1024 * 1024));
	await assert.rejects(check, {
		message: "logs/service.log.1 is not the seeded log's last 8 MB",
	});
	writeFileSync(`${log}.1`, seed.subarray(seed.length - 8 * 1024 * 1024));
	await assert.rejects(check, /logs\/service\.log size/);
	writeFileSync(log, "");
	await check();
});

test("a service.log whose copy is written before it is emptied passes once it is empty", async (t) => {
	const home = fixture(t);
	const seed = serviceLogSeed();
	const log = join(home, "logs", "service.log");
	writeFileSync(log, seed);
	setTimeout(
		() =>
			writeFileSync(`${log}.1`, seed.subarray(seed.length - 8 * 1024 * 1024)),
		100,
	);
	setTimeout(() => truncateSync(log), 300);
	await assertServiceLogRotated(home, seed);
});

test("a .prismalens, prismalens or PrismaLens name under the sentinel fails, by path", (t) => {
	const sentinel = fixture(t);
	mkdirSync(join(sentinel, "home", ".prismalens"), { recursive: true });
	mkdirSync(join(sentinel, "appdata", "PrismaLens"), { recursive: true });
	writeFileSync(join(sentinel, "home", "prismalens-x"), "");
	assert.throws(
		() => assertNothingOutside(sentinel),
		(error) => {
			assert.deepEqual(error.actual, [
				"appdata/PrismaLens",
				"home/.prismalens",
				"home/prismalens-x",
			]);
			return true;
		},
	);
});

test("an undeclared top-level name in the home fails", (t) => {
	const home = fixture(t);
	writeFileSync(join(home, "stray.txt"), "");
	assert.throws(
		() => assertTopLevel(home),
		(error) => {
			assert.deepEqual(error.actual, ["stray.txt"]);
			return true;
		},
	);
});

test("home.json with another port, creator or an extra key fails", (t) => {
	const home = fixture(t);
	const marker = {
		format: 1,
		instanceId: "0b1c2d3e-0000-4000-8000-000000000000",
		port: 6473,
		createdBy: "1.2.3",
		createdAt: "2026-01-01T00:00:00.000Z",
	};
	const at = Date.parse(marker.createdAt);
	const expected = { version: "1.2.3", from: at, to: at };
	const put = (value) =>
		writeFileSync(
			join(home, "home.json"),
			`${JSON.stringify(value, null, "\t")}\n`,
		);
	put(marker);
	assertHomeMarker(home, expected);
	for (const wrong of [
		{ ...marker, port: 3102 },
		{ ...marker, createdBy: "unknown" },
		{ ...marker, extra: true },
	]) {
		put(wrong);
		assert.throws(() => assertHomeMarker(home, expected), /home\.json/);
	}
});
