// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where PrismaLens keeps everything it owns: the home `H` (PRISMALENS_HOME, data and state)
 * and the install root `I` (PRISMALENS_INSTALL_DIR, script and npm runtimes). The launcher
 * and both install scripts carry copies of this precedence;
 * `scripts/install/home-roots.json` pins every copy to it.
 */

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HomePathsError, HomeRefusedError } from "./home-errors.js";
import {
	type HomeMarker,
	inspectHome,
	installedHomeMessage,
	madeFromSource,
	OPEN_INSTALLED_VAR,
	sourceCheckout,
} from "./home-marker.js";

export const RETIRED_WORKSPACE_VAR = "PRISMALENS_WORKSPACE_DIR";

export function retiredWorkspaceMessage(value: string): string {
	return `PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${value}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`;
}

export function relativeHomeMessage(value: string): string {
	return `PRISMALENS_HOME must be an absolute path, got "${value}"`;
}

export function overlapMessage(home: string, installDir: string): string {
	return `The home (${home}) and the install folder (${installDir}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`;
}

export const TEST_HOME_MESSAGE =
	"tests must set PRISMALENS_HOME to a temporary directory";

export function testRootMessage(
	home: string,
	root: string | undefined,
): string {
	return root
		? `tests must keep PRISMALENS_HOME inside the run root ${root}, got ${home}`
		: `tests must run under the harness run root (PRISMALENS_TEST_ROOT unset); add vitest.home.global.mts to globalSetup and vitest.home.setup.mts to setupFiles in this project's Vitest config`;
}

export { HomePathsError, HomeRefusedError } from "./home-errors.js";
export { sourceCheckout } from "./home-marker.js";

export interface HomePathsOptions {
	/** False for a source checkout, which defaults to a dev home of its own. Detected when omitted. */
	packed?: boolean;
	/** The source checkout the dev home is named after. Detected when omitted. */
	checkout?: string | null;
	/** The folder this code runs from. Detected when omitted. */
	runsFrom?: string;
	homedir?: string;
	/** False only for `pl reset --set-aside`, which acts on a home the inspection refuses. */
	inspect?: boolean;
}

export interface HomePaths {
	/** `H`: data, secrets, state, logs, worktrees. */
	home: string;
	/** `I`: the script installer's runtimes and receipt. */
	installDir: string;
	/** The npm launcher's runtimes, inside `I`. */
	npmDir: string;
	/** PRISMALENS_LOG_FILE_LOCATION, else H/logs. */
	logs: string;
	/** `H/home.json`: the format marker, written first. */
	marker: string;
	/** `H/run`: files that live only while a process runs: the lock, the opener's redirect page. */
	run: string;
	/** Electron `userData` when it must not be the OS default (override set, or a source build); else null. */
	desktopProfile: string | null;
	/** One isolated agent instance's home. */
	agentInstance(id: string): string;
	agentBin(component: string, version?: string): string;
}

const TEST_MARKERS = ["VITEST", "JEST_WORKER_ID"] as const;

export function homePaths(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	options: HomePathsOptions = {},
): HomePaths {
	const p = platform === "win32" ? path.win32 : path.posix;
	const retired = env[RETIRED_WORKSPACE_VAR];
	if (retired) throw new HomePathsError(retiredWorkspaceMessage(retired));
	const set = env.PRISMALENS_HOME;
	if (set && !p.isAbsolute(set))
		throw new HomePathsError(relativeHomeMessage(set));
	if (TEST_MARKERS.some((key) => env[key])) {
		if (!set) throw new HomePathsError(TEST_HOME_MESSAGE);
		const root = env.PRISMALENS_TEST_ROOT;
		if (!root || !inside(set, root, platform))
			throw new HomePathsError(testRootMessage(set, root));
	}
	const user = options.homedir ?? osHomedir();
	const checkout =
		options.checkout !== undefined ? options.checkout : sourceCheckout();
	const packed = options.packed ?? checkout === null;
	const home = set
		? trimmed(p.normalize(set), p)
		: packed || !checkout
			? p.join(user, ".prismalens")
			: devHome(user, checkout, p);
	const installDir = env.PRISMALENS_INSTALL_DIR
		? p.resolve(env.PRISMALENS_INSTALL_DIR)
		: platform === "win32"
			? p.join(
					env.LOCALAPPDATA ?? p.join(user, "AppData", "Local"),
					"prismalens",
				)
			: p.join(
					env.XDG_DATA_HOME ?? p.join(user, ".local", "share"),
					"prismalens",
				);
	if (inside(home, installDir, platform) || inside(installDir, home, platform))
		throw new HomePathsError(overlapMessage(home, installDir));
	if (options.inspect !== false && platform === process.platform)
		inspected(home, (marker) => {
			if (
				checkout &&
				!packed &&
				!packagedIn(checkout, options.runsFrom) &&
				!ownHome(marker, home, user, env)
			)
				throw new HomeRefusedError(
					"installed",
					home,
					installedHomeMessage(home, marker.createdBy),
				);
		});
	return {
		home,
		installDir,
		npmDir: p.join(installDir, "npm"),
		logs: env.PRISMALENS_LOG_FILE_LOCATION || p.join(home, "logs"),
		marker: p.join(home, "home.json"),
		run: p.join(home, "run"),
		desktopProfile: set || !packed ? p.join(home, "desktop") : null,
		agentInstance: (id) => p.join(home, "agents", "instances", id),
		agentBin: (component, version) =>
			p.join(home, "agents", "bin", component, version ?? ""),
	};
}

const opened = new Set<string>();
/** The read-only inspection (fslayout1 §2.4) before anything uses the home; an opened home is not read again. */
function inspected(home: string, allow: (marker: HomeMarker) => void): void {
	if (opened.has(home)) return;
	const state = inspectHome(home);
	if (state.kind === "refused") throw state.error;
	if (state.kind !== "open") return;
	allow(state.marker);
	opened.add(home);
}

/** Whether an app built into this checkout runs, not its source: only a packaged one loads this from node_modules. */
function packagedIn(
	checkout: string,
	from = path.dirname(fileURLToPath(import.meta.url)),
): boolean {
	return path.relative(checkout, from).split(path.sep).includes("node_modules");
}

/**
 * Whether a source checkout may open this home: source code made it, a test harness did, it is
 * a dev home, or the person named it in PRISMALENS_OPEN_INSTALLED_HOME.
 */
function ownHome(
	marker: HomeMarker,
	home: string,
	user: string,
	env: NodeJS.ProcessEnv,
): boolean {
	if (madeFromSource(marker)) return true;
	const named = env[OPEN_INSTALLED_VAR];
	if (named && inside(home, named) && inside(named, home)) return true;
	const root = env.PRISMALENS_TEST_ROOT;
	return (
		(!!root && inside(home, root)) ||
		inside(home, path.join(user, ".prismalens-dev"))
	);
}

function trimmed(value: string, p: typeof path.posix): string {
	const root = p.parse(value).root;
	const seps = p.sep === "\\" ? /[\\/]+$/ : /\/+$/;
	return value.length > root.length ? value.replace(seps, "") : value;
}

/** `~/.prismalens-dev/<checkout name>-<sha8 of its path>`: one per worktree, never the installed app's. */
export function devHome(
	user: string,
	checkout: string,
	p: typeof path.posix = path,
): string {
	const sha8 = createHash("sha256").update(checkout).digest("hex").slice(0, 8);
	return p.join(user, ".prismalens-dev", `${p.basename(checkout)}-${sha8}`);
}

/** Whether `child` is `parent` or below it, comparing real paths (case-insensitively on Windows). */
export function inside(
	child: string,
	parent: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	const p = platform === "win32" ? path.win32 : path.posix;
	const a = canonical(child, platform);
	const b = canonical(parent, platform);
	const fold = (s: string) => (platform === "win32" ? s.toLowerCase() : s);
	const rel = p.relative(fold(b), fold(a));
	const up = rel === ".." || rel.startsWith(`..${p.sep}`);
	return rel === "" || (!up && !p.isAbsolute(rel));
}

/** The real path of the deepest existing ancestor, with the rest appended; normalized only off-platform. */
function canonical(value: string, platform: NodeJS.Platform): string {
	const p = platform === "win32" ? path.win32 : path.posix;
	const abs = p.resolve(value);
	if (platform !== process.platform) return abs;
	let dir = abs;
	const rest: string[] = [];
	while (!existsSync(dir)) {
		const up = p.dirname(dir);
		if (up === dir) return abs;
		rest.unshift(p.basename(dir));
		dir = up;
	}
	try {
		return p.join(realpathSync.native(dir), ...rest);
	} catch {
		return abs;
	}
}
