// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "@prismalens/config/held-files";
import type { BrowserContext } from "playwright-core";

/** A tab's CSS-pixel size until a pane reports its own; the page then takes the pane's size. */
export const VIEWPORT = { width: 1280, height: 800 } as const;

export interface Engine {
	context: BrowserContext;
	name: string;
}

type Launch = { name: string; options: Record<string, unknown> };

/** Why one browser did not start; `timedOut` means it is installed but slow (#1238). */
export interface LaunchFailure {
	name: string;
	message: string;
	timedOut: boolean;
}

export const LAUNCH_MS = 20_000;

/**
 * Edge on Windows signs a new profile in to the OS account unless `msImplicitSignin` is off.
 * Chromium reads only the last such switch, so this one also repeats Playwright's `msForceBrowserSignIn`.
 */
const DISABLED_FEATURES = [
	"PasswordManagerOnboarding",
	"AutofillServerCommunication",
	"msImplicitSignin",
	"msForceBrowserSignIn",
].join(",");

/** In a profile whose browser never signed itself in: an account there is the person's own doing. */
const STARTS_SIGNED_OUT = ".starts-signed-out";

function holdsAccount(profileDir: string): boolean {
	const read = (...path: string[]) => {
		try {
			return JSON.parse(readFileSync(join(profileDir, ...path), "utf8"));
		} catch {
			return null;
		}
	};
	const profiles = read("Local State")?.profile?.info_cache ?? {};
	return (
		read("Default", "Preferences")?.account_info?.length > 0 ||
		Object.values<{ user_name?: string } | null>(profiles).some(
			(p) => !!p?.user_name,
		)
	);
}

/**
 * The switch signs nobody out, so a profile Edge signed in by itself is removed, once. Only on
 * Windows, where Edge does that: elsewhere an account is the person's own doing.
 */
function prepareProfile(profileDir: string, platform: NodeJS.Platform): void {
	const mark = join(profileDir, STARTS_SIGNED_OUT);
	if (existsSync(mark)) return;
	if (platform === "win32" && holdsAccount(profileDir))
		rmSync(profileDir, { recursive: true, force: true });
	mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	writeFileSync(mark, "");
}

/**
 * Starts the host browser on the persistent profile (#1061): Playwright's own Chromium if
 * installed, else Chrome, else Edge. Nothing is downloaded; null when none starts, with each
 * try's reason pushed to `failures`.
 */
export async function launchEngine(
	profileDir: string,
	failures: LaunchFailure[] = [],
	timeout = LAUNCH_MS,
	platform: NodeJS.Platform = process.platform,
): Promise<Engine | null> {
	let pw: typeof import("playwright-core");
	try {
		pw = await import("playwright-core");
	} catch (e) {
		failures.push(launchFailure("playwright-core", e));
		return null;
	}
	try {
		prepareProfile(profileDir, platform);
	} catch (e) {
		failures.push(launchFailure("browser profile", e));
		return null;
	}
	const own = (() => {
		try {
			const path = pw.chromium.executablePath();
			return path && existsSync(path) ? path : null;
		} catch {
			return null;
		}
	})();
	const tries: Launch[] = [
		...(own ? [{ name: "Chromium", options: { executablePath: own } }] : []),
		{ name: "Google Chrome", options: { channel: "chrome" } },
		{ name: "Microsoft Edge", options: { channel: "msedge" } },
	];
	for (const t of tries) {
		try {
			const context = await pw.chromium.launchPersistentContext(profileDir, {
				...t.options,
				headless: true,
				viewport: VIEWPORT,
				acceptDownloads: false,
				permissions: [],
				args: [`--disable-features=${DISABLED_FEATURES}`],
				timeout,
				env: engineEnv(process.env, tmpdir(), platform),
			});
			return { context, name: t.name };
		} catch (e) {
			failures.push(launchFailure(t.name, e));
		}
	}
	return null;
}

/**
 * Chrome binds `<TMPDIR>/com.google.Chrome.XXXXXX/SingletonSocket` and aborts when that passes
 * the Unix socket limit (104 bytes on macOS); a longer TMPDIR is swapped for /tmp.
 */
export const SOCKET_TMPDIR_MAX = 56;

/** The environment the engine starts with: the server's own, with a TMPDIR short enough for Chrome's socket. */
export function engineEnv(
	env: NodeJS.ProcessEnv,
	temp: string,
	platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
	if (platform === "win32" || temp.length <= SOCKET_TMPDIR_MAX) return env;
	return { ...env, TMPDIR: "/tmp" };
}

/** One try's reason: its first error line, and whether Playwright's launch timeout hit. */
export function launchFailure(name: string, e: unknown): LaunchFailure {
	const message = String(e instanceof Error ? e.message : e)
		.split("\n")[0]
		.slice(0, 300);
	return { name, message, timedOut: /Timeout \d+ms exceeded/.test(message) };
}
