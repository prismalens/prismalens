// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What the launcher decides before it touches a process: attach to a backend
 * that already holds the workspace, or spawn one. Pure, so it is testable
 * without Electron. The backend is the packed `prismalens` package, run under
 * this Electron binary as Node (`ELECTRON_RUN_AS_NODE=1`), which is what makes
 * the app self-contained.
 */

import { createServer } from "node:net";
import {
	type InstalledService,
	setOwnEnv,
	type WorkspaceLockState,
} from "prismalens/host/config";
import { newerServerDialog, olderServerDialog } from "./connection.js";

/** Where a backend answers. */
export interface Target {
	protocol: "http" | "https";
	host: string;
	port: number;
}

export type LaunchPlan =
	| { kind: "attach"; target: Target; pid: number }
	| { kind: "service"; target: Target }
	| { kind: "spawn"; target: Target };

/** What a launch waited on, for the not-ready error (#1356). */
export type WaitedOn =
	| { kind: "attach"; pid: number; lockPath: string }
	| { kind: "service" }
	| { kind: "spawn"; lockPath: string; logs: string }
	| { kind: "connection"; url: string }
	| { kind: "dev" };

/** The health timeout's error: the URL, the wait, what it waited on and how to recover. */
export function notReadyMessage(
	url: string,
	waitedMs: number,
	on: WaitedOn,
): string {
	const waited = `PrismaLens did not answer at ${url} within ${Math.round(waitedMs / 1000)} s`;
	switch (on.kind) {
		case "attach":
			return `${waited}. It waited on the backend holding ${on.lockPath} (pid ${on.pid}). Stop that process, or delete the lock if nothing is running, then reopen.`;
		case "service":
			return `${waited}. It waited on the PrismaLens service; check it with \`pl service status\`, or restart it with \`pl service restart\`.`;
		case "spawn":
			return `${waited}. It waited on the backend it started, which holds ${on.lockPath}; its log is in ${on.logs}.`;
		case "connection":
			return `${waited}. It waited on the server you connected to; check that \`pl up\` is running there.`;
		case "dev":
			return `${waited}. It waited on the dev server; start it with \`pnpm dev\`.`;
	}
}

/** A wildcard or missing bind is reached over loopback. */
export function reachableHost(host: string | undefined): string {
	return !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}

/**
 * Attach to the live owner at its real bind; else start, never
 * enable, a service that owns the workspace; else spawn on the workspace's own
 * port, never a random one, so its address and cookies stay put (#763).
 * A Windows task `pl service stop` disabled is left stopped: starting it re-enables it.
 */
export function planLaunch(input: {
	lock: WorkspaceLockState;
	service: InstalledService | null;
	ownsWorkspace: boolean;
	serviceDisabled?: boolean;
	storedPort: number;
	protocol: "http" | "https";
}): LaunchPlan {
	const { lock, service, protocol } = input;
	if (lock.kind === "held") {
		return {
			kind: "attach",
			pid: lock.owner.pid,
			target: {
				protocol,
				host: reachableHost(lock.owner.host),
				port: lock.owner.port,
			},
		};
	}
	if (service && input.ownsWorkspace && !input.serviceDisabled) {
		return {
			kind: "service",
			target: {
				protocol,
				host: reachableHost(service.host),
				port: service.port,
			},
		};
	}
	return {
		kind: "spawn",
		target: { protocol, host: "127.0.0.1", port: input.storedPort },
	};
}

/** Start an installed service that is stopped: start only, never enable. */
export function serviceStartCommands(
	kind: "systemd" | "launchd",
	unitPath: string,
	uid: number,
): { argv: string[]; optional?: boolean }[] {
	if (kind === "systemd") {
		return [{ argv: ["systemctl", "--user", "start", "prismalens.service"] }];
	}
	const domain = `gui/${uid}`;
	return [
		// Already loaded is fine; kickstart below is what starts it.
		{ argv: ["launchctl", "bootstrap", domain, unitPath], optional: true },
		{ argv: ["launchctl", "kickstart", `${domain}/io.prismalens.server`] },
	];
}

/** What the launcher tells the operator when it cannot carry on silently. */
export interface StopDialog {
	kind:
		| "newer-database"
		| "crashed"
		| "attached-gone"
		| "older-backend"
		| "port-taken"
		| "connection-gone";
	message: string;
	detail: string;
	buttons: string[];
	/** A free port the "Start on port" button starts this workspace on (#673 w50). */
	freePort?: number;
}

/** A refusal that offers a way on (Start on port N) is not an error (#673 walk 4). */
export function refusalIcon(d: StopDialog): "info" | "error" {
	return d.buttons.length > 1 ? "info" : "error";
}

const NEWER_DATABASE = /written by a newer PrismaLens/i;

/** The dialog for a backend that stopped: one this app owned, or one it attached to. */
export function stopDialog(input: {
	owned: boolean;
	code: number | null;
	stderrTail: string[];
	/** The origin of a server the window connected to. */
	connection?: string | null;
}): StopDialog {
	if (input.connection) {
		return {
			kind: "connection-gone",
			message: "PrismaLens stopped answering",
			detail: `The server at ${new URL(input.connection).host} is no longer answering.`,
			buttons: ["Retry", "Disconnect", "Quit"],
		};
	}
	if (!input.owned) {
		return {
			kind: "attached-gone",
			message: "PrismaLens stopped",
			detail:
				"The PrismaLens this window was using is no longer running. Start it here, in this app, or quit.",
			buttons: ["Start it here", "Quit"],
		};
	}
	const newer = input.stderrTail.find((line) => NEWER_DATABASE.test(line));
	if (newer) {
		return {
			kind: "newer-database",
			message: "This workspace needs a newer PrismaLens",
			detail: newer.trim(),
			buttons: ["Download update", "Quit"],
		};
	}
	const tail = input.stderrTail.map(withoutLogFields).join("\n").trim();
	return {
		kind: "crashed",
		message: `PrismaLens stopped (exit code ${input.code ?? "none"})`,
		detail: tail || "It printed nothing to stderr.",
		buttons: ["Restart", "Quit"],
	};
}

/** A server older than 0.6, which this app doesn't connect to. */
export function olderBackendDialog(
	baseUrl: string,
	version: string | null = null,
): StopDialog {
	const d = olderServerDialog(new URL(baseUrl).host, version);
	return {
		kind: "older-backend",
		message: d.message,
		detail: d.detail,
		buttons: ["Quit"],
	};
}

/** A server newer than this app. */
export function newerBackendDialog(
	baseUrl: string,
	version: string,
): StopDialog {
	const d = newerServerDialog(new URL(baseUrl).host, version);
	return {
		kind: "older-backend",
		message: d.message,
		detail: d.detail,
		buttons: ["Quit"],
	};
}

/**
 * The workspace's port is held by something that is not this workspace's
 * backend: start on a free port this time, or quit. Never a raw instance id.
 */
export function portTakenDialog(input: {
	port: number;
	/** Whether the holder answered `/api/instance`, i.e. is another PrismaLens. */
	byPrismaLens: boolean;
	freePort: number | null;
	homeFile: string;
}): StopDialog {
	const holder = input.byPrismaLens ? "another PrismaLens" : "another program";
	const forGood = `To move this workspace for good, change "port" in ${input.homeFile}.${input.byPrismaLens && input.freePort ? ` To use that PrismaLens instead, start this one on the free port, then choose Connect to a server… from the tray with a link from \`pl pair --operator\` where that one runs.` : ""}`;
	return {
		kind: "port-taken",
		message: `Port ${input.port} is in use by ${holder}`,
		detail: input.freePort
			? `Start this workspace on port ${input.freePort} this time, or stop what is listening on ${input.port} and relaunch. ${forGood}`
			: `Stop what is listening on ${input.port} and relaunch. ${forGood}`,
		buttons: input.freePort
			? [`Start on port ${input.freePort}`, "Quit"]
			: ["Quit"],
		...(input.freePort ? { freePort: input.freePort } : {}),
	};
}

/** The first free loopback port after `from`, or null after `tries` ports. */
export async function nextFreePort(
	from: number,
	isFree: (port: number) => Promise<boolean> = portFree,
	tries = 20,
): Promise<number | null> {
	for (let port = from + 1; port <= Math.min(from + tries, 65535); port++) {
		if (await isFree(port)) return port;
	}
	return null;
}

const LOG_LEVEL = /^(ERROR|WARN|FATAL|INFO):\s+/;

/**
 * A logger line ends with its record's fields as JSON, after its level word;
 * a dialog shows only the sentence (#673 w50).
 */
export function withoutLogFields(line: string): string {
	const text = line.replace(LOG_LEVEL, "");
	const open = ' {"';
	for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
		try {
			const record: unknown = JSON.parse(text.slice(at + 1));
			// Only the logger's record (service/context); JSON inside a message stays.
			if (
				record &&
				typeof record === "object" &&
				("service" in record || "context" in record)
			)
				return text.slice(0, at).trimEnd();
		} catch {
			// A brace inside the message, not the record's tail.
		}
	}
	return text;
}

/** Keep the last `max` stderr lines across chunk boundaries. */
export function appendTail(tail: string[], chunk: string, max = 20): string[] {
	const lines = chunk.split(/\r?\n/).filter((l) => l.trim() !== "");
	return [...tail, ...lines].slice(-max);
}

export interface BackendSpawn {
	/** The Electron binary, run as Node. */
	command: string;
	args: string[];
	env: NodeJS.ProcessEnv;
}

/**
 * The child is `pl up` on a loopback port. It opens no browser: the window is this app's, and it pairs itself (`session.ts`).
 */
export function backendSpawn(input: {
	execPath: string;
	backendMain: string;
	port: number;
	workspaceDir?: string;
	env: NodeJS.ProcessEnv;
	loginShellPath?: string;
	/** Env vars the login shell sets that move an agent's history, such as `CODEX_HOME` (#1239). */
	loginShellEnv?: Record<string, string>;
}): BackendSpawn {
	const args = [
		input.backendMain,
		"up",
		"--port",
		String(input.port),
		"--host",
		"127.0.0.1",
		"--no-open",
	];
	if (input.workspaceDir) args.push("--home", input.workspaceDir);
	const env: NodeJS.ProcessEnv = {
		...input.env,
		...input.loginShellEnv,
		PRISMALENS_RUN_MODE: "electron",
		// A GUI-launched app inherits no shell rc; the harness must still resolve.
		...(input.loginShellPath ? { PATH: input.loginShellPath } : {}),
	};
	// The backend needs it; the person's agents and terminals do not.
	setOwnEnv("ELECTRON_RUN_AS_NODE", "1", env);
	return { command: input.execPath, args, env };
}

export function pairOperatorSpawn(input: {
	execPath: string;
	backendMain: string;
	workspaceDir: string;
	env: NodeJS.ProcessEnv;
}): BackendSpawn {
	return {
		command: input.execPath,
		args: [
			input.backendMain,
			"pair",
			"--operator",
			"--home",
			input.workspaceDir,
		],
		env: { ...input.env, ELECTRON_RUN_AS_NODE: "1" },
	};
}

/** Whether a loopback port can be bound right now. */
export function portFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});
}

export function backendUrl(target: Target): string {
	const host = target.host.includes(":") ? `[${target.host}]` : target.host;
	return `${target.protocol}://${host}:${target.port}`;
}
