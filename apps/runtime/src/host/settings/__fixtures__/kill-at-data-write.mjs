// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Preload: kills this process at its KILL_AT-th file change under KILL_DIR, before the change
 * happens, or half way through it when the change is a copy. Writes the file KILLED first.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const at = Number(process.env.KILL_AT);
const dir = process.env.KILL_DIR;
let changes = 0;

function dieIfDue(name, args) {
	const inDir = args
		.slice(0, 2)
		.some((arg) => typeof arg === "string" && arg.startsWith(dir));
	if (!inDir || ++changes !== at) return;
	if (name === "copyFile") {
		const bytes = fs.readFileSync(args[0]);
		const fd = fs.openSync(args[1], "w");
		fs.writeSync(fd, bytes, 0, bytes.length >> 1);
		fs.closeSync(fd);
	}
	fs.closeSync(fs.openSync(process.env.KILLED, "w"));
	process.kill(process.pid, "SIGKILL");
	for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
}

function patch(owner, key, name) {
	const real = owner[key];
	owner[key] = (...args) => {
		dieIfDue(name, args);
		return real(...args);
	};
}
for (const name of ["copyFile", "rename", "rm", "unlink", "writeFile"]) {
	patch(fs, `${name}Sync`, name);
	patch(fs.promises, name, name);
}
syncBuiltinESMExports();
