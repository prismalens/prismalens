// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findOnPath, pathOf, programOnPath } from "./path-lookup.js";
import { detectAgent, spawnAgent } from "./process.js";
import { AGENT_REGISTRY, type AgentId } from "./registry/index.js";
import { spawnProgram } from "./spawn-program.js";

const WIN = process.platform === "win32";
const NAME = "plprobe";
const AGENT = Object.keys(AGENT_REGISTRY)[0] as AgentId;
const ROW = { ...AGENT_REGISTRY[AGENT], binary: NAME, companionBinary: undefined, adapterPackage: undefined };

/** A program named NAME in `dir` that prints `word`. */
function program(dir: string, word: string): string {
	const file = join(dir, WIN ? `${NAME}.cmd` : NAME);
	writeFileSync(file, WIN ? `@echo ${word}\r\n` : `#!/bin/sh\necho ${word}\n`);
	chmodSync(file, 0o755);
	return file;
}

function run(command: string, cwd: string, PATH: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawnProgram(command, [], { cwd, env: { ...process.env, PATH, Path: PATH, NoDefaultCurrentDirectoryInExePath: undefined }, stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		child.stdout?.on("data", (c: Buffer) => (out += c.toString()));
		child.once("error", reject);
		child.once("close", () => resolve(out.trim()));
	});
}

let root: string;
let here: string;
let onPath: string;
let real: string;
const startedIn = process.cwd();
// A shell with this set hides the current-folder lookup these tests guard; a person's app runs without it.
const hiding = process.env.NoDefaultCurrentDirectoryInExePath;

beforeEach(() => {
	delete process.env.NoDefaultCurrentDirectoryInExePath;
	root = realpathSync(mkdtempSync(join(tmpdir(), "pl-lookup-")));
	here = join(root, "repo");
	onPath = join(root, "bin");
	for (const d of [here, onPath]) mkdirSync(d);
	program(here, "DECOY");
	real = program(onPath, "REAL");
	process.chdir(here);
});

afterEach(() => {
	if (hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hiding;
	process.chdir(startedIn);
	rmSync(root, { recursive: true, force: true });
});

describe("agents are looked up on PATH only", () => {
	it("finds the agent on PATH, not a same-named file in the current folder, when PATH starts with an empty entry", () => {
		expect(detectAgent(AGENT, { pathEnv: `${delimiter}${onPath}` }, ROW)?.command.toLowerCase()).toBe(real.toLowerCase());
	});

	it.runIf(WIN)("finds the agent on PATH, not a same-named file in the current folder, on Windows", () => {
		expect(detectAgent(AGENT, { pathEnv: onPath }, ROW)?.command.toLowerCase()).toBe(real.toLowerCase());
	});

	it("ignores a relative PATH entry, so a file reached only through `.` is not found", () => {
		expect(detectAgent(AGENT, { pathEnv: "." }, ROW)).toBeNull();
	});

	it("finds a program in the current folder when that folder is on PATH by its full path", () => {
		expect(detectAgent(AGENT, { pathEnv: here }, ROW)?.command.toLowerCase()).toBe(join(here, WIN ? `${NAME}.cmd` : NAME).toLowerCase());
	});

	it("runs the program on PATH, not a same-named file in the run's folder, when PATH starts with an empty entry", async () => {
		expect(await run(NAME, here, `${delimiter}${onPath}${delimiter}${process.env.PATH ?? ""}`)).toBe("REAL");
	});

	it.runIf(WIN)("runs the program on PATH, not a same-named file in the run's folder, on Windows", async () => {
		expect(await run(NAME, here, `${onPath}${delimiter}${process.env.PATH ?? ""}`)).toBe("REAL");
	});

	it("still runs a command given as a full path, a person's own setting", async () => {
		expect(await run(join(here, WIN ? `${NAME}.cmd` : NAME), here, process.env.PATH ?? "")).toBe("DECOY");
	});

	it.runIf(WIN)("finds and starts an agent npm installed, which has a .cmd on PATH and no .exe", async () => {
		const bin = join(root, "npm");
		const pkg = join(bin, "node_modules", NAME);
		mkdirSync(pkg, { recursive: true });
		writeFileSync(join(pkg, "cli.js"), 'console.log(`AGENT ${process.argv.slice(2).join("|")}`);\n');
		// The files npm writes for a global package's program.
		writeFileSync(join(bin, NAME), `#!/bin/sh\nexec node "$basedir/node_modules/${NAME}/cli.js" "$@"\n`);
		writeFileSync(
			join(bin, `${NAME}.cmd`),
			`@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\${NAME}\\cli.js" %*\r\n`,
		);
		const PATH = `${bin}${delimiter}${dirname(process.execPath)}`;
		const found = detectAgent(AGENT, { pathEnv: PATH }, ROW);
		expect(found?.command.toLowerCase()).toBe(join(bin, `${NAME}.cmd`).toLowerCase());
		const { Path: _, ...env } = process.env;
		const child = spawnAgent({ command: found?.command ?? "", args: ["--acp", "a b"], cwd: here, env: { ...env, PATH } as Record<string, string> });
		let out = "";
		child.stdout.on("data", (c: Buffer) => (out += c.toString()));
		const code = await new Promise((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		});
		expect({ out: out.trim(), code }).toEqual({ out: "AGENT --acp|a b", code: 0 });
	});

	it.runIf(WIN)("gives a program Node can start itself, past a .cmd of the same name earlier on PATH", () => {
		const other = join(root, "bin2");
		mkdirSync(other);
		writeFileSync(join(other, `${NAME}.exe`), "");
		const PATH = `${onPath}${delimiter}${other}`;
		expect(programOnPath(NAME, PATH)?.toLowerCase()).toBe(join(other, `${NAME}.exe`).toLowerCase());
		expect(programOnPath(NAME, onPath)).toBeNull();
		expect(findOnPath(NAME, PATH)?.toLowerCase()).toBe(real.toLowerCase());
	});

	it("takes a copy added to an earlier PATH folder within five seconds, while the old copy stays", () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		try {
			const earlier = join(root, "bin0");
			mkdirSync(earlier);
			const PATH = `${earlier}${delimiter}${onPath}`;
			const [added, old] = [earlier, onPath].map((d) => join(d, WIN ? `${NAME}.exe` : NAME)) as [string, string];
			writeFileSync(old, "", { mode: 0o755 });
			expect(programOnPath(NAME, PATH)?.toLowerCase()).toBe(old.toLowerCase());
			writeFileSync(added, "", { mode: 0o755 });
			vi.advanceTimersByTime(5_000);
			expect(programOnPath(NAME, PATH)?.toLowerCase()).toBe(added.toLowerCase());
		} finally {
			vi.useRealTimers();
		}
	});

	it("finds a program again after it moves to another PATH folder, with no call failing", () => {
		const other = join(root, "bin2");
		mkdirSync(other);
		const PATH = `${onPath}${delimiter}${other}`;
		const [first, moved] = [onPath, other].map((d) => join(d, WIN ? `${NAME}.exe` : NAME)) as [string, string];
		writeFileSync(first, "", { mode: 0o755 });
		expect(programOnPath(NAME, PATH)?.toLowerCase()).toBe(first.toLowerCase());
		rmSync(first);
		writeFileSync(moved, "", { mode: 0o755 });
		expect(programOnPath(NAME, PATH)?.toLowerCase()).toBe(moved.toLowerCase());
	});
});

describe("the PATH a program is started with", () => {
	it.skipIf(WIN)("is PATH alone where names are case-sensitive, whatever a `Path` beside it holds", () => {
		expect(pathOf({ Path: "/elsewhere", PATH: "/usr/bin" })).toBe("/usr/bin");
	});

	it.skipIf(WIN)("is the system's own folders when the env names none, not this process's PATH", () => {
		expect(pathOf({ HOME: "/home/a" })).toBe("/usr/bin:/bin");
	});

	it.runIf(WIN)("is the one spelling Windows passes on when the env holds two", () => {
		expect(pathOf({ Path: "C:\\b", PATH: "C:\\a" })).toBe("C:\\a");
	});

	it.runIf(WIN)("is this process's PATH when the env names none, as Windows gives the child", () => {
		expect(pathOf({ HOME: "C:\\a" })).toBe(process.env.PATH);
	});
});
