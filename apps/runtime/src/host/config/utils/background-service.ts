// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where `pl service install` puts the background service (#732): a systemd user
 * unit on Linux, a launchd agent on macOS, a scheduled task on Windows. Read here so `pl up`, `pl upgrade`,
 * `pl doctor` and Settings can tell whether a service owns a workspace.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, resolve, win32 } from "node:path";
import {
	parseWindowsUnit,
	type WindowsServiceUnit,
} from "./windows-service.js";

export const SYSTEMD_UNIT_NAME = "prismalens.service";
export const LAUNCHD_LABEL = "io.prismalens.server";

export type ServiceManagerKind = "systemd" | "launchd" | "schtasks";

export function serviceManagerKind(
	platform: NodeJS.Platform = process.platform,
): ServiceManagerKind | null {
	if (platform === "linux") return "systemd";
	if (platform === "darwin") return "launchd";
	if (platform === "win32") return "schtasks";
	return null;
}

/** Backslashes only mean a separator on a Windows host (a simulated platform in tests). */
const norm = (p: string) =>
	process.platform === "win32" ? p.replaceAll("\\", "/") : p;

export function serviceUnitPath(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): string | null {
	switch (serviceManagerKind(platform)) {
		case "systemd": {
			const xdg = env.XDG_CONFIG_HOME && norm(env.XDG_CONFIG_HOME);
			const base = xdg || posix.join(norm(home), ".config");
			return posix.join(base, "systemd", "user", SYSTEMD_UNIT_NAME);
		}
		case "launchd":
			return posix.join(
				norm(home),
				"Library",
				"LaunchAgents",
				`${LAUNCHD_LABEL}.plist`,
			);
		case "schtasks":
			return win32.join(
				env.LOCALAPPDATA || win32.join(home, "AppData", "Local"),
				"prismalens-service",
				"service.json",
			);
		default:
			return null;
	}
}

/** What an installed unit says about the process it runs. */
export interface InstalledService {
	unitPath: string;
	workspace: string;
	port: number;
	/** The bind address the unit sets; absent means pl up's default. */
	host?: string;
}

/** Reads the unit `pl service install` wrote; null when there is none. */
export function installedService(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): InstalledService | null {
	const unitPath = serviceUnitPath(platform, env, home);
	if (!unitPath || !existsSync(unitPath)) return null;
	return parseServiceUnit(readFileSync(unitPath, "utf8"), unitPath);
}

/** The service file behind an installed Windows task; null for any other unit. */
export function readWindowsUnit(unitPath: string): WindowsServiceUnit | null {
	if (!existsSync(unitPath)) return null;
	return parseWindowsUnit(readFileSync(unitPath, "utf8"));
}

export function parseServiceUnit(
	contents: string,
	unitPath: string,
): InstalledService | null {
	const task = parseWindowsUnit(contents);
	if (task)
		return {
			unitPath,
			workspace: task.workspace,
			port: task.port,
			...(task.host ? { host: task.host } : {}),
		};
	const workspace =
		/^Environment="?PRISMALENS_HOME=([^"\n]*)"?$/m
			.exec(contents)?.[1]
			?.replaceAll("%%", "%") ??
		/<key>PRISMALENS_HOME<\/key>\s*<string>([^<]*)<\/string>/.exec(
			contents,
		)?.[1];
	const port =
		/^Environment="?PRISMALENS_PORT=(\d+)"?$/m.exec(contents)?.[1] ??
		/<key>PRISMALENS_PORT<\/key>\s*<string>(\d+)<\/string>/.exec(contents)?.[1];
	const host =
		/^Environment="?PRISMALENS_HOST=([^"\n]*)"?$/m
			.exec(contents)?.[1]
			?.replaceAll("%%", "%") ??
		/<key>PRISMALENS_HOST<\/key>\s*<string>([^<]*)<\/string>/.exec(
			contents,
		)?.[1];
	if (!workspace || !port) return null;
	return {
		unitPath,
		workspace: unescapeXml(workspace),
		port: Number(port),
		...(host ? { host: unescapeXml(host) } : {}),
	};
}

/** True when the installed service runs on `workspaceDir`. */
export function serviceOwnsWorkspace(
	workspaceDir: string,
	service: InstalledService | null = installedService(),
): boolean {
	return (
		service !== null && resolve(service.workspace) === resolve(workspaceDir)
	);
}

const LAUNCHD_LOAD_MS = 30_000;

/**
 * Loads the agent after a `launchctl bootout`, which returns while launchd is still closing the
 * job; until that ends, loading it again fails. False when launchd still refuses after 30 s.
 */
export async function loadLaunchdAgent(
	uid: number,
	unitPath: string,
	deps: {
		/** True when the command exits 0. */
		run(argv: string[]): boolean;
		sleep(ms: number): Promise<void>;
		now(): number;
	},
): Promise<boolean> {
	const until = deps.now() + LAUNCHD_LOAD_MS;
	const domain = `gui/${uid}`;
	const print = ["launchctl", "print", `${domain}/${LAUNCHD_LABEL}`];
	while (deps.run(print) && deps.now() < until) await deps.sleep(500);
	while (!deps.run(["launchctl", "bootstrap", domain, unitPath])) {
		if (deps.now() >= until) return false;
		await deps.sleep(1_000);
	}
	return true;
}

function unescapeXml(value: string): string {
	return value
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}
