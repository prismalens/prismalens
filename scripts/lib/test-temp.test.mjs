// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HELPER = new URL("./test-temp.mjs", import.meta.url).href;

/** Runs `body` as a test file of its own under `node --test`, with an empty folder as the OS temp. */
function runTestFile(body, extraEnv = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pl-test-temp-"));
	const temp = join(dir, "temp");
	mkdirSync(temp);
	const file = join(dir, "probe.test.mjs");
	writeFileSync(
		file,
		`import ${JSON.stringify(HELPER)};
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
const left = mkdtempSync(join(tmpdir(), "pl-left-"));
writeFileSync(join(left, "file"), "x");
${body}
`,
	);
	const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp };
	// Inherited, it makes the nested runner skip the file.
	delete env.NODE_TEST_CONTEXT;
	delete env.PRISMALENS_TEST_ROOT;
	const run = spawnSync(process.execPath, ["--test", file], {
		env: { ...env, ...extraEnv },
		encoding: "utf8",
		timeout: 60_000,
		windowsHide: true,
	});
	return {
		status: run.status,
		output: run.stdout + run.stderr,
		left: readdirSync(temp),
	};
}

test("every test file under scripts/ imports test-temp.mjs before anything else", () => {
	const files = globSync("scripts/**/*.test.mjs", { cwd: ROOT }).map((p) =>
		p.replaceAll("\\", "/"),
	);
	assert.ok(files.includes("scripts/launcher/launcher.test.mjs"));
	const late = files.filter((file) => {
		const first = /^import\s(?:[^;]*?\sfrom\s)?["']([^"']+)["']/m.exec(
			readFileSync(join(ROOT, file), "utf8"),
		)?.[1];
		return (
			!first?.startsWith(".") ||
			posix.join(posix.dirname(file), first) !== "scripts/lib/test-temp.mjs"
		);
	});
	assert.deepEqual(late, []);
});

for (const [how, body, status] of [
	["passes", 'test("t", () => {});', 0],
	["fails", 'test("t", () => { throw new Error("no"); });', 1],
	["throws while loading", 'throw new Error("no");', 1],
])
	test(`a test file that ${how} exits ${status} and leaves nothing in the OS temp`, () => {
		const run = runTestFile(body);
		assert.deepEqual(run.left, [], run.output);
		assert.equal(run.status, status, run.output);
	});

test("a passing test file whose leftovers can't be removed fails and names their folder", () => {
	const run = runTestFile(`
const held = join(left, "held");
mkdirSync(held);
writeFileSync(join(held, "file"), "x");
// Windows refuses to remove a running process's working folder; elsewhere a read-only folder keeps its files.
if (process.platform === "win32")
{
	const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { cwd: held, detached: true, stdio: "ignore", windowsHide: true });
	holder.unref();
	console.log("holder=" + holder.pid);
} else chmodSync(held, 0o500);
console.log("held=" + JSON.stringify(held));
test("t", () => {});`);
	// Let go of the folder, so this file's own temp can be removed.
	const holder = /holder=(\d+)/.exec(run.output)?.[1];
	if (holder) process.kill(Number(holder));
	else chmodSync(JSON.parse(/held=(".*")/.exec(run.output)[1]), 0o700);
	// The root and its lock file, which lets a later run remove both.
	assert.equal(run.left.length, 2, run.output);
	assert.match(run.left[0], /^prismalens-test-/);
	assert.equal(run.left[1], `${run.left[0]}.lock`);
	assert.ok(run.output.includes(run.left[0]), run.output);
	assert.match(run.output, /left behind/);
	assert.equal(run.status, 1);
});

test("a test file inside an outer run root uses that root's temp and leaves its removal to the outer run", () => {
	const outer = mkdtempSync(join(tmpdir(), "pl-outer-"));
	const run = runTestFile('test("t", () => {});', {
		PRISMALENS_TEST_ROOT: outer,
	});
	assert.equal(run.status, 0, run.output);
	assert.equal(run.left.length, 1);
	assert.match(run.left[0], /^pl-left-/);
	rmSync(outer, { recursive: true });
});
