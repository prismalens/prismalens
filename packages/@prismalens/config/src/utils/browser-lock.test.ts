// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The desktop's browser-profile lock (#1520): one app on a home owns its guest profile,
 * and a lock a crashed owner left behind never blocks the next start.
 * Child processes, because SQLite's lock is the OS's and only a second process shows it.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { acquireBrowserLock, openHome } from "../index.js";

const here = dirname(fileURLToPath(import.meta.url));
const HOLDER = join(here, "__fixtures__", "browser-lock-holder.mjs");
const PACKAGE_ROOT = resolve(here, "..", "..");
// The built package, as a consumer loads it: Node cannot strip this package's TypeScript.
const ENTRY_PATH = join(PACKAGE_ROOT, "dist", "index.js");
const ENTRY = pathToFileURL(ENTRY_PATH).href;

beforeAll(() => {
	if (existsSync(ENTRY_PATH)) return;
	execFileSync("pnpm", ["run", "build"], {
		cwd: PACKAGE_ROOT,
		stdio: "inherit",
		shell: process.platform === "win32",
	});
}, 180_000);

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A held lock is an open SQLite file: release it before the scratch home is deleted. */
function taking(home: string): (() => void) | null {
	const release = acquireBrowserLock(home);
	if (!release) return null;
	let done = false;
	const once = () => {
		if (done) return;
		done = true;
		release();
	};
	cleanups.push(once);
	return once;
}

function newHome(): string {
	const home = mkdtempSync(join(tmpdir(), "pl-browser-lock-"));
	openHome(home);
	cleanups.push(() =>
		rmSync(home, { recursive: true, force: true, maxRetries: 10 }),
	);
	return home;
}

interface Holder {
	child: ChildProcess;
	lines: string[];
	line: (text: string) => Promise<void>;
	exited: Promise<number | null>;
}

function holder(home: string, mode: "hold" | "release" | "crash"): Holder {
	const child = spawn(process.execPath, ["--expose-gc", HOLDER, ENTRY, home, mode], {
		stdio: ["pipe", "pipe", "inherit"],
	});
	cleanups.push(() => child.kill("SIGKILL"));
	const lines: string[] = [];
	const waiting: Array<() => void> = [];
	let buffer = "";
	child.stdout?.on("data", (chunk) => {
		buffer += String(chunk);
		const parts = buffer.split("\n");
		buffer = parts.pop() ?? "";
		lines.push(...parts);
		for (const wake of waiting.splice(0)) wake();
	});
	const exited = new Promise<number | null>((done) =>
		child.on("exit", (code) => done(code)),
	);
	const line = (text: string) =>
		new Promise<void>((done, fail) => {
			const timer = setTimeout(
				() => fail(new Error(`no "${text}" from the holder, saw ${lines}`)),
				20_000,
			);
			const check = () => {
				if (!lines.includes(text)) return waiting.push(check);
				clearTimeout(timer);
				done();
			};
			check();
		});
	return { child, lines, line, exited };
}

describe("acquireBrowserLock", () => {
	it("hands the first caller a release function and every other caller on that home null", () => {
		const home = newHome();
		const release = taking(home);
		expect(typeof release).toBe("function");
		expect(taking(home)).toBeNull();
		expect(taking(home)).toBeNull();
		release?.();
	});

	it("lets the next caller in once the owner releases, and again after that one releases", () => {
		const home = newHome();
		const first = taking(home);
		expect(first).not.toBeNull();
		first?.();
		const second = taking(home);
		expect(typeof second).toBe("function");
		expect(taking(home)).toBeNull();
		second?.();
		const third = taking(home);
		expect(typeof third).toBe("function");
		third?.();
	});

	it("is per home: holding one leaves another home's lock free", () => {
		const a = newHome();
		const b = newHome();
		const releaseA = taking(a);
		const releaseB = taking(b);
		expect([typeof releaseA, typeof releaseB]).toEqual(["function", "function"]);
		releaseA?.();
		releaseB?.();
	});

	it("answers null at once, without waiting, when another process holds it", async () => {
		const home = newHome();
		const other = holder(home, "hold");
		await other.line("held");
		const started = Date.now();
		expect(taking(home)).toBeNull();
		expect(Date.now() - started).toBeLessThan(2_000);
		other.child.stdin?.end();
		expect(await other.exited).toBe(0);
	});

	it("is free once the process that held it releases and keeps running", async () => {
		const home = newHome();
		const other = holder(home, "release");
		await other.line("released");
		const release = taking(home);
		expect(typeof release).toBe("function");
		expect([other.child.exitCode, other.child.signalCode]).toEqual([null, null]);
		expect(process.kill(other.child.pid!, 0)).toBe(true);
		release?.();
	});

	it("is free after the holder exits without releasing", async () => {
		const home = newHome();
		const other = holder(home, "crash");
		await other.line("held");
		expect(await other.exited).toBe(0);
		const release = taking(home);
		expect(typeof release).toBe("function");
		release?.();
	});

	it("is free after the holder is killed without a chance to release", async () => {
		const home = newHome();
		const other = holder(home, "hold");
		await other.line("held");
		other.child.kill("SIGKILL");
		await other.exited;
		const release = taking(home);
		expect(typeof release).toBe("function");
		release?.();
	});

	it("keeps a second process out while this one holds it", async () => {
		const home = newHome();
		const release = taking(home);
		expect(typeof release).toBe("function");
		const other = holder(home, "hold");
		await other.line("busy");
		expect(await other.exited).toBe(0);
		release?.();
	});
});
