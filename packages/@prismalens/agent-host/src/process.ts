// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ChildProcess,
	ChildProcessByStdio,
	SpawnOptions,
} from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { LaunchCommand, LaunchPlan } from "./launch.js";
import { findOnPath, windowsProgram } from "./path-lookup.js";
import {
	AGENT_REGISTRY,
	type AgentDescriptor,
	type AgentId,
} from "./registry/index.js";
import { spawnProgram } from "./spawn-program.js";

export type AgentChild = ChildProcessByStdio<Writable, Readable, Readable>;

/**
 * Kills `pid`'s whole tree: a POSIX agent leads its own process group, and on
 * Windows taskkill /T reaches the agent behind a `.cmd` shim. False when nothing was signalled.
 * Windows taskkill runs in the background: it can take seconds on a busy machine, and a
 * synchronous one held the API's event loop that long. `sync` is for an `exit` listener.
 */
export function killProcessTree(
	child: { pid?: number; kill(signal?: NodeJS.Signals): boolean },
	signal: NodeJS.Signals = "SIGTERM",
	platform: NodeJS.Platform = process.platform,
	sync = false,
): boolean {
	if (child.pid !== undefined) {
		if (platform === "win32") {
			const args = ["/pid", String(child.pid), "/T", "/F"];
			if (!sync) {
				const killer = spawn(windowsProgram("System32", "taskkill.exe"), args, {
					windowsHide: true,
					stdio: "ignore",
				});
				const fallback = () => child.kill(signal);
				killer.once("error", fallback);
				killer.once("exit", (code) => code !== 0 && fallback());
				return true;
			}
			const res = spawnSync(windowsProgram("System32", "taskkill.exe"), args, {
				windowsHide: true,
			});
			if (!res.error && res.status === 0) return true;
		} else {
			try {
				process.kill(-child.pid, signal);
				return true;
			} catch {
				// ESRCH or EPERM: fall back to the child alone.
			}
		}
	}
	return child.kill(signal);
}

/**
 * `killProcessTree`, resolved once the child has exited and taskkill has finished with its tree,
 * or after `boundMs`: a cut-off git's dying tree still holds its directory until then.
 */
export function killProcessTreeAndWait(
	child: ChildProcess,
	signal: NodeJS.Signals = "SIGTERM",
	boundMs = 10_000,
): Promise<void> {
	const exited = () => child.exitCode !== null || child.signalCode !== null;
	const childGone = exited()
		? Promise.resolve()
		: new Promise<void>((done) => child.once("exit", () => done()));
	let killer: Promise<void> = Promise.resolve();
	if (process.platform === "win32" && child.pid !== undefined && !exited()) {
		const proc = spawn(
			windowsProgram("System32", "taskkill.exe"),
			["/pid", String(child.pid), "/T", "/F"],
			{
				windowsHide: true,
				stdio: "ignore",
			},
		);
		killer = new Promise<void>((done) => {
			proc.once("error", () => done(void child.kill(signal)));
			proc.once("exit", (code) =>
				done(void (code !== 0 && child.kill(signal))),
			);
		});
	} else if (!exited()) {
		killProcessTree(child, signal);
	}
	let timer: NodeJS.Timeout | undefined;
	const bound = new Promise<void>((done) => {
		timer = setTimeout(done, boundMs);
	});
	return Promise.race([
		Promise.all([childGone, killer]).then(() => {}),
		bound,
	]).finally(() => clearTimeout(timer));
}

const THIS_COMPUTER = ["127.0.0.1", "localhost", "::1"];

/**
 * `env` with this computer's own addresses added to the proxy exceptions when a proxy is set:
 * the tool servers PrismaLens gives an agent are here. Programs differ in which case they read.
 */
export function directToThisComputer(
	env: Readonly<Record<string, string>>,
	/** Another address of this computer that the agent is given. */
	also: readonly string[] = [],
): Record<string, string> {
	const out = { ...env };
	const named = (name: RegExp) =>
		Object.keys(env).filter((key) => name.test(key) && env[key]);
	if (!named(/^(?:https?|all)_proxy$/i).length) return out;
	const theirs = [
		...new Set(
			named(/^no_proxy$/i)
				.sort()
				.map((key) => env[key] as string),
		),
	];
	const listed = theirs
		.join(",")
		.toLowerCase()
		.split(/[\s,]+/);
	const value = theirs.some((v) => v.trim() === "*")
		? "*"
		: [
				...theirs,
				...new Set(
					[...THIS_COMPUTER, ...also].filter((a) => !listed.includes(a)),
				),
			].join(",");
	// Windows env names are case-insensitive, so a second spelling would be the same variable.
	for (const key of Object.keys(out))
		if (/^no_proxy$/i.test(key)) delete out[key];
	out.NO_PROXY = value;
	if (process.platform !== "win32") out.no_proxy = value;
	return out;
}

/**
 * Set in every agent's environment, so whatever the agent starts is known to come from
 * inside PrismaLens. Outside the `PRISMALENS_` prefix, which launch policies strip.
 */
export const AGENT_MARK = "PL_AGENT";

/** `env` with the mark, once: Windows reads names that differ only in case as one variable. */
function marked(env: Readonly<Record<string, string>>): Record<string, string> {
	return {
		...Object.fromEntries(
			Object.entries(env).filter(([key]) => key.toUpperCase() !== AGENT_MARK),
		),
		[AGENT_MARK]: "1",
	};
}

/** Starts the plan's agent with the plan's env and the agent mark, this computer reached directly; `spawnProgram` runs a Windows `.cmd` shim without `shell: true`. */
export function spawnAgent(
	plan: Pick<LaunchPlan, "command" | "args" | "cwd" | "env">,
): AgentChild {
	const options: SpawnOptions = {
		cwd: plan.cwd,
		env: marked(directToThisComputer(plan.env)),
		stdio: ["pipe", "pipe", "pipe"],
		detached: process.platform !== "win32",
	};
	return spawnProgram(plan.command, plan.args, options) as AgentChild;
}

type VersionResult =
	| { version: string; product?: string }
	| { failure: "exit"; code: number | null }
	| { failure: "spawn" | "timeout" | "output" | "cancelled" };

export function probeVersion(
	bin: string,
	timeoutMs = 5_000,
	env?: NodeJS.ProcessEnv,
	cwd?: string,
	signal?: AbortSignal,
	prefix: readonly string[] = [],
): Promise<VersionResult> {
	return new Promise((resolve) => {
		let out = "";
		let child: ChildProcess;
		try {
			child = spawnProgram(bin, [...prefix, "--version"], {
				cwd,
				detached: process.platform !== "win32",
				signal,
				killSignal: "SIGKILL",
				stdio: ["ignore", "pipe", "ignore"],
				...(env ? { env } : {}),
			});
		} catch {
			resolve({ failure: "spawn" });
			return;
		}
		let timedOut = false;
		let timer = setTimeout(() => {
			timedOut = true;
			if (child.exitCode === null && child.signalCode === null) {
				killProcessTree(child, "SIGKILL");
			}
			// A shim's descendants may still have stdout and the profile open until close.
			timer = setTimeout(() => resolve({ failure: "timeout" }), 5000);
		}, timeoutMs);
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			out += chunk;
		});
		child.once("error", () => {
			if (signal?.aborted && child.pid !== undefined) return;
			clearTimeout(timer);
			resolve({ failure: signal?.aborted ? "cancelled" : "spawn" });
		});
		child.once("exit", () => {
			if (!signal?.aborted) return;
			clearTimeout(timer);
			resolve({ failure: "cancelled" });
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			if (signal?.aborted) return resolve({ failure: "cancelled" });
			if (timedOut) return resolve({ failure: "timeout" });
			if (code !== 0) return resolve({ failure: "exit", code });
			const version = /\d+\.\d+\.\d+[\w.-]*/.exec(out)?.[0].replace(/\.$/, "");
			const product = /^\s*([a-z][\w-]*)\s+\d+\./i.exec(out)?.[1];
			resolve(
				version
					? { version, ...(product ? { product } : {}) }
					: { failure: "output" },
			);
		});
	});
}

export async function versionOf(
	...args: Parameters<typeof probeVersion>
): Promise<string | null> {
	const result = await probeVersion(...args);
	return "version" in result ? result.version : null;
}

export interface DetectOptions {
	/** PATH to search; the host's by default. */
	pathEnv?: string;
	/** The adapter script a product ships for `pkg`, or null (#818). */
	shippedAdapter?: (pkg: string) => string | null;
}

function onPath(bin: string, pathEnv: string | undefined): string | null {
	return findOnPath(bin, pathEnv);
}

/**
 * How a row starts: its binary on PATH wins; else the product's shipped adapter,
 * once the agent's own CLI is on PATH. Null: not installed.
 */
export function detectAgent(
	agent: AgentId,
	opts: DetectOptions = {},
	row: AgentDescriptor = AGENT_REGISTRY[agent],
): LaunchCommand | null {
	const companion = row.companionBinary
		? onPath(row.companionBinary, opts.pathEnv)
		: null;
	const withCompanion = companion ? { companionPath: companion } : {};
	const found = onPath(row.binary, opts.pathEnv);
	if (found) return { command: found, args: [], ...withCompanion };
	if (!row.adapterPackage || !companion) return null;
	const script = opts.shippedAdapter?.(row.adapterPackage);
	if (!script) return null;
	return {
		command: process.execPath,
		args: [script],
		// An Electron host's child must run as Node too.
		env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
		shipped: true,
		...withCompanion,
	};
}
