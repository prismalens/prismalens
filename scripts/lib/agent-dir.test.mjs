// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { processesUsing, removeAgentDir } from "./agent-dir.mjs";

const linuxOnly =
	process.platform === "linux"
		? false
		: "only Linux shows another process's environment";

/** A process that has `dir` in its environment and writes into it for `ms`, then leaves `done`. */
async function writer(dir, done, ms) {
	const child = spawn(
		process.execPath,
		[
			"-e",
			`const fs = require("node:fs"); const { AGENT_HOME: d, DONE, MS } = process.env;
			let n = 0; const t = setInterval(() => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(d + "/" + n++, ""); }, 1);
			setTimeout(() => { clearInterval(t); fs.writeFileSync(DONE, ""); }, Number(MS));
			console.log("writing");`,
		],
		{
			env: { ...process.env, AGENT_HOME: dir, DONE: done, MS: String(ms) },
			stdio: ["ignore", "pipe", "inherit"],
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
	const done = join(root, "done");
	mkdirSync(home);
	const { child, exited } = await writer(home, done, 400);
	assert.deepEqual(processesUsing(home), [`${child.pid} node`]);
	await removeAgentDir(home);
	assert.equal(existsSync(done), true, "the writer had finished");
	await exited;
	assert.equal(existsSync(home), false, "nothing wrote the folder back");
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
	await removeAgentDir(home, 100);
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
	await removeAgentDir(home);
	assert.equal(existsSync(home), false);
	assert.equal(said.mock.callCount(), 0);
});
