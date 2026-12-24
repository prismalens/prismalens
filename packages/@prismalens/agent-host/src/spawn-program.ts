// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { spawn as crossSpawn } from "cross-spawn";
import { AgentHostError } from "./errors.js";
import { findOnPath, pathOf } from "./path-lookup.js";

const CMD_META = /[\^%]/;
const DIRECT_EXE = /\.(?:com|exe)$/i;

/** What `spawnProgram` calls; a test swaps these to run the Windows branch anywhere. */
export interface SpawnImpl {
	platform: NodeJS.Platform;
	crossSpawn: (
		command: string,
		args: readonly string[],
		options: SpawnOptions,
	) => ChildProcess;
	nodeSpawn: (
		file: string,
		args: readonly string[],
		options: SpawnOptions,
	) => ChildProcess;
	resolve: (command: string, options: SpawnOptions) => string | null;
}

function resolveFile(command: string, options: SpawnOptions): string | null {
	if (command.includes("/") || command.includes("\\"))
		return isAbsolute(command)
			? command
			: resolve(options.cwd?.toString() ?? process.cwd(), command);
	return findOnPath(command, pathOf(options.env ?? process.env));
}

const REAL: SpawnImpl = {
	platform: process.platform,
	crossSpawn: (command, args, options) =>
		crossSpawn(command, [...args], { ...options, windowsHide: true }),
	nodeSpawn: (file, args, options) =>
		nodeSpawn(file, [...args], { ...options, windowsHide: true }),
	resolve: resolveFile,
};

/**
 * The child Node gives for a program it cannot find: no pid, and an `error` event with ENOENT naming
 * `command`. It is started from a path nothing can be at, so the OS does no lookup of its own.
 */
function missingChild(
	command: string,
	args: readonly string[],
	options: SpawnOptions,
	impl: SpawnImpl,
): ChildProcess {
	const nowhere = join(dirname(process.execPath), `missing-${randomUUID()}`);
	const child = impl.nodeSpawn(nowhere, args, { ...options, shell: false });
	// Node names the error, sent on the next tick, by this field.
	return Object.assign(child, { spawnfile: command });
}

/**
 * cross-spawn 8 refuses, on Windows, a command or resolved file whose path holds `^` or `%`, even a
 * plain `.exe`. That `.exe` Node starts directly; a `.cmd`/`.bat` cannot be made safe, so it throws
 * `unsafe-shim-path` naming the file. Always hides the console window. (cross-spawn 8.0.0 parse.js:53-55.)
 */
export function spawnProgram(
	command: string,
	args: readonly string[],
	options: SpawnOptions = {},
	impl: SpawnImpl = REAL,
): ChildProcess {
	// A bare command runs from PATH only; left to the OS, the run's own folder is searched first.
	const bare = !/[\\/]/.test(command);
	const found = bare ? impl.resolve(command, options) : command;
	if (!found) return missingChild(command, args, options, impl);
	try {
		return impl.crossSpawn(found, args, options);
	} catch (err) {
		if (
			impl.platform !== "win32" ||
			(err as { code?: unknown })?.code !== "ERR_INVALID_ARG_VALUE"
		)
			throw err;
		const file = bare ? found : impl.resolve(command, options);
		if (!file || !(CMD_META.test(file) || CMD_META.test(command))) throw err;
		if (DIRECT_EXE.test(file)) return impl.nodeSpawn(file, args, options);
		throw new AgentHostError(
			"unsafe-shim-path",
			`${file} has ^ or % in its path, which cmd.exe reads again when it runs a .cmd or .bat file. Move or reinstall it to a path without them.`,
		);
	}
}
