// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What `pl up` prints, and how it knows the app is ready. The API's own log
 * records go to the file; the terminal gets the workspace, the log path, the
 * URL once /health answers, and errors (#600).
 */

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, createServer, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { windowsProgram } from "../host/config/harness-selection.js";
import { rmSync } from "../host/config/held-files.js";
import {
	isOnPath,
	resolveOnPath,
	resolveWindowsPowerShell,
	serviceManagerKind,
	windowsInstallOnPath,
} from "../host/config/index.js";
import { MOVE_SERVICE } from "../shared/utils/listen-error.js";

const DEFAULT_LOG_DIR = "logs";

export type ConsoleMode = "quiet" | "verbose";

/** The env contract the logger package reads; see #610 (same names, same defaults). */
export function resolveConsoleMode(
	env: NodeJS.ProcessEnv,
	verboseFlag: boolean,
): ConsoleMode {
	if (verboseFlag) return "verbose";
	return env.PRISMALENS_LOG_CONSOLE === "verbose" ? "verbose" : "quiet";
}

/** The directory, not a file: the logger rotates `<base>.<N>.log` and keeps no symlink (#610). */
export function resolveLogDir(
	env: NodeJS.ProcessEnv,
	workspaceDir: string,
): string {
	return (
		env.PRISMALENS_LOG_FILE_LOCATION || join(workspaceDir, DEFAULT_LOG_DIR)
	);
}

/** `port` is the workspace's (see `resolvePort` in @prismalens/config), passed in so this stays pure. */
export function resolveBind(
	env: NodeJS.ProcessEnv,
	port: number,
): {
	host: string;
	port: number;
	protocol: "http" | "https";
} {
	const host = env.PRISMALENS_HOST || "127.0.0.1";
	const protocol = env.PRISMALENS_PROTOCOL === "https" ? "https" : "http";
	return { host, port, protocol };
}

const isWildcard = (host: string) => host === "0.0.0.0" || host === "::";
const urlHost = (host: string) => (host.includes(":") ? `[${host}]` : host);

/**
 * The address that answers: a wildcard bind is opened at 127.0.0.1, and so is
 * a 127.0.0.1 bind, since `localhost` can resolve to ::1, where nothing listens.
 */
export function displayUrl(bind: {
	host: string;
	port: number;
	protocol: string;
}): string {
	const shown = isWildcard(bind.host) ? "127.0.0.1" : urlHost(bind.host);
	return `${bind.protocol}://${shown}:${bind.port}`;
}

/** The one terminal line for a bind that other machines can reach, or null for loopback. */
export function networkBindWarning(bind: {
	host: string;
	protocol: string;
}): string | null {
	const host = bind.host.replace(/^\[|\]$/g, "").toLowerCase();
	const loopback =
		host === "localhost" ||
		host === "::1" ||
		(isIP(host) === 4 && host.startsWith("127."));
	if (loopback) return null;
	const transport =
		bind.protocol === "https" ? "over HTTPS" : "over plain HTTP, unencrypted";
	return `Bound to ${bind.host}: PrismaLens is reachable from the network ${transport}. Keep it behind a trusted network and list the names you reach it by in PRISMALENS_ALLOWED_HOSTS.`;
}

/** Where the readiness probe connects: a wildcard bind is reached over loopback. */
export function healthUrl(bind: {
	host: string;
	port: number;
	protocol: string;
}): string {
	const host = isWildcard(bind.host) ? "127.0.0.1" : urlHost(bind.host);
	return `${bind.protocol}://${host}:${bind.port}/health`;
}

export interface WaitForReadyOptions {
	timeoutMs?: number;
	intervalMs?: number;
	fetchImpl?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll /health until it answers 200. Resolves true on ready, false on timeout.
 * Never throws: a refused connection during boot is the normal case.
 */
export async function waitForReady(
	healthUrl: string,
	opts: WaitForReadyOptions = {},
): Promise<boolean> {
	const timeoutMs = opts.timeoutMs ?? 60_000;
	const intervalMs = opts.intervalMs ?? 250;
	const fetchImpl = opts.fetchImpl ?? fetch;
	const sleep =
		opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetchImpl(healthUrl, {
				signal: AbortSignal.timeout(intervalMs * 4),
			});
			if (res.status === 200) return true;
		} catch {
			// not listening yet
		}
		await sleep(intervalMs);
	}
	return false;
}

/**
 * Poll the URL's host and port until a TCP connection opens: https readiness,
 * where no certificate has to be trusted. False on timeout.
 */
export async function waitForPort(
	url: string,
	opts: Omit<WaitForReadyOptions, "fetchImpl"> = {},
): Promise<boolean> {
	const { hostname, port } = new URL(url);
	const host = hostname.replace(/^\[|\]$/g, "");
	const intervalMs = opts.intervalMs ?? 250;
	const sleep =
		opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
	while (Date.now() < deadline) {
		const open = await new Promise<boolean>((resolve) => {
			// `URL` drops a scheme's default port.
			const socket = connect({ host, port: Number(port || 443) });
			const done = (result: boolean) => {
				socket.destroy();
				resolve(result);
			};
			socket.setTimeout(intervalMs * 4, () => done(false));
			socket.once("connect", () => done(true));
			socket.once("error", () => done(false));
		});
		if (open) return true;
		await sleep(intervalMs);
	}
	return false;
}

/** The usage-data state from `/health`, or null when it cannot be read; `unset` means nobody chose yet. */
export async function readTelemetryState(
	healthUrl: string,
	fetchImpl: typeof fetch = fetch,
): Promise<"unset" | "on" | "off" | null> {
	try {
		const res = await fetchImpl(healthUrl, {
			signal: AbortSignal.timeout(2_000),
		});
		if (res.status !== 200) return null;
		const { telemetry } = (await res.json()) as { telemetry?: unknown };
		return telemetry === "unset" || telemetry === "on" || telemetry === "off"
			? telemetry
			: null;
	} catch {
		return null;
	}
}

/** What `pl up` prints on a terminal until someone chooses; nothing is sent before then. */
export const TELEMETRY_CHOICE =
	"Usage counts are off until you choose: the row on the Inbox, or Settings → Usage data. https://docs.prismalens.io/trust#usage-telemetry";

/** The app starts without a coding agent, but no run can start; say so at start, not at the first 412 (#673 S7). */
export function noAgentLine(agents: { installed: boolean }[]): string | null {
	return agents.some((a) => a.installed)
		? null
		: "No coding agent can run. Add one in Settings → Agent.";
}

export interface BrowserCommandOptions {
	isOnPath?: (bin: string, pathEnv?: string) => boolean;
	/** Where `bin` resolves on PATH, Windows mounts included; null when absent. */
	which?: (bin: string, env: NodeJS.ProcessEnv) => string | null;
}

/** WSL's default automount, for when `appendWindowsPath=false` keeps it off PATH (#673 w3). */
export const WSL_POWERSHELL =
	"/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

/**
 * The browser opens a private file that redirects to the startup link, so the
 * link's one-time token never sits in a process's arguments where another OS
 * user could read it. Jupyter does the same (`use_redirect_file`); #931.
 */
export function writeRedirectFile(url: string, dir: string): string {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, `open-${randomBytes(8).toString("hex")}.html`);
	const target = JSON.stringify(url).replaceAll("<", "\\u003c");
	const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Opening PrismaLens</title><script>location.replace(${target})</script>`;
	writeFileSync(file, html, { mode: 0o600, flag: "wx" });
	return file;
}

type RedirectProc = Pick<NodeJS.Process, "env" | "platform" | "once">;

/**
 * The file URL the opener gets, or null when the printed link is the way in:
 * WSL's Windows browser cannot read the distro's files and its opener would carry
 * the token (#931), and a run directory that cannot be written is no reason to stop.
 * The file is dropped on a stop signal too, which Node skips `exit` listeners for.
 */
export function openTarget(
	url: string,
	runDir: string,
	proc: RedirectProc = process,
): string | null {
	if (proc.env.WSL_DISTRO_NAME || proc.env.WSL_INTEROP) return null;
	let file: string;
	try {
		file = writeRedirectFile(url, runDir);
	} catch {
		return null;
	}
	const drop = () => rmSync(file, { force: true });
	setTimeout(drop, 120_000).unref();
	for (const event of [
		"exit",
		"SIGINT",
		"SIGTERM",
		...(proc.platform === "win32" ? ["SIGBREAK"] : []),
	] as const) {
		proc.once(event as NodeJS.Signals, drop);
	}
	return pathToFileURL(file).href;
}

/** Printed when the opener could not start or failed; the printed link still works. */
export const NO_BROWSER_LINE =
	"Couldn't open a browser on this machine. Open the link above.";

function whichAnywhere(bin: string, env: NodeJS.ProcessEnv): string | null {
	const path = env.PATH ?? "";
	return (
		resolveOnPath(bin, path, { env }) ??
		windowsInstallOnPath(bin, path, { env })
	);
}

/**
 * The command that opens a URL in the host's browser, or null when there is
 * no browser to open: CI, or Linux with no display (a server, an SSH shell).
 * The link is printed either way.
 */
export function browserCommand(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	url: string,
	opts: BrowserCommandOptions = {},
): { file: string; args: string[] } | null {
	if (env.CI) return null;
	if (platform === "darwin") return { file: "open", args: [url] };
	if (platform === "win32") {
		return {
			file: windowsProgram("System32", "cmd.exe"),
			args: ["/c", "start", '""', url],
		};
	}
	const isWsl = Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
	if (isWsl) {
		const check = opts.isOnPath ?? isOnPath;
		if (check("wslview", env.PATH)) {
			return { file: "wslview", args: [url] };
		}
		// Interop re-quotes argv, so cmd.exe saw literal quotes and `&` split the
		// URL; a single-quoted PowerShell literal survives both, and Start-Process
		// keeps the #token (checked with a page that reports location.hash, #673 w3).
		const literal = `'${url.replaceAll("'", "''")}'`;
		const which = opts.which ?? whichAnywhere;
		return {
			file: resolveWindowsPowerShell(
				env,
				(file) => which(file, env) ?? WSL_POWERSHELL,
			),
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`Start-Process ${literal}`,
			],
		};
	}
	if (env.DISPLAY || env.WAYLAND_DISPLAY) {
		return { file: "xdg-open", args: [url] };
	}
	return null;
}

type PairedListener = (event: {
	linkId: string;
	device: { name: string };
}) => void;

/**
 * A line when a device pairs, and one when the startup link lapses unused,
 * so `pl up` is not silent after printing the link (#673 w55).
 */
export function watchPairings(
	link: { id: string; expiresAt: Date },
	subscribe: (listener: PairedListener) => unknown,
	report: (line: string, kind: "paired" | "expired") => void,
	now: () => number = Date.now,
): void {
	let used = false;
	const expiry = setTimeout(
		() => {
			if (!used) {
				report(
					"The startup link expired unused. `pl pair --operator` prints another.",
					"expired",
				);
			}
		},
		Math.max(0, link.expiresAt.getTime() - now()),
	);
	expiry.unref();
	subscribe(({ linkId, device }) => {
		if (linkId !== link.id) {
			report(`A device paired: ${device.name}.`, "paired");
			return;
		}
		used = true;
		clearTimeout(expiry);
		report(`Paired this machine's browser (${device.name}).`, "paired");
	});
}

/** Whether `host:port` can be bound right now; false only for EADDRINUSE. */
export function portFree(host: string, port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", (error: NodeJS.ErrnoException) =>
			resolve(error.code !== "EADDRINUSE"),
		);
		server.listen({ host, port, exclusive: true }, () =>
			server.close(() => resolve(true)),
		);
	});
}

/** The one line for a taken port, in place of the API's two logger records (#673 w55). */
export function portInUseLine(
	port: number,
	byPrismaLens: boolean,
	service = false,
): string {
	if (service)
		return byPrismaLens
			? `Port ${port} is in use by another PrismaLens. Stop it, or ${MOVE_SERVICE}`
			: `Port ${port} is in use. Stop what uses it, or ${MOVE_SERVICE}`;
	return byPrismaLens
		? `Port ${port} is in use by another PrismaLens. Stop it, or start this one on another port with --port.`
		: `Port ${port} is in use. Start on another port with --port.`;
}

/**
 * The address `pl up --lan` listens on: `::` takes IPv4 and IPv6 together
 * wherever the OS has IPv6, else IPv4 alone (#1024).
 */
export function lanBindHost(ipv6Available: boolean): string {
	return ipv6Available ? "::" : "0.0.0.0";
}

/** Whether this machine has any IPv6 address, the loopback included. */
export function hasIpv6(
	interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): boolean {
	return Object.values(interfaces).some((list) =>
		(list ?? []).some((a) => a.family === "IPv6"),
	);
}

/** How to keep PrismaLens running, for a foreground `pl up`. */
export function serviceHint(input: {
	platform: NodeJS.Platform;
	env: NodeJS.ProcessEnv;
	serviceOwnsWorkspace: boolean;
}): string | null {
	if (input.env.PRISMALENS_SERVICE === "1") return null;
	if (input.env.PRISMALENS_RUN_MODE === "electron") return null;
	if (input.serviceOwnsWorkspace) return null;
	if (!serviceManagerKind(input.platform)) return null;
	return "For a machine that should always be on: pl service install";
}
