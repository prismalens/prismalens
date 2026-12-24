// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import which from "which";

const same = (a: string, b: string): boolean =>
	process.platform === "win32"
		? resolve(a).toLowerCase() === resolve(b).toLowerCase()
		: resolve(a) === resolve(b);

/** PATH's folders a program is looked up in: absolute ones only; empty, `.` and relative entries are skipped. */
export function searchDirs(pathEnv: string | undefined): string[] {
	return (pathEnv ?? "")
		.split(delimiter)
		.map((e) => e.replace(/^"(.*)"$/, "$1"))
		.filter((e) => isAbsolute(e));
}

/**
 * The file `command` runs, from PATH's absolute entries only; a command given as a path is checked
 * as is. `which` also tries the current folder on Windows and through empty or relative entries,
 * so its hits there count only when that folder is on PATH by its full path.
 */
export function findOnPath(
	command: string,
	pathEnv: string | undefined = process.env.PATH,
	/** Windows only: the extensions tried, such as `.COM;.EXE`; empty takes `which`'s own list. */
	pathExt: string = process.env.PATHEXT ?? "",
): string | null {
	if (!command) return null;
	if (/[\\/]/.test(command))
		return which.sync(command, { nothrow: true, pathExt });
	const entries = searchDirs(pathEnv);
	if (entries.length === 0) return null;
	const here = process.cwd();
	const hereOnPath = entries.some((e) => same(e, here));
	const hits =
		which.sync(command, {
			all: true,
			nothrow: true,
			pathExt,
			path: entries.join(delimiter),
		}) ?? [];
	return hits.find((f) => hereOnPath || !same(dirname(f), here)) ?? null;
}

const remembered = new Map<string, string>();

/** What Windows starts without a shell; a `.cmd` or `.bat` needs one. */
const STARTS_ITSELF = ".COM;.EXE";

/**
 * The program on PATH that Node can start by itself, never a Windows `.cmd` or `.bat`; `findOnPath`
 * and `spawnProgram` take those. Remembered per command and PATH value; the remembered file is
 * checked on each call, one file test, so a moved or reinstalled program is found again.
 */
export function programOnPath(
	command: string,
	pathEnv: string | undefined = process.env.PATH,
): string | null {
	const key = `${command}\0${pathEnv ?? ""}`;
	const known = remembered.get(key);
	if (known && which.sync(known, { nothrow: true })) return known;
	const found = findOnPath(command, pathEnv, STARTS_ITSELF);
	if (found) remembered.set(key, found);
	else remembered.delete(key);
	return found;
}

/** A program Windows ships, by its full path under the Windows folder. */
export function windowsProgram(...parts: string[]): string {
	return join(
		process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows",
		...parts,
	);
}

/** The error Node gives for a program it cannot find, for one PATH does not hold. */
export function notOnPath(command: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`spawn ${command} ENOENT`), {
		code: "ENOENT",
		syscall: `spawn ${command}`,
		path: command,
	});
}

/** PATH as `env` holds it, whatever its case on Windows. */
export function pathOf(env: NodeJS.ProcessEnv): string | undefined {
	const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
	return key ? env[key] : undefined;
}
