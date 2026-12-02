// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { AgentHostError } from "./errors.js";
import { type SpawnImpl, spawnProgram } from "./spawn-program.js";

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

const OPTS: SpawnOptions = { stdio: "ignore", cwd: "C:\work" };

describe("spawnProgram on Windows with ^ or % in the path", () => {
	it.each([
		["a ^ in the folder", "C:\tools^dev\agent.exe"],
		["a % in the folder", "C:\tools%dev\agent.com"],
	])("starts a plain executable directly with %s, same file, args and options", (_n, file) => {
		const f = fake("win32", file);
		const child = spawnProgram(file, ["--acp", "a b"], OPTS, f.impl);
		expect(child).toBe(f.nodeChild);
		expect(f.nodeSpawn).toHaveBeenCalledTimes(1);
		expect(f.nodeSpawn).toHaveBeenCalledWith(file, ["--acp", "a b"], OPTS);
	});

	it.each([
		["a .cmd with ^", "C:\tools^dev\code.cmd"],
		["a .bat with %", "C:\tools%dev\run.bat"],
	])("refuses %s with unsafe-shim-path naming the file", (_n, file) => {
		const f = fake("win32", file);
		let thrown: unknown;
		try {
			spawnProgram(file, [], OPTS, f.impl);
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(AgentHostError);
		expect((thrown as AgentHostError).code).toBe("unsafe-shim-path");
		expect((thrown as AgentHostError).message).toContain(file);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});

	it("resolves a bare command through impl.resolve before choosing a direct start", () => {
		const file = "C:\tools^dev\agent.exe";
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
		const f = fake("win32", "C:\tools\agent.exe", err);
		expect(() => spawnProgram("C:\tools\agent.exe", [], OPTS, f.impl)).toThrow(err);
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
		const f = fake("win32", "C:\tools^dev\agent.exe", err);
		let thrown: unknown;
		try {
			spawnProgram("C:\tools^dev\agent.exe", [], OPTS, f.impl);
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBe(err);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});

	it("rethrows the same object when the command cannot be resolved", () => {
		const err = metaError();
		const f = fake("win32", null, err);
		let thrown: unknown;
		try {
			spawnProgram("ghost", [], OPTS, f.impl);
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBe(err);
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});
});

describe("spawnProgram when cross-spawn succeeds", () => {
	it("returns its child and never resolves or starts directly", () => {
		const f = fake("win32", "C:\\tools\\a.exe", null);
		const child = spawnProgram("a", ["1"], OPTS, f.impl);
		expect(child).toBe(f.crossChild);
		expect(f.crossSpawn).toHaveBeenCalledWith("a", ["1"], OPTS);
		expect(f.resolve).not.toHaveBeenCalled();
		expect(f.nodeSpawn).not.toHaveBeenCalled();
	});
});
