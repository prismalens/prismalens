// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `pl upgrade` — upgrade through the channel this copy came from (#717): npm,
 * the installer, Homebrew or Scoop run their own command; the desktop app gets a
 * download link. Refuses while `pl up` holds the workspace, because replacing a
 * running install's files mid-flight can crash it.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCommand } from "citty";
import consola from "consola";
import { findOnPath, notOnPath } from "../host/config/harness-selection.js";
import {
	type InstallChannel,
	installedManagerPackage,
	installerArgv,
	isNightlyVersion,
	isOlder,
	managerPackage,
	managerSwitchCommand,
	parseVersion,
	readWindowsUnit,
	type UpdateChannel,
	type UpdateOwner,
} from "../host/config/index.js";
import { assertKnownFlags } from "./flags.js";
import { brewLeftVersion } from "./homebrew.js";
import { lockBase } from "./instance-check.js";
import {
	installerBinDir,
	lockReleased,
	runAction,
	serviceFailed,
} from "./service.js";
import { windowsProgram } from "./service-unit.js";
import {
	isNewer,
	lookupLatestVersion,
	releaseReadiness,
} from "./update-notice.js";
import {
	awaitTrial,
	completePendingRestore,
	finish,
	keptText,
	readTrial,
	settleTrial,
	switchInstallerRuntime,
	type Trial,
	type TrialDeps,
	takeSnapshot,
} from "./upgrade-trial.js";
import { cliVersion } from "./version.js";
import { windowsSpawnPlan } from "./windows-spawn.js";

type Config = typeof import("../host/config/index.js");

/**
 * The env an upgrade command runs in. On Windows it drops PSModulePath: a PowerShell 7 terminal's
 * value reaches the Windows PowerShell that the installer and Scoop run, which then can't load its
 * own Get-FileHash. Each PowerShell rebuilds its default when the variable is unset (#965).
 */
export function upgradeEnv(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
	if (platform !== "win32") return env;
	return {
		...Object.fromEntries(
			Object.entries(env).filter(
				([key]) => key.toLowerCase() !== "psmodulepath",
			),
		),
		// A package manager's own .cmd starts Node or PowerShell by name; cmd.exe then uses PATH only.
		NoDefaultCurrentDirectoryInExePath: "1",
	};
}

/** What npm's launcher told the runtime it started (#717); null outside the launcher. */
export interface LauncherInfo {
	node: string;
	launcher: string;
	version: string;
}

export function launcherInfo(env: NodeJS.ProcessEnv): LauncherInfo | null {
	const {
		PRISMALENS_LAUNCHER: launcher,
		PRISMALENS_LAUNCHER_NODE: node,
		PRISMALENS_LAUNCHER_VERSION: version,
	} = env;
	return launcher && node && version ? { launcher, node, version } : null;
}

const npmInstall = (version: string, platform: NodeJS.Platform) =>
	upgradeArgv("npm", version, platform) as string[];

/**
 * The commands that move a launcher install to `target`, and those that undo them when one fails.
 * Each switch downloads and verifies before the launcher flips its pointer, and refuses a
 * runtime older than the workspace database, so a failed step leaves the pointer as it was.
 */
export function launcherSteps(
	info: LauncherInfo,
	target: string,
	workspace: string,
	platform: NodeJS.Platform = process.platform,
): { steps: string[][]; undo: string[][] } {
	const launcher = (...args: string[]) => [
		info.node,
		info.launcher,
		"--launcher-switch",
		...args,
		"--home",
		workspace,
	];
	// The target decides, not the channel: a stable release can overtake the newest nightly.
	if (isNightlyVersion(target))
		return { steps: [launcher("nightly", "--version", target)], undo: [] };
	// A stable runtime is the launcher's own version, so any other stable comes from npm.
	if (target === info.version) return { steps: [launcher("stable")], undo: [] };
	return {
		steps: [npmInstall(target, platform), launcher("stable")],
		undo: [npmInstall(info.version, platform)],
	};
}

/**
 * The steps that put back the runtime a failed trial started from: the one the trial
 * recorded, never the launcher's shared `previous`, which another workspace may have moved.
 */
export function rollbackSteps(
	info: LauncherInfo,
	trial: Trial,
	workspace: string,
	platform: NodeJS.Platform = process.platform,
): string[][] {
	// --restore: putting back the recorded runtime is no downgrade; older launchers ignore it.
	const launcher = (...args: string[]) => [
		info.node,
		info.launcher,
		"--launcher-switch",
		...args,
		"--restore",
		"--home",
		workspace,
	];
	const from = trial.runtime;
	// 0.5.1-0.5.5 record no runtime: they ran from npm's own package, not a launcher, so
	// putting that version back is an npm install; the launcher's previous never held it.
	if (!from) return [npmInstall(trial.from, platform)];
	// Only a stable target changed npm's launcher. A stable runtime is its launcher's own
	// version, so a recorded stable (also a pruned nightly's fallback) needs that launcher back.
	const now = isNightlyVersion(trial.to) ? from.launcher : trial.to;
	const wanted = from.channel === "stable" ? from.version : from.launcher;
	const reinstall = now !== wanted ? [npmInstall(wanted, platform)] : [];
	return [
		...reinstall,
		from.channel === "nightly"
			? launcher("nightly", "--version", from.version)
			: launcher("stable"),
	];
}

/** Long enough for a slow download of a ~90 MB archive, short enough that a hang ends. */
export const STEP_TIMEOUT_MS = 20 * 60 * 1000;

type Spawn = (argv: string[]) => {
	status: number | null;
	error?: Error;
	signal?: string | null;
};

const spawnStep: Spawn = ([command = "", ...args]) => {
	const program = findOnPath(command);
	if (!program) return { status: null, error: notOnPath(command) };
	const plan = windowsSpawnPlan(program, args);
	return spawnSync(plan.command, plan.args, {
		windowsHide: true,
		...plan.options,
		stdio: "inherit",
		env: upgradeEnv(),
		timeout: STEP_TIMEOUT_MS,
	});
};

/** Runs `steps` in order; on a failure runs `undo` and says which step failed and why. */
export function runSteps(
	steps: string[][],
	undo: string[][],
	spawn: Spawn = spawnStep,
): { ok: true } | { ok: false; failed: string; undone: boolean } {
	for (const argv of steps) {
		const r = spawn(argv);
		if (r.status === 0) continue;
		const why = r.error
			? r.error.message
			: r.signal
				? `ended by ${r.signal}`
				: `exited ${r.status}`;
		const undone = undo.every((u) => spawn(u).status === 0);
		return { ok: false, failed: `${argv.join(" ")} (${why})`, undone };
	}
	return { ok: true };
}

/** The `pl` a Windows service runs when it isn't this install's own; null when it is. */
export function foreignService(
	config: Config,
	unitPath: string,
	exists: (path: string) => boolean = existsSync,
): string | null {
	const unit = readWindowsUnit(unitPath);
	if (!unit) return null;
	const mine = windowsProgram({
		channel: config.installChannel(),
		argv1: process.argv[1] ?? "",
		execPath: process.execPath,
		installerBinDir: installerBinDir(config),
		npmLauncher: process.env.PRISMALENS_LAUNCHER,
		npmLauncherNode: process.env.PRISMALENS_LAUNCHER_NODE,
		exists,
	});
	const same =
		mine.length === unit.program.length &&
		mine.every((p, i) => p.toLowerCase() === unit.program[i]?.toLowerCase());
	return same ? null : unit.program.join(" ");
}

/** How `channel` puts `version` back after a failed trial; a reason when it can't (#766). */
export function switchBackFor(
	config: Config,
	trial: Trial,
): () => string | null {
	const channel = trial.channel as InstallChannel;
	const version = trial.from;
	return () => {
		if (channel === "installer") {
			const binDir = installerBinDir(config);
			if (!binDir) return "the installer's receipt has no bin_dir";
			return switchInstallerRuntime({
				dataDir: config.installerDataDir(),
				binDir,
				version,
			});
		}
		const info = channel === "npm" ? launcherInfo(process.env) : null;
		if (info) {
			// The database is restored by now, so the launcher's migration check passes.
			const workspace =
				config.installedService()?.workspace ?? config.getAppDataDir();
			const r = runSteps(rollbackSteps(info, trial, workspace), []);
			return r.ok ? null : `couldn't switch back to ${version}: ${r.failed}`;
		}
		if (channel === "npm") {
			const argv = upgradeArgv("npm", version) as string[];
			consola.start(`Reinstalling ${version}: ${argv.join(" ")}`);
			const r = spawnStep(argv);
			return r.status === 0 ? null : `npm couldn't reinstall ${version}`;
		}
		return `${channel} can't reinstall ${version}; install it with the installer or npm`;
	};
}

/**
 * The version the printed upgrade command names. On npm it is the resolved target: on
 * nightly the target can be a stable release that overtook the newest nightly.
 */
export function commandVersion(
	channel: InstallChannel,
	pinned: string | null,
	target: string,
): string | undefined {
	return pinned ?? (channel === "npm" ? target : undefined);
}

/** `--version`'s value in the one release grammar (#1239), one leading `v` dropped; null when it isn't one. */
export function pinnedVersionValid(version: string): string | null {
	return parseVersion(version);
}

/** The opt-in for an older version: the user's own call, warned about, never a default (#1239). */
export const allowDowngrade = (env: NodeJS.ProcessEnv = process.env) =>
	env.PRISMALENS_ALLOW_DOWNGRADE === "1";

/**
 * The release channel this upgrade follows. `requested` (`--channel`) is
 * validated and saved to the workspace first; a saved nightly on a non-npm
 * install falls back to stable, with a note.
 */
export function resolveUpdateChannel(
	config: Pick<
		Config,
		| "readUpdateChannel"
		| "writeUpdateChannel"
		| "nightlyBlockedBy"
		| "nightlyBlockedText"
	>,
	workspace: string,
	owner: UpdateOwner,
	requested: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	fallback: UpdateChannel = "stable",
): { channel: UpdateChannel; note?: string } | { error: string } {
	let saveNote: string | undefined;
	if (requested !== undefined) {
		const wanted = requested.trim().toLowerCase();
		if (wanted !== "stable" && wanted !== "nightly")
			return {
				error: `--channel takes stable or nightly, not "${requested}".`,
			};
		if (wanted === "nightly" && config.nightlyBlockedBy(owner))
			return { error: config.nightlyBlockedText(owner) ?? "" };
		config.writeUpdateChannel(workspace, wanted);
		const read = config.readUpdateChannel(workspace, env, fallback);
		saveNote =
			read === wanted
				? `Release channel set to ${wanted}.`
				: `Release channel saved as ${wanted}, but PRISMALENS_UPDATE_CHANNEL=${read} overrides it while it is set.`;
	}
	// One fallback for both paths: the env can still say nightly after --channel stable.
	const saved = config.readUpdateChannel(workspace, env, fallback);
	if (saved === "nightly" && config.nightlyBlockedBy(owner)) {
		const fallback = config.nightlyBlockedText(owner) ?? "";
		return {
			channel: "stable",
			note: saveNote ? `${saveNote} ${fallback}` : fallback,
		};
	}
	return saveNote ? { channel: saved, note: saveNote } : { channel: saved };
}

/**
 * For an installer copy already at the newest release: how to add the desktop app when the
 * installer's receipt says it isn't installed and wasn't declined (desktop=0).
 */
export function desktopAppHint(
	receipt: string | null,
	rerun: string,
	exists: (path: string) => boolean = existsSync,
): string | null {
	if (receipt === null || /^desktop=0\r?$/m.test(receipt)) return null;
	const app = receiptField(receipt, "desktop_app");
	const appVersion = receiptField(receipt, "desktop_version");
	const cli = receiptField(receipt, "version");
	const skip = receiptField(receipt, "desktop_skip");
	// A rerun may skip again, so a recorded reason is shown rather than promising the app.
	if (!app && skip)
		return `The last installer run skipped the desktop app: ${skip}. If that has changed, run the installer again: ${rerun}`;
	if (!/^desktop=1\r?$/m.test(receipt) || /^desktop_app=\r?$/m.test(receipt))
		return `The desktop app isn't installed beside this copy. To add it, run the installer again: ${rerun}`;
	if (app && !exists(app))
		return `The desktop app isn't at ${app} any more. To put it back, run the installer again: ${rerun}`;
	if (appVersion && cli && appVersion !== cli)
		return `The desktop app is still ${appVersion} beside PrismaLens ${cli}. To update it, quit it and run the installer again: ${rerun}`;
	return null;
}

/** After a rollback: the installer's app stays at the version the trial installed. */
export function desktopRollbackNote(
	receipt: string | null,
	from: string,
	rerun: string,
): string | null {
	if (receipt === null || !/^desktop=1\r?$/m.test(receipt)) return null;
	const appVersion = receiptField(receipt, "desktop_version");
	if (!appVersion || appVersion === from) return null;
	return `The desktop app is still ${appVersion}, and opening it would migrate the restored database again. Keep it closed and run: ${rerun}`;
}

function receiptField(receipt: string, key: string): string {
	return new RegExp(`^${key}=(.*?)\\r?$`, "m").exec(receipt)?.[1] ?? "";
}

/**
 * Whether the desktop app's own package (Homebrew's prismalens-app cask, Scoop's prismalens-app)
 * sits beside this copy, found from where this copy's node runs.
 */
export function appPackageInstalled(
	channel: InstallChannel,
	execPath: string = process.execPath,
	exists: (path: string) => boolean = existsSync,
): boolean {
	const manager =
		channel === "homebrew" || channel === "scoop" ? channel : null;
	if (!manager) return false;
	const location = installedManagerPackage(manager, execPath);
	if (!location) return false;
	const app = managerPackage(manager, location.channel, "desktop");
	if (!app) return false;
	return manager === "homebrew"
		? exists(`${location.root}/Caskroom/${app}`)
		: exists(join(location.root, app));
}

/** argv to run for `channel`, or null when the user has to act (desktop); `withApp` upgrades the app's package too. */
export function upgradeArgv(
	channel: InstallChannel,
	version: string,
	platform: NodeJS.Platform = process.platform,
	withApp = false,
): string[] | null {
	const owner = channel === "electron" ? "unknown" : channel;
	const releaseChannel = isNightlyVersion(version) ? "nightly" : "stable";
	const app = withApp
		? managerPackage(owner, releaseChannel, "desktop")
		: undefined;
	const packages = [managerPackage(owner, releaseChannel), app].filter(
		(name): name is string => name !== undefined,
	);
	switch (channel) {
		case "npm":
			return ["npm", "install", "-g", `prismalens@${version}`];
		case "installer":
			return installerArgv(version, platform);
		case "homebrew":
			return ["brew", "upgrade", ...packages];
		case "scoop":
			return ["scoop", "update", ...packages];
		default:
			return null;
	}
}

/** Settles a service trial and reports the outcome plus any installer desktop-app rollback guidance. */
export async function settleUpgradeTrial(input: {
	deps: TrialDeps;
	receiptPath: string;
	rerunCommand: string;
	log: { error: (message: string) => void; warn: (message: string) => void };
}): Promise<boolean> {
	const { deps, receiptPath, rerunCommand, log } = input;
	const outcome = await settleTrial(deps);
	if (outcome.result === "committed") {
		if (!outcome.reason) return true;
		log.error(keptText(outcome.to, outcome.reason, "pl service restart"));
		return false;
	}
	if (outcome.result === "superseded") {
		log.error(
			`Another upgrade took over before ${deps.trial.to} was checked, so this one changed nothing more. See: pl service status`,
		);
		return false;
	}
	const restored = outcome.restored !== false;
	const rolledBack = outcome.result === "rolled-back";
	log.error(
		rolledBack
			? `${deps.trial.to} didn't come up (${outcome.reason}). ${restored ? `The database is restored and ${deps.trial.from} runs again` : `${deps.trial.from} runs again, on the database it was using`}.`
			: restored
				? `${deps.trial.to} didn't come up. The database is restored to before the upgrade, but ${outcome.reason}.`
				: `${deps.trial.to} didn't come up (${outcome.reason}).`,
	);
	const note =
		(restored || rolledBack) && deps.trial.channel === "installer"
			? desktopRollbackNote(
					existsSync(receiptPath) ? readFileSync(receiptPath, "utf8") : null,
					deps.trial.from,
					rerunCommand,
				)
			: null;
	if (note) log.warn(note);
	return false;
}

export default defineCommand({
	meta: {
		name: "upgrade",
		description:
			"Upgrade PrismaLens the way it was installed (npm, installer, Homebrew or Scoop). If a background service's new version can't open your data, the old version and its data come back",
	},
	args: {
		version: {
			type: "string",
			description: "Install this version instead of the newest",
		},
		channel: {
			type: "string",
			description:
				"Follow stable or nightly. Homebrew and Scoop use separate packages for each channel",
		},
		check: {
			type: "boolean",
			description: "Only say whether a newer version exists",
		},
		"trial-seconds": {
			type: "string",
			description:
				"With a background service: how long to wait for the new version to answer (default 120)",
		},
	},
	async run({ args, cmd }) {
		assertKnownFlags(args, cmd);
		const config = (await import(
			"../host/config/index.js"
		)) as typeof import("../host/config/index.js");
		const current = cliVersion();
		const channel = config.installChannel();
		const info = channel === "npm" ? launcherInfo(process.env) : null;
		// The service runs this install whatever workspace it serves, so its
		// workspace is the one trialled and whose channel counts; `pl upgrade` takes no --home (#673 w54).
		const service = config.installedService();
		const workspace = service?.workspace ?? config.getAppDataDir();
		// The service's home is checked like the CLI's own before anything is written in it.
		try {
			config.readHomeMarker(workspace);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		}

		const owner = config.updateOwner();
		const installedChannel = config.installedUpdateChannel(owner, current);
		const chosen = resolveUpdateChannel(
			config,
			workspace,
			owner,
			args.channel === undefined ? undefined : String(args.channel),
			process.env,
			installedChannel,
		);
		if ("error" in chosen) {
			consola.error(chosen.error);
			process.exit(1);
		}
		if (chosen.note) consola.info(chosen.note);
		const updateChannel = chosen.channel;
		const needsArchives = channel !== "npm" || info !== null;
		const checkDownloads = async (version: string, pending: string) => {
			if (!needsArchives) return null;
			const status = await releaseReadiness(version);
			if (status === "failed")
				return `Couldn't check the downloads for ${version}. Try again in a few minutes.`;
			return status === "pending" ? pending : null;
		};

		const raw = args.version === undefined ? null : String(args.version);
		const pinned = raw === null ? null : pinnedVersionValid(raw);
		if (raw !== null && pinned === null) {
			consola.error(
				`--version takes an exact version like 0.5.1 or 0.5.2-nightly.20261111.1, not "${raw}".`,
			);
			process.exit(1);
		}
		if (pinned && isNightlyVersion(pinned) && config.nightlyBlockedBy(owner)) {
			consola.error(config.nightlyBlockedText(owner));
			process.exit(1);
		}
		if (pinned && (channel === "homebrew" || channel === "scoop")) {
			consola.error(
				`${channel === "homebrew" ? "Homebrew" : "Scoop"} installs only its newest version. Upgrade without --version, or use the installer for a specific one.`,
			);
			process.exit(1);
		}

		let target: string;
		if (pinned) {
			const downgrade = isOlder(pinned, current) && allowDowngrade();
			if (!isNewer(pinned, current) && !downgrade) {
				consola.error(
					pinned === current
						? `PrismaLens ${current} is already installed.`
						: `${pinned} is older than the ${current} installed. A workspace ${current} has migrated won't open in ${pinned}; see https://docs.prismalens.io/install/ before going back. Set PRISMALENS_ALLOW_DOWNGRADE=1 to install it anyway.`,
				);
				process.exit(1);
			}
			if (downgrade)
				consola.warn(
					`Installing ${pinned}, older than the ${current} installed, because PRISMALENS_ALLOW_DOWNGRADE=1. If ${current} migrated the workspace, pl up refuses to start until you restore the backup in ${join(workspace, "data", "backups")} made before that migration.`,
				);
			// Refused above without the network; the archives are checked only for a version that may install.
			const problem = await checkDownloads(
				pinned,
				`There is no PrismaLens ${pinned} release with downloads attached.`,
			);
			if (problem) {
				consola.error(problem);
				process.exit(1);
			}
			target = pinned;
		} else {
			const lookup = await lookupLatestVersion(
				fetch,
				updateChannel,
				Boolean(managerPackage(owner, "nightly")),
			);
			const latest = lookup.version;
			// Choosing stable on a nightly only records the channel; going back to a stable waits (#1239).
			if (!latest && updateChannel === "stable" && isNightlyVersion(current)) {
				consola.info(
					`This copy stays on nightly ${current} until a stable release newer than it is out. GitHub couldn't be reached to check for one now.`,
				);
				return;
			}
			if (!latest) {
				consola.error(
					`Couldn't find the newest ${updateChannel} release: ${lookup.reason}. Pass --version to pick one.`,
				);
				process.exit(1);
			}
			if (!isNewer(latest, current)) {
				const note =
					updateChannel === "stable"
						? config.leavingNightlyNote(current, latest)
						: null;
				if (note) consola.info(note);
				else
					consola.success(
						`PrismaLens ${current} is the newest ${updateChannel} release.`,
					);
				const hint =
					channel === "installer"
						? desktopAppHint(
								((file) =>
									existsSync(file) ? readFileSync(file, "utf8") : null)(
									join(config.installerDataDir(), "receipt"),
								),
								config.upgradeCommand("installer", process.platform),
							)
						: null;
				if (hint) consola.info(hint);
				return;
			}
			const problem = await checkDownloads(
				latest,
				`${latest} is out but its downloads are still being built. Try again in a few minutes.`,
			);
			if (problem) {
				consola.info(problem);
				return;
			}
			target = latest;
		}

		const command = config.upgradeCommand(
			channel,
			process.platform,
			commandVersion(channel, pinned, target),
			updateChannel,
		);
		const switchCommand = managerSwitchCommand(
			owner,
			installedChannel,
			updateChannel,
		);
		if (args.check) {
			consola.info(
				`${target} is available on the ${updateChannel} channel (you have ${current}, installed with ${channel}). Upgrade with: ${switchCommand ?? (managerPackage(owner, updateChannel) ? command : `pl upgrade${pinned ? ` --version ${pinned}` : ""}`)}`,
			);
			return;
		}
		if (switchCommand) {
			consola.info(
				`Quit PrismaLens, then switch packages with: ${switchCommand}`,
			);
			return;
		}

		const plan = info ? launcherSteps(info, target, workspace) : null;
		const argv = plan
			? plan.steps[0]
			: upgradeArgv(
					channel,
					target,
					process.platform,
					appPackageInstalled(channel),
				);
		if (!argv) {
			consola.info(`The desktop app upgrades by download: ${command}`);
			return;
		}

		// A background service on this workspace is stopped for the upgrade and started again after (#732).
		const kind = config.serviceManagerKind();
		const uid = process.getuid?.() ?? 0;
		const viaService = kind !== null && service !== null;
		const foreign =
			viaService &&
			kind === "schtasks" &&
			foreignService(config, service.unitPath);
		if (foreign) {
			// The service file is the account's: it may run another copy, which this upgrade doesn't change.
			consola.error(
				`The background service runs ${foreign}, not this pl, so this upgrade would leave it on its version. Upgrade with that copy, or point the service here first with: pl service install`,
			);
			process.exit(1);
		}
		const startService = async () =>
			!viaService || (await runAction(kind, "start", service.unitPath, uid));
		const trialMs = Number(args["trial-seconds"] ?? 120) * 1000;
		if (!(trialMs > 0)) {
			consola.error("--trial-seconds takes a positive number.");
			process.exit(1);
		}
		const serves = (version: string) =>
			awaitTrial({
				base: lockBase(service as { host?: string; port: number }),
				instanceId: config.readHomeMarker(workspace)?.instanceId ?? "",
				version,
				deadlineMs: trialMs,
				logPath: join(workspace, "logs", "service.log"),
				serviceProbe: viaService ? () => serviceFailed(kind, uid) : undefined,
			});
		const settle = (trial: Trial) =>
			settleUpgradeTrial({
				deps: {
					workspace,
					trial,
					check: () => serves(trial.to),
					stop: async () => {
						if (
							!(await runAction(
								kind as "systemd",
								"stop",
								service?.unitPath ?? "",
								uid,
							))
						)
							return false;
						const free = () =>
							config.readWorkspaceLockState(workspace).kind !== "held";
						await lockReleased(free);
						return free();
					},
					// Rolled back only once the previous version serves this home again.
					start: async (version) =>
						(await startService()) && (await serves(version)).ok,
					switchBack: switchBackFor(config, trial),
				},
				receiptPath: join(config.installerDataDir(), "receipt"),
				rerunCommand: config.upgradeCommand(
					"installer",
					process.platform,
					trial.from,
				),
				log: consola,
			});
		if (viaService) {
			try {
				if (completePendingRestore(workspace))
					consola.warn(
						"Finished restoring the database from an interrupted rollback.",
					);
			} catch (error) {
				if (!(error instanceof config.WorkspaceLockedError)) throw error;
				consola.error(error.message);
				process.exit(1);
			}
			const leftover = readTrial(workspace);
			if (leftover) {
				consola.warn(
					`An upgrade from ${leftover.from} to ${leftover.to} didn't finish; checking it first.`,
				);
				await startService();
				if (!(await settle(leftover))) process.exit(1);
				consola.info(
					"That upgrade is now settled. Run pl upgrade again to continue.",
				);
				return;
			}
			consola.start("Stopping the background service for the upgrade…");
			if (!(await runAction(kind, "stop", service.unitPath, uid)))
				process.exit(1);
			await lockReleased(
				() => config.readWorkspaceLockState(workspace).kind !== "held",
			);
		}
		const lock = [workspace, config.getAppDataDir()]
			.map((w) => config.readWorkspaceLockState(w))
			.find((state) => state.kind === "held");
		if (lock?.kind === "held") {
			consola.error(
				`pl up is running (pid ${lock.owner.pid}). Stop it first, then run pl upgrade again.`,
			);
			await startService();
			process.exit(1);
		}

		// Stopped, so the copy is consistent; the new version migrates only after this (#766).
		let trial: Trial | null = null;
		if (viaService) {
			try {
				trial = takeSnapshot(workspace, {
					from: current,
					to: target,
					channel,
					startedAt: new Date().toISOString(),
					...(info && {
						runtime: {
							channel:
								process.env.PRISMALENS_RUNTIME_CHANNEL === "nightly"
									? "nightly"
									: "stable",
							version: current,
							launcher: info.version,
						},
					}),
				});
			} catch (error) {
				// Another copy took the home since the check above.
				if (!(error instanceof config.WorkspaceLockedError)) throw error;
				consola.error(error.message);
				await startService();
				process.exit(1);
			}
		}
		const steps = plan?.steps ?? [argv];
		consola.start(
			`Upgrading ${current} → ${target} with ${channel}: ${steps.map((step) => step.join(" ")).join(" && ")}`,
		);
		const result = runSteps(steps, plan?.undo ?? []);
		const unmoved = result.ok && channel === "homebrew" && brewLeftVersion();
		if (!result.ok || unmoved) {
			const undone =
				!result.ok && plan?.undo.length
					? result.undone
						? ` npm's launcher is back on ${info?.version}.`
						: ` npm's launcher could not be put back: run npm install -g prismalens@${info?.version}.`
					: "";
			consola.error(
				result.ok
					? `${argv.join(" ")} left PrismaLens on ${current}: Homebrew may not have ${target} yet. Run pl upgrade again in a few minutes.`
					: `The upgrade stopped at ${result.failed}; ${current} is still the version that runs.${undone} Run it yourself: ${command}`,
			);
			if (trial) {
				finish(workspace, {
					from: current,
					to: target,
					result: "rolled-back",
					reason: result.ok
						? "Homebrew didn't install a newer version"
						: "the upgrade command failed before anything changed",
					at: new Date().toISOString(),
				});
			}
			await startService();
			process.exit(1);
		}
		if (trial) {
			consola.start(`Starting ${target} as a trial…`);
			await startService();
			if (!(await settle(trial))) process.exit(1);
			consola.success(
				`Upgraded to ${target}; the background service is running it.`,
			);
			return;
		}
		consola.success(`Upgraded to ${target}. Start it with pl up.`);
	},
});
