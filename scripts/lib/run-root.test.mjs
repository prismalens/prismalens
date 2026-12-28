// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LIB = JSON.stringify(new URL("./run-root.mjs", import.meta.url).href);
const CLI = fileURLToPath(new URL("../run-root.mjs", import.meta.url));
const WAIT = 'console.log("ready"); setInterval(() => {}, 1000);';

/** A fresh OS temp for the processes below, holding two things no reap may touch. */
function scratch() {
	const temp = mkdtempSync(join(tmpdir(), "pl-reap-"));
	mkdirSync(join(temp, "prismalens-test-caller"));
	writeFileSync(join(temp, "keep.txt"), "x");
	const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp };
	delete env.PRISMALENS_TEST_ROOT;
	return { temp, env };
}
const KEPT = ["keep.txt", "prismalens-test-caller"];
const node = (code) => ["--input-type=module", "-e", code];

/** Starts a process and resolves once it prints "ready". */
async function start(args, env) {
	const child = spawn(process.execPath, args, {
		env,
		stdio: ["ignore", "pipe", "inherit"],
		windowsHide: true,
	});
	await once(child.stdout, "data");
	return child;
}
async function end(child, signal = "SIGKILL") {
	const closed = once(child, "close");
	child.kill(signal);
	await closed;
}
/** The next run: makes a root (which reaps first) and removes its own. */
function nextRun(env) {
	const run = spawnSync(
		process.execPath,
		node(`import { createRunRoot } from ${LIB}; createRunRoot().remove();`),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
}
const owner = node(
	`import { createRunRoot } from ${LIB}; createRunRoot(); ${WAIT}`,
);
const rootsIn = (temp) =>
	readdirSync(temp)
		.filter((name) => !KEPT.includes(name))
		.sort();

test("the next run leaves a live run's root and removes it once that run is killed", async () => {
	const { temp, env } = scratch();
	const child = await start(owner, env);
	const live = rootsIn(temp);
	assert.equal(live.length, 2);
	assert.equal(live[1], `${live[0]}.lock`);
	nextRun(env);
	assert.deepEqual(rootsIn(temp), live);
	await end(child);
	assert.deepEqual(rootsIn(temp), live);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a killed run's root stays while a process that holds it lives", async () => {
	const { temp, env } = scratch();
	const first = await start(owner, env);
	const live = rootsIn(temp);
	const worker = await start(
		node(
			`import { holdRunRoot } from ${LIB}; holdRunRoot(${JSON.stringify(join(temp, live[0]))}); ${WAIT}`,
		),
		env,
	);
	await end(first);
	nextRun(env);
	assert.deepEqual(rootsIn(temp), live);
	await end(worker);
	nextRun(env);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("a process that ends by itself removes the root it owns", () => {
	const { temp, env } = scratch();
	const run = spawnSync(
		process.execPath,
		node(`import { ownRunRoot } from ${LIB}; ownRunRoot();`),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("run-root.mjs passes on its command's exit code and removes the root", () => {
	const { temp, env } = scratch();
	const run = spawnSync(
		process.execPath,
		[CLI, process.execPath, "-e", "process.exit(3)"],
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 3, run.stderr);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test("Vitest's global teardown removes its root and restores the environment", () => {
	const { temp, env } = scratch();
	const setup = JSON.stringify(
		new URL("../../vitest.home.global.mts", import.meta.url).href,
	);
	const run = spawnSync(
		process.execPath,
		node(
			`import setup from ${setup}; const teardown = setup(); teardown(); console.log(JSON.stringify([process.env.TMPDIR, process.env.PRISMALENS_TEST_ROOT ?? null]));`,
		),
		{ env, encoding: "utf8", windowsHide: true },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(JSON.parse(run.stdout), [temp, null]);
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

// Windows ends a killed process without running its handlers; the reap above covers it.
const posix = {
	skip: process.platform === "win32" && "no POSIX signals on Windows",
};

test("a cancelled process removes the root it owns", posix, async () => {
	const { temp, env } = scratch();
	const child = await start(
		node(`import { ownRunRoot } from ${LIB}; ownRunRoot(); ${WAIT}`),
		env,
	);
	await end(child, "SIGTERM");
	assert.equal(child.signalCode, "SIGTERM");
	assert.deepEqual(readdirSync(temp).sort(), KEPT);
});

test(
	"a cancelled run-root.mjs ends its command and removes the root",
	posix,
	async () => {
		const { temp, env } = scratch();
		const child = await start([CLI, process.execPath, "-e", WAIT], env);
		await end(child, "SIGTERM");
		assert.equal(child.exitCode, 1);
		assert.deepEqual(readdirSync(temp).sort(), KEPT);
	},
);
