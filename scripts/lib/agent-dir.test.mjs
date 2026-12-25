// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs, {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { processesUsing, removeAgentDir } from "./agent-dir.mjs";

const linuxOnly =
	process.platform === "linux"
		? false
		: "only Linux shows another process's environment";

/** A process that has `dir` in its environment and writes into it until its stdin closes, then exits. */
async function writer(dir) {
	const child = spawn(
		process.execPath,
		[
			"-e",
			`const fs = require("node:fs"); const d = process.env.AGENT_HOME;
			let n = 0; setInterval(() => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(d + "/" + n++, ""); }, 1);
			process.stdin.on("end", () => process.exit()).resume();
			console.log("writing");`,
		],
		{
			env: { ...process.env, AGENT_HOME: dir },
			stdio: ["pipe", "pipe", "inherit"],
		},
	);
	const exited = once(child, "exit");
	await once(child.stdout, "data");
	return { child, exited };
}

test("a folder is removed only after the process still writing into it has exited", {
	skip: linuxOnly,
}, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "agent-dir-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	mkdirSync(home);
	const { child, exited } = await writer(home);
	assert.deepEqual(processesUsing(home), [`${child.pid} node`]);
	let removed = false;
	const removal = removeAgentDir(home).then(() => {
		removed = true;
	});
	await sleep(300);
	assert.equal(removed, false, "the removal waits for the writer");
	assert.equal(existsSync(join(home, "0")), true, "nothing is deleted yet");
	child.stdin.end();
	await exited;
	await removal;
	assert.equal(existsSync(home), false, "nothing wrote the folder back");
});

test("a process that only works in the folder, or below it, counts as using it", {
	skip: linuxOnly,
}, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "agent-dir-"));
	const home = join(root, "home");
	const beside = join(root, "home-2");
	mkdirSync(join(home, "repo"), { recursive: true });
	mkdirSync(beside);
	const env = { ...process.env, PWD: "", OLDPWD: "" };
	const children = [home, join(home, "repo"), beside].map((cwd) =>
		spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			cwd,
			env,
			stdio: "ignore",
		}),
	);
	t.after(async () => {
		await Promise.all(
			children.map((child) => {
				const exited = once(child, "exit");
				child.kill("SIGKILL");
				return exited;
			}),
		);
		rmSync(root, { recursive: true, force: true });
	});
	await Promise.all(children.map((child) => once(child, "spawn")));
	assert.deepEqual(
		processesUsing(home).sort(),
		children
			.slice(0, 2)
			.map((child) => `${child.pid} node`)
			.sort(),
	);
});

test("a process that stays is named once the wait is over", {
	skip: linuxOnly,
}, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "agent-dir-"));
	const home = join(root, "home");
	mkdirSync(home);
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		env: { ...process.env, AGENT_HOME: home },
		stdio: "ignore",
	});
	t.after(async () => {
		const exited = once(child, "exit");
		child.kill("SIGKILL");
		await exited;
		rmSync(root, { recursive: true, force: true });
	});
	await once(child, "spawn");
	const said = t.mock.method(console, "error", () => {});
	const start = performance.now();
	await removeAgentDir(home, 100);
	const waited = performance.now() - start;
	assert.ok(waited >= 99, `it gave up after ${waited} ms`);
	assert.ok(waited < 5_000, `it waited ${waited} ms, not the 100 ms asked for`);
	assert.equal(child.exitCode, null, "the process never exited");
	assert.deepEqual(
		said.mock.calls.map((c) => c.arguments),
		[[`still running after 100 ms in ${home}: ${child.pid} node`]],
	);
	assert.equal(existsSync(home), false);
});

test("a folder no process uses is removed at once", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "agent-dir-"));
	writeFileSync(join(home, "file"), "");
	const said = t.mock.method(console, "error", () => {});
	const removal = removeAgentDir(home);
	assert.equal(existsSync(home), false, "gone before the first wait");
	await removal;
	assert.equal(said.mock.callCount(), 0);
});

test("a locked file is tried again for 3 s in all: five times, 200 ms longer each time", async (t) => {
	const removed = t.mock.method(fs, "rmSync", () => {});
	syncBuiltinESMExports();
	try {
		await removeAgentDir("/no/such/agent-dir");
	} finally {
		removed.mock.restore();
		syncBuiltinESMExports();
	}
	assert.deepEqual(
		removed.mock.calls.map((c) => c.arguments),
		[
			[
				"/no/such/agent-dir",
				{ recursive: true, force: true, maxRetries: 5, retryDelay: 200 },
			],
		],
	);
});
