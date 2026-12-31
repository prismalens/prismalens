// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `pl service run`, what the Windows task runs: it keeps `pl up` running with the
 * service file's environment and log, and stops it cleanly when asked over a pipe.
 * systemd and launchd do this themselves.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join, win32 } from "node:path";
import { defineCommand } from "citty";
import consola from "consola";
import {
	capServiceLog,
	installedService,
	LAUNCHER_STOP_MESSAGE,
	pipeProof,
	proofMatches,
	readWindowsUnit,
	type SupervisorStatus,
	servicePipe,
	type WindowsServiceUnit,
} from "../host/config/index.js";
import { HOME_FLAG } from "./home-flag.js";
import { windowsSpawnPlan } from "./windows-spawn.js";

/** The first wait is systemd's and launchd's; a copy that keeps failing waits longer each time. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** A run this long was healthy, so the next wait starts over. */
const HEALTHY_MS = 60_000;
/** Past the app's own 10 s forced exit. */
const KILL_AFTER_MS = 12_000;

/** The wait before the next start after `short` quick exits in a row. */
export const retryDelay = (short: number): number =>
	Math.min(RETRY_MS * 2 ** Math.max(0, short - 1), RETRY_MAX_MS);

export type AppProcess = Pick<
	ChildProcess,
	"pid" | "connected" | "send" | "kill" | "once"
>;

export interface SuperviseDeps {
	start(): Promise<AppProcess>;
	log(line: string): void;
}

export interface Supervisor {
	status(): SupervisorStatus;
	stop(): void;
	/** Settles once the app has stopped on request. */
	done: Promise<void>;
}

/** Keeps the app running: any exit that wasn't asked for starts it again. */
export function supervise(deps: SuperviseDeps): Supervisor {
	const status: SupervisorStatus = {
		pid: process.pid,
		state: "running",
		child: null,
		starts: 0,
		lastExit: null,
	};
	let app: AppProcess | null = null;
	let stopping = false;
	let wake = () => {};

	const askToStop = () => {
		const current = app;
		if (!current) return;
		const kill = () => current.kill("SIGKILL");
		const timer = setTimeout(kill, KILL_AFTER_MS);
		current.once("exit", () => clearTimeout(timer));
		// On Windows a signal is TerminateProcess, which leaves the workspace lock behind.
		if (current.connected)
			current.send(LAUNCHER_STOP_MESSAGE, (error) => error && kill());
		else kill();
	};

	const runOnce = async (): Promise<number | null> => {
		const started = await deps.start();
		return new Promise((resolve) => {
			app = started;
			status.child = started.pid ?? null;
			started.once("error", (error) => {
				deps.log(`couldn't start PrismaLens: ${error.message}`);
				resolve(null);
			});
			started.once("exit", (code) => resolve(code));
			if (stopping) askToStop();
		});
	};

	const loop = async () => {
		let short = 0;
		while (!stopping) {
			const at = Date.now();
			status.state = "running";
			status.starts += 1;
			const code = await runOnce().catch((error: Error) => {
				deps.log(`couldn't start PrismaLens: ${error.message}`);
				return null;
			});
			app = null;
			status.child = null;
			status.lastExit = code;
			if (stopping) break;
			short = Date.now() - at < HEALTHY_MS ? short + 1 : 1;
			const wait = retryDelay(short);
			status.state = "waiting";
			deps.log(
				`PrismaLens exited (${code ?? "no exit code"}); starting it again in ${wait / 1000}s`,
			);
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, wait);
				wake = () => {
					clearTimeout(timer);
					resolve();
				};
			});
		}
		deps.log("stopped");
	};

	return {
		status: () => ({ ...status }),
		stop() {
			if (stopping) return;
			stopping = true;
			status.state = "stopping";
			askToStop();
			wake();
		},
		done: loop(),
	};
}

/**
 * Answers `status` and `stop` from callers that prove they hold the service file's token,
 * and proves it holds it too (pipeProof). Only a random nonce is sent before that.
 */
export function controlServer(token: string, supervisor: Supervisor): Server {
	return createServer((socket) => {
		socket.on("error", () => {});
		socket.setTimeout(2_000, () => socket.destroy());
		const mine = randomBytes(16).toString("hex");
		socket.write(`${mine}\n`);
		let asked = "";
		socket.on("data", (chunk) => {
			asked += chunk.toString("utf8");
			if (asked.length > 1_024) return socket.destroy();
			if (!asked.includes("\n")) return;
			const [theirs = "", request = "", proof = ""] = asked
				.trimEnd()
				.split(" ");
			const expected = pipeProof(token, "caller", mine, theirs, request);
			if (!proofMatches(expected, proof)) return socket.destroy();
			if (request === "stop") supervisor.stop();
			const body = JSON.stringify(supervisor.status());
			socket.end(
				`${pipeProof(token, "supervisor", theirs, mine, body)} ${body}`,
			);
		});
	});
}

/** The unit's environment over the task's; Windows names are case-insensitive, so `Path` is `PATH`. */
export function serviceEnv(
	base: NodeJS.ProcessEnv,
	unit: Record<string, string>,
): NodeJS.ProcessEnv {
	const set = new Set(Object.keys(unit).map((key) => key.toUpperCase()));
	return {
		...Object.fromEntries(
			Object.entries(base).filter(([key]) => !set.has(key.toUpperCase())),
		),
		...unit,
	};
}

/**
 * What to start for the stored `pl`, read again at every start so an update is picked up. A
 * `.cmd` is resolved to the Node and app it runs: they take the stop message directly, and
 * they end with the supervisor instead of outliving it behind cmd.exe.
 */
export function appCommand(program: string[]): {
	argv: string[];
	env: Record<string, string>;
} {
	const [launcher = "", ...rest] = program;
	if (!/\.cmd$/i.test(launcher)) return { argv: program, env: {} };
	let target = launcher;
	try {
		// The installer's wrapper names the current runtime's own pl.cmd.
		const next = /^"([^"\r\n]+\.cmd)" %\*\r?$/m.exec(
			readFileSync(launcher, "utf8"),
		)?.[1];
		if (next)
			target = win32.normalize(
				next.replace(/^%~dp0/i, `${win32.dirname(launcher)}\\`),
			);
	} catch {
		// A missing launcher fails the spawn below, which is logged.
	}
	const root = dirname(dirname(target));
	const node = join(root, "node", "node.exe");
	const app = join(root, "app", "dist", "bin", "prismalens.js");
	return existsSync(node) && existsSync(app)
		? { argv: [node, app, ...rest], env: { PRISMALENS_INSTALL: "standalone" } }
		: { argv: program, env: {} };
}

function startApp(unit: WindowsServiceUnit): AppProcess {
	const { argv, env } = appCommand(unit.program);
	const plan = windowsSpawnPlan(argv[0] as string, [
		...argv.slice(1),
		...unit.args,
	]);
	const log = openSync(unit.logPath, "a");
	try {
		return spawn(plan.command, plan.args, {
			...plan.options,
			env: { ...serviceEnv(process.env, unit.env), ...env },
			stdio: ["ignore", log, log, "ipc"],
			windowsHide: true,
		});
	} finally {
		closeSync(log);
	}
}

export default defineCommand({
	meta: {
		name: "run",
		description: "What the Windows task runs; use `pl service start` instead",
		hidden: true,
	},
	args: { home: HOME_FLAG },
	async run() {
		const service = installedService();
		const unit = service && readWindowsUnit(service.unitPath);
		if (!unit) {
			consola.error("No background service is installed for this user.");
			process.exit(1);
		}
		mkdirSync(dirname(unit.logPath), { recursive: true });
		const log = (line: string) => {
			try {
				appendFileSync(
					unit.logPath,
					`${new Date().toISOString()} [service] ${line}\n`,
				);
			} catch {
				// A full disk must not end the service.
			}
		};
		let supervisor: Supervisor | null = null;
		const server = controlServer(unit.token, {
			status: () => (supervisor as Supervisor).status(),
			stop: () => supervisor?.stop(),
			done: Promise.resolve(),
		});
		await new Promise<void>((resolve) => {
			server.once("error", (error) => {
				log(`another supervisor is running, or its pipe failed: ${error}`);
				process.exit(1);
			});
			server.listen(servicePipe(unit), resolve);
		});
		supervisor = supervise({
			async start() {
				await capServiceLog(unit.workspace).catch((error) =>
					log(`couldn't cap the log: ${error}`),
				);
				return startApp(unit);
			},
			log,
		});
		const stop = () => supervisor?.stop();
		for (const signal of ["SIGINT", "SIGBREAK", "SIGHUP"] as const)
			process.on(signal, stop);
		// Ending the task in Task Scheduler kills only its console host; reading the console then fails.
		if (process.stdin.isTTY) {
			process.stdin.on("error", () => {});
			process.stdin.once("close", stop);
			process.stdin.resume();
		}
		await supervisor.done;
		process.exit(0);
	},
});
