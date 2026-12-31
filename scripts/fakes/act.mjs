// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Stands in for act on every OS: imported into ci-local it reroutes spawns of $ACT to this file.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const { env } = process;

if (process.argv[1] === self) act(process.argv.slice(2));
else reroute();

function reroute() {
	const { spawn, spawnSync } = childProcess;
	const swap = (real) => (command, args, options) => {
		if (command !== env.ACT) return real(command, args, options);
		if (env.FAKE_ACT_FAIL === "spawn" && args[0] !== "--version")
			return real(env.ACT, args, options);
		return real(process.execPath, [self, ...args], options);
	};
	childProcess.spawn = swap(spawn);
	childProcess.spawnSync = swap(spawnSync);
	const write = fs.writeFileSync;
	fs.writeFileSync = (path, ...rest) => {
		if (env.FAKE_ACT_FAIL && String(path).endsWith(env.FAKE_ACT_FAIL))
			throw new Error(`refused to write ${env.FAKE_ACT_FAIL}`);
		return write(path, ...rest);
	};
	syncBuiltinESMExports();
}

function act(args) {
	if (args[0] === "--version") return console.log("act version 0.2.98");
	const scratch = env.DOCKER_CONFIG;
	const workflow = args[args.indexOf("-W") + 1];
	const signals = [];
	const report = () =>
		fs.writeFileSync(
			env.FAKE_ACT_LOG,
			JSON.stringify({
				scratch,
				config: fs.readFileSync(join(scratch, "config.json"), "utf8"),
				workflow: fs.existsSync(workflow),
				signals,
			}),
		);
	if (!env.FAKE_ACT_WAIT) {
		report();
		process.exit(Number(env.FAKE_ACT_EXIT));
	}
	for (const name of ["SIGINT", "SIGTERM"])
		process.on(name, () => {
			signals.push(name);
			// Still running a while after the signal: the scratch has to be there when it ends.
			setTimeout(() => {
				report();
				process.exit(Number(env.FAKE_ACT_EXIT));
			}, 500);
		});
	setInterval(() => {}, 1000);
	console.log("waiting");
}
