// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChildProcess, type SpawnOptions } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type SpawnImpl, spawnProgram } from "./spawn-program.js";
import { directToThisComputer, probeVersion, spawnAgent, versionOf } from "./process.js";

it("aborting a version probe sends SIGKILL and returns no version", async () => {
	const kill = vi.spyOn(ChildProcess.prototype, "kill");
	try {
		const controller = new AbortController();
		const version = versionOf(process.execPath, 5000, process.env, process.cwd(), controller.signal);
		controller.abort();
		expect(await version).toBeNull();
		expect(kill.mock.calls).toEqual([[constants.signals.SIGKILL]]);
		const child = kill.mock.contexts[0] as ChildProcess;
		expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
	} finally {
		kill.mockRestore();
	}
});

it.each([
	[
		"Copilot's sentence-ending period",
		"GitHub Copilot CLI 1.0.126.\nRun 'copilot update' to check for updates.\n",
		"1.0.126",
	],
	["a dotted prerelease before a period", "tool 1.2.3-beta.1.\n", "1.2.3-beta.1"],
	["Cursor's build suffix", "2026.12.10-bbb5732\n", "2026.12.10-bbb5732"],
])("versionOf reads the version from output with %s", async (_name, printed, version) => {
	const dir = mkdtempSync(join(tmpdir(), "version-of-"));
	try {
		const bin = join(dir, "tool");
		writeFileSync(bin, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(printed)});\n`);
		chmodSync(bin, 0o755);
		expect(await versionOf(bin)).toBe(version);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const META_MESSAGE = "The command and the file it resolves to cannot contain ^ or % on Windows";

function metaError(): TypeError & { code: string } {
	return Object.assign(new TypeError(META_MESSAGE), { code: "ERR_INVALID_ARG_VALUE" });
}

function fake(platform: NodeJS.Platform, file: string | null, crossError: unknown = metaError()) {
	const crossChild = { who: "cross" } as unknown as ChildProcess;
	const nodeChild = { who: "node" } as unknown as ChildProcess;
	const crossSpawn = vi.fn<SpawnImpl["crossSpawn"]>(() => {
		if (crossError === null) return crossChild;
		throw crossError;
	});
	const nodeSpawn = vi.fn<SpawnImpl["nodeSpawn"]>(() => nodeChild);
	const resolve = vi.fn<SpawnImpl["resolve"]>(() => file);
	return { impl: { platform, crossSpawn, nodeSpawn, resolve } as SpawnImpl, crossSpawn, nodeSpawn, resolve, crossChild, nodeChild };
}

const OPTS: SpawnOptions = { stdio: "ignore", cwd: String.raw`C:\work` };
const CARET_EXE = String.raw`C:\tools^dev\agent.exe`;
const PERCENT_COM = String.raw`C:\tools%dev\agent.com`;
const CARET_CMD = String.raw`C:\tools^dev\code.cmd`;
const PERCENT_BAT = String.raw`C:\tools%dev\run.bat`;
const PLAIN_EXE = String.raw`C:\tools\agent.exe`;

describe("spawnProgram on Windows with ^ or % in the path", () => {
	it.each([
		["a ^ in the folder", CARET_EXE, "C:\\tools^dev\\agent.exe"],
		["a % in the folder", PERCENT_COM, "C:\\tools%dev\\agent.com"],
	])("starts a plain executable directly with %s, same file, args and options", (_n, file, literal) => {
		const f = fake("win32", file);
		const child = spawnProgram(file, ["--acp", "a b"], OPTS, f.impl);
		expect(child).toBe(f.nodeChild);
		expect(f.nodeSpawn).toHaveBeenCalledTimes(1);
		expect(f.nodeSpawn.mock.calls[0]?.[0]).toBe(literal);
		expect(f.nodeSpawn).toHaveBeenCalledWith(file, ["--acp", "a b"], OPTS);
	});

	it.each([
		["a .cmd with ^", CARET_CMD],
		["a .bat with %", PERCENT_BAT],
	])("refuses %s with unsafe-shim-path naming the file", (_n, file) => {
		const f = fake("win32", file);
		let thrown: unknown;
		try {
			spawnProgram(file, [], OPTS, f.impl);
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toMatchObject({
			name: "AgentHostError",
			code: "unsafe-shim-path",
			message: `${file} has ^ or % in its path, which cmd.exe reads again when it runs a .cmd or .bat file. Move or reinstall it to a path without them.`,
		});
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});

	it("resolves a bare command through impl.resolve before choosing a direct start", () => {
		const file = CARET_EXE;
		const f = fake("win32", file);
		spawnProgram("agent", ["x"], OPTS, f.impl);
		expect(f.resolve).toHaveBeenCalledWith("agent", OPTS);
		expect(f.nodeSpawn).toHaveBeenCalledWith(file, ["x"], OPTS);
	});
});

describe("spawnProgram rethrows everything else unchanged", () => {
	it("rethrows the same object for a double-quote error with no ^ or % in the path", () => {
		const err = Object.assign(new TypeError("The command and the file it resolves to cannot contain a double quote"), {
			code: "ERR_INVALID_ARG_VALUE",
		});
		const f = fake("win32", PLAIN_EXE, err);
		let thrown: unknown;
		try {
			spawnProgram(PLAIN_EXE, [], OPTS, f.impl);
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBe(err);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});

	it("rethrows the same object on linux even when the path holds ^", () => {
		const err = metaError();
		const f = fake("linux", "/tools^dev/agent", err);
		let thrown: unknown;
		try {
			spawnProgram("/tools^dev/agent", [], OPTS, f.impl);
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBe(err);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
		expect(f.resolve).not.toHaveBeenCalled();
	});

	it("rethrows the same object for a different error code on win32", () => {
		const err = Object.assign(new Error("nope"), { code: "ENOENT" });
		const f = fake("win32", CARET_EXE, err);
		let thrown: unknown;
		try {
			spawnProgram(CARET_EXE, [], OPTS, f.impl);
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBe(err);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});
});

describe("spawnProgram when cross-spawn succeeds", () => {
	it("starts the file a bare command resolves to on PATH and returns cross-spawn's child", () => {
		const f = fake("win32", "C:\\tools\\a.exe", null);
		const child = spawnProgram("a", ["1"], OPTS, f.impl);
		expect(child).toBe(f.crossChild);
		expect(f.resolve).toHaveBeenCalledWith("a", OPTS);
		expect(f.crossSpawn).toHaveBeenCalledWith("C:\\tools\\a.exe", ["1"], OPTS);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});

	it("passes a command given as a path to cross-spawn unchanged, without a lookup", () => {
		const f = fake("win32", null, null);
		spawnProgram(PLAIN_EXE, ["1"], OPTS, f.impl);
		expect(f.crossSpawn).toHaveBeenCalledWith(PLAIN_EXE, ["1"], OPTS);
		expect(f.resolve).not.toHaveBeenCalled();
	});
});

const WINDOWS_ONLY = process.platform !== "win32";
const scratch = mkdtempSync(join(tmpdir(), "spawn-program-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The folder `name` under the scratch dir, holding `agent.exe` (a copy of node) and `agent.cmd`. */
function programDir(name: string): { dir: string; exe: string; cmd: string } {
	const dir = join(scratch, name);
	mkdirSync(dir);
	const exe = join(dir, "agent.exe");
	copyFileSync(process.execPath, exe);
	const cmd = join(dir, "agent.cmd");
	writeFileSync(cmd, "@echo off\r\n");
	return { dir, exe, cmd };
}

/** Starts `exe -p 6*7` through spawnProgram's real implementation and returns what it printed and its exit code. */
async function runSum(exe: string): Promise<{ out: string; code: number | null }> {
	const child = spawnProgram(exe, ["-p", "6*7"], { stdio: ["ignore", "pipe", "inherit"] });
	let out = "";
	child.stdout?.on("data", (d: Buffer) => {
		out += d.toString();
	});
	const code = await new Promise<number | null>((done, fail) => {
		child.once("error", fail);
		child.once("close", done);
	});
	return { out: out.trim(), code };
}

describe("spawnProgram starting real programs", () => {
	it("reports a bare command that is not on PATH as Node reports a missing program: by the child's error event, naming the command", async () => {
		const child = spawnProgram("plghost", ["1"], { stdio: "pipe", env: { PATH: tmpdir() } });
		const closed = new Promise((resolve) => child.once("close", resolve));
		const failed = new Promise((resolve) => child.once("error", resolve));
		expect(child.pid).toBeUndefined();
		expect(await failed).toMatchObject({ code: "ENOENT", message: "spawn plghost ENOENT", syscall: "spawn plghost", path: "plghost" });
		await closed;
	});

	it.skipIf(WINDOWS_ONLY)(
		"starts a plain .exe in a folder named with ^ and prints its output (Windows only: cross-spawn 8's ^/% check exists only there)",
		async () => {
			const { exe } = programDir("a^b");
			expect(await runSum(exe)).toEqual({ out: "42", code: 0 });
		},
	);

	it.skipIf(WINDOWS_ONLY)(
		"starts a plain .exe in a folder named with % and prints its output (Windows only: cross-spawn 8's ^/% check exists only there)",
		async () => {
			const { exe } = programDir("a%b");
			expect(await runSum(exe)).toEqual({ out: "42", code: 0 });
		},
	);

	it.skipIf(WINDOWS_ONLY)(
		"starts the same .exe in a folder without ^ or % and prints its output (Windows only: control for the ^ and % cases)",
		async () => {
			const { exe } = programDir("ab");
			expect(await runSum(exe)).toEqual({ out: "42", code: 0 });
		},
	);

	it.skipIf(WINDOWS_ONLY).each([["^"], ["%"]])(
		"refuses a .cmd in a folder named with %s with unsafe-shim-path naming the file (Windows only: cross-spawn 8's ^/% check exists only there)",
		(char) => {
			const { cmd } = programDir(`c${char}d`);
			let thrown: unknown;
			try {
				spawnProgram(cmd, [], { stdio: "ignore" });
			} catch (err) {
				thrown = err;
			}
			expect(thrown).toMatchObject({
				name: "AgentHostError",
				code: "unsafe-shim-path",
				message: `${cmd} has ^ or % in its path, which cmd.exe reads again when it runs a .cmd or .bat file. Move or reinstall it to a path without them.`,
			});
		},
	);
});

/** A real program in the scratch dir that runs `body` under node, whatever arguments it is given. */
function program(name: string, body: string): string {
	const script = join(scratch, `${name}.cjs`);
	if (process.platform === "win32") {
		writeFileSync(script, body);
		const cmd = join(scratch, `${name}.cmd`);
		writeFileSync(cmd, `@"${process.execPath}" "${script}" %*\r\n`);
		return cmd;
	}
	writeFileSync(script, `#!${process.execPath}\n${body}`, { mode: 0o755 });
	return script;
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
		throw err;
	}
}

describe("probeVersion on real programs", () => {
	it("returns the version a program prints", async () => {
		expect(await probeVersion(process.execPath, 5000)).toEqual({ version: process.versions.node });
	});

	it("passes its leading script before --version and returns what that script prints", async () => {
		const script = join(scratch, "leading-script.cjs");
		writeFileSync(script, 'if (process.argv.slice(2).join(" ") === "--version") console.log("1.2.3");');
		expect(await probeVersion(process.execPath, 5000, process.env, scratch, undefined, [script])).toEqual({
			version: "1.2.3",
		});
	});

	it("reports timeout for a program that does not answer in time", async () => {
		const bin = program("slow", 'setTimeout(() => console.log("1.2.3"), 3000);');
		expect(await probeVersion(bin, 300)).toEqual({ failure: "timeout" });
	});

	it.skipIf(WINDOWS_ONLY)(
		"on timeout settles only after the child's close, with its descendant dead (Windows only: a .cmd shim puts the program behind cmd.exe)",
		async () => {
			const pidFile = join(scratch, "probe-tree.pid");
			// The descendant inherits stdout and exits by itself if the probe leaves it running.
			const bin = program(
				"probe-tree",
				`const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: ["ignore", "inherit", "ignore"] });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setTimeout(() => {}, 20000);`,
			);
			const closed: ChildProcess[] = [];
			const realEmit = ChildProcess.prototype.emit;
			const emit = vi.spyOn(ChildProcess.prototype, "emit").mockImplementation(function (this: ChildProcess, event, ...args) {
				if (event === "close" && this.spawnargs.some((a) => a.includes("probe-tree"))) closed.push(this);
				return realEmit.call(this, event, ...args);
			});
			let pid: number | undefined;
			try {
				const result = await probeVersion(bin, 3000);
				// Read at once: any wait here would let the kill finish after the probe settled.
				const closedAtResult = closed.length;
				pid = Number(readFileSync(pidFile, "utf8"));
				const aliveAtResult = isAlive(pid);
				expect(result).toEqual({ failure: "timeout" });
				expect({ closedAtResult, aliveAtResult }).toEqual({ closedAtResult: 1, aliveAtResult: false });
			} finally {
				emit.mockRestore();
				if (pid && isAlive(pid)) process.kill(pid);
			}
		},
		30_000,
	);

	it("reports exit and the code for a program that exits 7", async () => {
		const bin = program("exit7", "process.exit(7);");
		expect(await probeVersion(bin, 5000)).toEqual({ failure: "exit", code: 7 });
	});

	it("reports output for a program that prints no version", async () => {
		const bin = program("garbled", 'console.log("not a version");');
		expect(await probeVersion(bin, 5000)).toEqual({ failure: "output" });
	});

	it("reports spawn for a command that does not exist", async () => {
		expect(await probeVersion(join(scratch, "missing-command"), 5000)).toEqual({ failure: "spawn" });
	});

	it("reports cancelled when its signal aborts", async () => {
		const controller = new AbortController();
		const probe = probeVersion(process.execPath, 5000, process.env, process.cwd(), controller.signal);
		controller.abort();
		expect(await probe).toEqual({ failure: "cancelled" });
	});

	it("leaves versionOf returning the version string, or null on failure", async () => {
		expect(await versionOf(process.execPath, 5000)).toBe(process.versions.node);
		expect(await versionOf(program("exit7-string", "process.exit(7);"), 5000)).toBeNull();
	});
});

describe("behind a proxy, this computer is reached directly", () => {
	const own = "127.0.0.1,localhost,::1";
	const proxy = "http://proxy.corp:3128";
	const both = (value: string) =>
		process.platform === "win32" ? { NO_PROXY: value } : { NO_PROXY: value, no_proxy: value };

	it.each(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"])(
		"%s alone is enough",
		(name) => {
			expect(directToThisComputer({ PATH: "/bin", [name]: proxy })).toEqual({ PATH: "/bin", [name]: proxy, ...both(own) });
		},
	);

	it.each([
		["their entries stay as written, first", { NO_PROXY: "corp.example, .lan" }, `corp.example, .lan,${own}`],
		["one already there is not repeated", { no_proxy: "LOCALHOST,127.0.0.1" }, "LOCALHOST,127.0.0.1,::1"],
		["all three there: nothing is added", { NO_PROXY: "::1 localhost 127.0.0.1" }, "::1 localhost 127.0.0.1"],
		["a port or a longer name is another entry", { NO_PROXY: "localhost:3000,mylocalhost" }, `localhost:3000,mylocalhost,${own}`],
		["* stays *", { NO_PROXY: "*" }, "*"],
		["* among others is not made to mean everything", { NO_PROXY: "a.example,*" }, `a.example,*,${own}`],
		["an empty value is none", { NO_PROXY: "" }, own],
		["two names with two values keep both", { NO_PROXY: "a.example", no_proxy: "b.example" }, `a.example,b.example,${own}`],
		["two names with one value keep it once", { NO_PROXY: "a.example", no_proxy: "a.example" }, `a.example,${own}`],
	])("%s", (_name, theirs, value) => {
		expect(directToThisComputer({ HTTP_PROXY: proxy, ...theirs })).toEqual({ HTTP_PROXY: proxy, ...both(value) });
	});

	it.each([[{}], [{ HTTP_PROXY: "" }], [{ NO_PROXY: "corp.example" }], [{ no_proxy: "corp.example" }]])(
		"without a proxy %j is left alone",
		(env) => {
			const before = { ...env };
			expect(directToThisComputer(env)).toEqual(before);
			expect(env).toEqual(before);
		},
	);

	it("an agent started with a proxy gets it, and its plan is not changed", async () => {
		const env = {
			...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
			https_proxy: proxy,
			no_proxy: "corp.example",
		};
		const before = { ...env };
		const child = spawnAgent({
			command: process.execPath,
			args: ["-e", "console.log(JSON.stringify(Object.entries(process.env).filter(([k]) => /^(no|https)_proxy$/i.test(k)).sort()))"],
			cwd: process.cwd(),
			env,
		});
		let out = "";
		child.stdout.setEncoding("utf8").on("data", (d: string) => {
			out += d;
		});
		await new Promise((done) => child.once("close", done));
		expect(JSON.parse(out)).toEqual(Object.entries({ https_proxy: proxy, ...both(`corp.example,${own}`) }).sort());
		expect(env).toEqual(before);
	});
});
