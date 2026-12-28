// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `pl reset` — delete the home (database, secrets, logs) after naming the path and asking
 * (#606). Refuses a directory without `home.json`, so a mistyped `--home` or
 * `PRISMALENS_HOME=$HOME` never becomes `rm -rf $HOME`. `--set-aside` only renames a
 * 0.5 workspace, which 0.6.0 refuses to open (fslayout1 §2.4).
 */

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { parse, resolve } from "node:path";
import { defineCommand } from "citty";
import consola from "consola";
import { rmdirSync, rmSync } from "../host/config/held-files.js";
import { HOME_FLAG } from "./home-flag.js";

const WORKSPACE_MARKER = "home.json";

/** Why this path must not be deleted, or null when it is a workspace. */
export function refuseReason(dir: string, home = homedir()): string | null {
	const abs = resolve(dir);
	if (abs === parse(abs).root || abs === resolve(home)) {
		return `${abs} is not a PrismaLens home`;
	}
	if (!existsSync(abs)) return `${abs} does not exist; nothing to reset`;
	if (!lstatSync(abs).isDirectory()) return `${abs} is not a PrismaLens home`;
	if (!existsSync(resolve(abs, WORKSPACE_MARKER))) {
		return `${abs} has no ${WORKSPACE_MARKER}, so it is not a PrismaLens home`;
	}
	return null;
}

export default defineCommand({
	meta: {
		name: "reset",
		description:
			"Delete the home: database, secrets and logs. Stop `pl up` first.",
	},
	args: {
		home: HOME_FLAG,
		yes: {
			type: "boolean",
			description: "Skip the confirmation prompt",
		},
		"set-aside": {
			type: "boolean",
			description:
				"Rename a 0.5 workspace to <home>-0.5-<yyyymmdd> and change nothing else",
		},
	},
	async run({ args }) {
		if (args["set-aside"]) return setAside();
		const {
			homePaths,
			acquireBrowserLock,
			BROWSER_LOCK_FILE,
			acquireWorkspaceLock,
			readWorkspaceLockState,
		} = await import("../host/config/index.js");
		const dir = resolve(homePaths().home);
		const reason = refuseReason(dir);
		if (reason) {
			consola.error(reason);
			process.exit(1);
			return;
		}

		// Reset holds the workspace lock from here through the delete, so a
		// `pl up` cannot start in between; an owner it cannot read is never
		// taken for free (#776 review).
		const state = readWorkspaceLockState(dir);
		if (state.kind === "held") {
			consola.error(
				`PrismaLens is running on this home (pid ${state.owner.pid}, port ${state.owner.port}). Stop it first.`,
			);
			process.exit(1);
			return;
		}
		let release: () => void;
		try {
			release = acquireWorkspaceLock(dir, { port: 0 });
		} catch (error) {
			consola.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
			return;
		}

		let releaseBrowser: (() => void) | null = null;
		try {
			releaseBrowser = acquireBrowserLock(dir);
			if (!releaseBrowser) {
				consola.error("PrismaLens is open on this home. Quit it first.");
				process.exit(1);
				return;
			}
			if (!args.yes) {
				const confirmed = await consola.prompt(
					`Delete ${dir} and everything in it? This cannot be undone.`,
					{ type: "confirm", initial: false, cancel: "default" },
				);
				if (confirmed !== true) {
					consola.info("Nothing deleted.");
					return;
				}
			}
			// Windows can't unlink the open lock. Keep the marker until the data is gone (#1520).
			for (const name of readdirSync(dir)) {
				if (
					name !== BROWSER_LOCK_FILE &&
					name !== WORKSPACE_MARKER &&
					name !== "run"
				)
					rmSync(resolve(dir, name), { recursive: true, force: true });
			}
			rmSync(resolve(dir, "run"), { recursive: true, force: true });
			rmSync(resolve(dir, WORKSPACE_MARKER));
		} finally {
			releaseBrowser?.();
			release();
		}
		rmSync(resolve(dir, BROWSER_LOCK_FILE));
		try {
			rmdirSync(dir);
		} catch (error) {
			// A mounted home or a read-only parent can leave the empty directory.
			if (
				!["EACCES", "EPERM", "EBUSY", "EROFS"].includes(
					(error as NodeJS.ErrnoException).code ?? "",
				) ||
				readdirSync(dir).length
			)
				throw error;
		}
		consola.success(`Reset ${dir}. The next \`pl up\` starts from setup.`);
	},
});

async function setAside(): Promise<void> {
	const { homePaths, setAsideHome } = await import("../host/config/index.js");
	const dir = homePaths(process.env, process.platform, { inspect: false }).home;
	try {
		const to = setAsideHome(dir);
		consola.success(
			`Moved ${dir} to ${to}. The next \`pl up\` starts a new home.`,
		);
	} catch (error) {
		consola.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
