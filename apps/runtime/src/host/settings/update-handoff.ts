// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The detached half of Install and restart (#724). The old server starts this
 * with its own Node and exits; this waits for it, brings the new version up
 * (a terminal copy) or lets the service manager do it, and watches `/api/instance`.
 * If the new version never reports itself, it stops it, takes the workspace lock
 * and puts the previous runtime, and the database backup the new version's
 * migration took, back, then starts the previous version again. Once the new version
 * has committed to the home, nothing is put back.
 */

import { type ChildProcess, spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	openSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { killProcessTree } from "@prismalens/agent-host";
import { spawnProgram } from "@prismalens/agent-host/spawn";
import { Agent, fetch } from "undici";
import {
	failureLine,
	keptText,
	laterUpdate,
	readLastLogLines,
	recordKept,
	updateCommitted,
} from "../../cli/upgrade-trial.js";
import {
	completePendingRestore,
	stageRestore,
} from "../../store/migrator/index.js";
import { isProcessAlive } from "../../threads/dispatch/process-signals.js";
import * as clock from "../clock.js";
import { renameSync } from "../config/held-files.js";
import {
	acquireWorkspaceLock,
	BACKUPS_DIR,
	backupsNewestFirst,
	DATABASE_FILE,
	installedService,
	loadLaunchdAgent,
	readHomeMarker,
	readWindowsUnit,
	SERVICE_LOG_CAP,
	serviceOwnsWorkspace,
	serviceUnitPath,
	startTask,
	stopTask,
	UPDATE_PATHS,
	WorkspaceLockedError,
} from "../config/index.js";

export const RESULT_FILE = UPDATE_PATHS.result;

/** An ordinary shutdown forces itself to exit after 10 s; past this, the new version is killed. */
const STOP_GRACE_MS = 15_000;
const RELEASE_DEADLINE_MS = 30_000;
/** Past a health check that times out and the sleep after it. */
const LONGEST_STEP_MS = 5_000;

export interface HandoffConfig {
	/** The old server's pid; nothing starts until it has exited. */
	pid: number;
	mode: "terminal" | "systemd" | "launchd" | "schtasks";
	from: string;
	to: string;
	healthUrl: string;
	workspaceDir: string;
	/** Epoch millis the install began; only backups newer than this are restored. */
	startedAt: number;
	deadlineMs: number;
	logPath: string;
	/** The installer's wrappers and runtimes, for switching back. */
	binDir: string;
	runtimeRoot: string;
	/** `pl up`'s own argv after `pl`, for a terminal copy. */
	upArgs: string[];
	platform: NodeJS.Platform;
	uid: number;
	/** The Windows service's token when the update began: the task the handoff may stop and start. */
	serviceToken?: string;
}

export interface HandoffResult {
	from: string;
	to: string;
	result: "done" | "failed";
	reason?: string;
	at: string;
	/** On disk: the `startedAt` of the install it judges. Older versions don't write it. */
	startedAt?: number;
}

export interface HandoffDeps {
	alive(pid: number): boolean;
	/** What the server at `url` says it is; null when nothing answers. */
	health(
		url: string,
	): Promise<{ version?: unknown; instanceId?: unknown } | null>;
	sleep(ms: number): Promise<void>;
	now(): number;
	/** Starts a detached `pl up`; returns a probe that is true once it has exited. */
	launch(
		runtimeDir: string,
		cfg: HandoffConfig,
	): { exited(): boolean; kill(signal: "SIGTERM" | "SIGKILL"): void };
	run(argv: string[]): boolean;
	/** Stops or starts the Windows task; null, or why it failed. */
	task(action: "stop" | "start", cfg: HandoffConfig): Promise<string | null>;
}

function launcher(runtimeDir: string, platform: NodeJS.Platform): string {
	return join(runtimeDir, "bin", platform === "win32" ? "pl.cmd" : "pl");
}

/** Point the `pl` wrappers and the receipt back at `version`'s runtime. */
export function switchWrappers(
	binDir: string,
	runtimeRoot: string,
	from: string,
	to: string,
	dataDir: string,
): string | null {
	if (!existsSync(join(runtimeRoot, to))) return `runtime ${to} is gone`;
	for (const name of ["pl", "prismalens", "pl.cmd", "prismalens.cmd"]) {
		const path = join(binDir, name);
		if (!existsSync(path)) continue;
		const body = readFileSync(path, "utf8");
		// The path may be relative to the wrapper. With the separators, 0.6.1 never matches in 0.6.10.
		const runtime = (version: string) =>
			`${sep}${join(basename(runtimeRoot), version)}${sep}`;
		const next = body.split(runtime(from)).join(runtime(to));
		if (next !== body) writeFileSync(path, next, { mode: 0o755 });
	}
	const receipt = join(dataDir, "receipt");
	if (existsSync(receipt)) {
		writeFileSync(
			receipt,
			readFileSync(receipt, "utf8").replace(/^version=.*$/m, `version=${to}`),
		);
	}
	return null;
}

/**
 * The migration runner's newest backup taken after `since`, staged beside the database;
 * null when the new version never migrated. The caller holds the workspace lock.
 */
export async function stageBackup(
	workspaceDir: string,
	since: number,
): Promise<string | null> {
	const dir = join(workspaceDir, BACKUPS_DIR);
	const newest = backupsNewestFirst(dir).find((b) => b.at >= since);
	if (!newest) return null;
	await stageRestore(join(workspaceDir, DATABASE_FILE), join(dir, newest.name));
	return newest.name;
}

/** Leaves the file to a later install once that one has replaced this handoff's config. */
function writeResult(cfg: HandoffConfig, result: HandoffResult): void {
	try {
		const file = join(cfg.workspaceDir, UPDATE_PATHS.handoff);
		const latest = existsSync(file)
			? (JSON.parse(readFileSync(file, "utf8")) as HandoffConfig)
			: cfg;
		if (latest.startedAt !== cfg.startedAt) return;
		writeFileSync(
			join(cfg.workspaceDir, RESULT_FILE),
			`${JSON.stringify({ ...result, startedAt: cfg.startedAt })}\n`,
		);
	} catch {
		// The next About read simply shows no outcome.
	}
}

export function readHandoffResult(workspaceDir: string): HandoffResult | null {
	try {
		const raw = JSON.parse(
			readFileSync(join(workspaceDir, RESULT_FILE), "utf8"),
		) as HandoffResult;
		return typeof raw.to === "string" && typeof raw.result === "string"
			? raw
			: null;
	} catch {
		return null;
	}
}

export const systemdHandoffUnit = () =>
	`prismalens-update-${process.pid}.service`;

/**
 * argv that runs the handoff in a systemd unit of its own. A child of the service, detached or
 * not, stays in its cgroup, and systemd kills that whole group when the service stops or exits.
 */
export function systemdHandoffArgv(
	handoff: string[],
	env: NodeJS.ProcessEnv,
): string[] {
	const [node, ...args] = handoff;
	return [
		"systemd-run",
		"--user",
		"--collect",
		`--unit=${systemdHandoffUnit()}`,
		// Returns once the handoff is running, not merely queued.
		"--property=Type=exec",
		// Where the handoff looks for the service's unit file.
		...(env.XDG_CONFIG_HOME
			? [`--setenv=XDG_CONFIG_HOME=${env.XDG_CONFIG_HOME}`]
			: []),
		"--",
		node,
		// systemd expands $NAME in arguments, though not in the program's own path.
		...args.map((arg) => arg.replaceAll("$", () => "$$")),
	];
}

function stopService(cfg: HandoffConfig, deps: HandoffDeps): void {
	if (cfg.mode === "systemd")
		deps.run(["systemctl", "--user", "stop", "prismalens.service"]);
	// Unloaded, not signalled: KeepAlive starts a job again after a signal.
	if (cfg.mode === "launchd")
		deps.run(["launchctl", "bootout", launchdTarget(cfg)]);
}

const launchdTarget = (cfg: HandoffConfig) =>
	`gui/${cfg.uid}/io.prismalens.server`;

/** Starts the service again; null, or the command that kept failing. */
async function startService(
	cfg: HandoffConfig,
	deps: HandoffDeps,
): Promise<string | null> {
	const failed = (argv: string[]) =>
		`could not start the service again: ${argv.join(" ")} failed`;
	if (cfg.mode === "launchd") {
		const plist = serviceUnitPath(cfg.platform) ?? "";
		if (!(await loadLaunchdAgent(cfg.uid, plist, deps)))
			return failed(["launchctl", "bootstrap", `gui/${cfg.uid}`, plist]);
		deps.run(["launchctl", "kickstart", launchdTarget(cfg)]);
		return null;
	}
	const start = ["systemctl", "--user", "start", "prismalens.service"];
	deps.run(["systemctl", "--user", "reset-failed", "prismalens.service"]);
	return deps.run(start) ? null : failed(start);
}

/**
 * Takes the workspace lock and returns once the stopped version is gone, or says why it isn't.
 * A free lock alone proves nothing: a version still loading hasn't taken it yet.
 */
async function claimWorkspace(
	cfg: HandoffConfig,
	deps: HandoffDeps,
	child: ReturnType<HandoffDeps["launch"]> | null,
): Promise<{ release: () => void } | { heldBy: string }> {
	const start = deps.now();
	let release: (() => void) | null = null;
	let heldBy = "";
	let killed = false;
	for (;;) {
		if (!release)
			try {
				release = acquireWorkspaceLock(cfg.workspaceDir, {
					port: 0,
					starting: true,
				});
				heldBy = `${cfg.to} didn't stop`;
			} catch (error) {
				heldBy = errorText(error);
				if (!(error instanceof WorkspaceLockedError)) return { heldBy };
			}
		if (release && (!child || child.exited())) return { release };
		if (deps.now() - start >= RELEASE_DEADLINE_MS) {
			release?.();
			return { heldBy };
		}
		if (!killed && deps.now() - start >= STOP_GRACE_MS) {
			killed = true;
			child?.kill("SIGKILL");
		}
		await deps.sleep(250);
	}
}

/** Has the service's manager stop or start it; null, or why it didn't. */
async function manage(
	cfg: HandoffConfig,
	deps: HandoffDeps,
	action: "stop" | "start",
): Promise<string | null> {
	if (cfg.mode === "schtasks") return deps.task(action, cfg);
	// One service per user: installing it for another home takes this name over.
	const service = installedService(cfg.platform);
	if (service && !serviceOwnsWorkspace(cfg.workspaceDir, service))
		return `${service.unitPath} now runs another home, so it was left alone`;
	if (action === "start") return startService(cfg, deps);
	stopService(cfg, deps);
	return null;
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** The log's size in bytes, or why it can't be read. */
function logSize(path: string): number | string {
	try {
		return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
	} catch (error) {
		return errorText(error);
	}
}

/**
 * Milliseconds the machine was awake for. The waits check the time every few seconds at most, so
 * a longer step means it slept, and a version it was waiting for had no time to stop or start.
 */
function awakeTime(now: () => number): () => number {
	let last = now();
	let awake = 0;
	return () => {
		const at = now();
		awake += Math.min(Math.max(at - last, 0), LONGEST_STEP_MS);
		last = at;
		return awake;
	};
}

export async function runHandoff(
	cfg: HandoffConfig,
	system: HandoffDeps,
): Promise<HandoffResult> {
	const at = () => new Date(system.now()).toISOString();
	const deps = { ...system, now: awakeTime(system.now) };
	const waitUntil = deps.now() + 60_000;
	// A service writes to its own log; only what the new version adds counts.
	const log =
		cfg.mode === "terminal"
			? cfg.logPath
			: join(cfg.workspaceDir, "logs", "service.log");
	let logStart = logSize(log);
	while (deps.now() < waitUntil) {
		// Its manager may start the new version before the next look, so only a size from before
		// the old one was last seen alive is sure to hold none of the new version's lines.
		const size = logSize(log);
		if (!deps.alive(cfg.pid)) break;
		logStart = size;
		await deps.sleep(250);
	}
	// It was called off, or never stopped: starting or stopping anything now would hit that version.
	if (deps.alive(cfg.pid)) {
		const kept: HandoffResult = {
			from: cfg.from,
			to: cfg.to,
			result: "failed",
			reason: `${cfg.from} kept running, so ${cfg.to} wasn't started`,
			at: at(),
		};
		writeResult(cfg, kept);
		return kept;
	}
	try {
		const log = lstatSync(cfg.logPath, { throwIfNoEntry: false });
		if (log?.isFile() && log.size > SERVICE_LOG_CAP)
			renameSync(cfg.logPath, `${cfg.logPath}.1`);
	} catch (error) {
		console.warn(`Could not rotate ${cfg.logPath}: ${errorText(error)}`);
	}
	// Nothing writes here until the launch below, and it may just have been rotated.
	if (cfg.mode === "terminal") logStart = logSize(log);
	if (typeof logStart === "string")
		console.warn(`Could not read ${log}: ${logStart}`);

	let child: ReturnType<HandoffDeps["launch"]> | null = null;
	let launchError: string | null = null;
	if (cfg.mode === "terminal") {
		try {
			child = deps.launch(join(cfg.runtimeRoot, cfg.to), cfg);
		} catch (err) {
			launchError = `could not start ${cfg.to}: ${errorText(err)}`;
		}
	}
	const instanceId = readHomeMarker(cfg.workspaceDir)?.instanceId;
	const deadline = deps.now() + cfg.deadlineMs;
	let reason =
		launchError ??
		`${cfg.to} didn't answer on ${cfg.healthUrl} within ${Math.round(cfg.deadlineMs / 1000)}s`;
	while (!launchError) {
		const server = await deps.health(cfg.healthUrl);
		// Another home's server can be on the port, on the same version.
		if (server?.version === cfg.to && server.instanceId === instanceId) {
			const done: HandoffResult = {
				from: cfg.from,
				to: cfg.to,
				result: "done",
				at: at(),
			};
			writeResult(cfg, done);
			return done;
		}
		if (child?.exited()) {
			reason = `${cfg.to} exited before it was ready`;
			break;
		}
		// Judged after the last wait too: it may have become ready during it.
		if (deps.now() >= deadline) break;
		await deps.sleep(1_000);
	}
	const exited = child?.exited() ?? false;
	const lines =
		typeof logStart === "string" ? [] : readLastLogLines(log, 20, logStart);
	const line = failureLine(lines, !exited);
	if (line) reason = `${reason}: ${line}`;
	if (line || exited) reason = `${reason} (full log: ${log})`;

	const settle = (...notes: (string | null)[]): HandoffResult => {
		const failed: HandoffResult = {
			from: cfg.from,
			to: cfg.to,
			result: "failed",
			reason: [reason, ...notes].filter(Boolean).join("; "),
			at: at(),
		};
		writeResult(cfg, failed);
		return failed;
	};
	/** The new version stays: says so with the reason, here and to `pl service status`. */
	const keep = (...notes: string[]): HandoffResult => {
		const why = [reason, ...notes].join("; ");
		try {
			recordKept(
				cfg.workspaceDir,
				{ from: cfg.from, to: cfg.to, startedAt: String(cfg.startedAt) },
				why,
			);
		} catch (error) {
			console.warn(`Could not record why: ${errorText(error)}`);
		}
		const kept: HandoffResult = {
			from: cfg.from,
			to: cfg.to,
			result: "failed",
			reason: keptText(
				cfg.to,
				why,
				cfg.mode === "terminal" ? "pl up" : "pl service restart",
			),
			at: at(),
		};
		writeResult(cfg, kept);
		return kept;
	};
	const leftInPlace = `the database and ${cfg.to} were left in place`;
	/** Whatever runs since is that update's: stopping it or going back would undo it. */
	const takenOver = (): string | null => {
		const later = laterUpdate(
			cfg.workspaceDir,
			String(cfg.startedAt),
			new Date(cfg.startedAt).toISOString(),
		);
		return later && `an update to ${later} has taken over since`;
	};
	const replaced = takenOver();
	if (replaced) return settle(replaced);
	// One that exited is started once more below: nothing else starts a terminal copy.
	if (hasCommitted(cfg) && !child?.exited()) return keep();
	child?.kill("SIGTERM");
	const stopFailed = await manage(cfg, deps, "stop");
	if (stopFailed) return settle(stopFailed, leftInPlace);
	const claim = await claimWorkspace(cfg, deps, child);
	if ("heldBy" in claim) return settle(claim.heldBy, leftInPlace);

	const replacedMeanwhile = takenOver();
	if (replacedMeanwhile) {
		claim.release();
		// The stop above was for its version. A terminal copy is that person's to start.
		return settle(
			replacedMeanwhile,
			cfg.mode === "terminal" ? null : await manage(cfg, deps, "start"),
		);
	}

	const rollback = await rollBack(cfg, settle).finally(claim.release);
	const record = (...notes: string[]) =>
		rollback.kept ? keep(...notes) : settle(...rollback.notes, ...notes);
	const failed = record();
	if (cfg.mode !== "terminal") {
		const startFailed = await manage(cfg, deps, "start");
		return startFailed ? record(startFailed) : failed;
	}
	try {
		deps.launch(join(cfg.runtimeRoot, rollback.start), cfg);
		return failed;
	} catch (err) {
		return record(`could not restart ${rollback.start}: ${errorText(err)}`);
	}
}

/** Past its commit people and agents write to the new version's database, so no backup goes over it. */
const hasCommitted = (cfg: HandoffConfig) =>
	updateCommitted(cfg.workspaceDir, String(cfg.startedAt));

/** The script's entry point. A handoff that was called off has no config left, so it fails here. */
export async function startHandoff(
	cfgPath: string,
	deps: HandoffDeps,
): Promise<HandoffResult> {
	const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as HandoffConfig;
	return runHandoff(cfg, deps);
}

/**
 * Puts the backup and the previous runtime back, under the workspace lock. The staged backup
 * comes first: from then on either version finishes the restore when it starts, so a handoff
 * cut short never leaves the previous version on a database it can't read.
 */
async function rollBack(
	cfg: HandoffConfig,
	settle: (...notes: string[]) => void,
): Promise<{ start: string; notes: (string | null)[]; kept?: true }> {
	if (hasCommitted(cfg)) return { start: cfg.to, notes: [], kept: true };
	const databaseFile = join(cfg.workspaceDir, DATABASE_FILE);
	let backup: string | null;
	try {
		backup = await stageBackup(cfg.workspaceDir, cfg.startedAt);
	} catch (err) {
		// Only the new version can open what is there.
		return {
			start: cfg.to,
			notes: [errorText(err), `the database and ${cfg.to} were left in place`],
		};
	}
	// On record before the swap, for the version that finishes it.
	if (backup) settle(`restoring the database from ${backup}`);
	let switched: string | null;
	try {
		switched = switchWrappers(
			cfg.binDir,
			cfg.runtimeRoot,
			cfg.to,
			cfg.from,
			join(cfg.runtimeRoot, ".."),
		);
	} catch (err) {
		switched = `pl still starts ${cfg.to}: ${errorText(err)}`;
	}
	let restored = backup && `database restored from ${backup}`;
	try {
		await completePendingRestore(databaseFile);
	} catch (err) {
		restored = `the next start restores the database from ${backup}: ${errorText(err)}`;
	}
	return { start: cfg.from, notes: [restored, switched] };
}

/**
 * Starts the `pl` launcher with `args`. On Windows it is a `.cmd`, which only
 * cmd.exe runs: cross-spawn quotes and escapes each argument for it, so a
 * workspace path with spaces, `&` or `%` arrives as one argument. A launcher path with `^` or
 * `%` throws `unsafe-shim-path`.
 */
export function spawnLauncher(
	file: string,
	args: readonly string[],
	out: number | "ignore",
): ChildProcess {
	return spawnProgram(file, args, {
		detached: true,
		stdio: ["ignore", out, out],
	});
}

/* v8 ignore start -- the real process glue; runHandoff is tested through HandoffDeps */
// This machine's own server: its certificate names the host people open, not the loopback address.
const ownServer = new Agent({ connect: { rejectUnauthorized: false } });

const realDeps: HandoffDeps = {
	alive: isProcessAlive,
	async health(url) {
		try {
			const res = await fetch(url, {
				signal: AbortSignal.timeout(2_000),
				dispatcher: ownServer,
			});
			if (!res.ok) return null;
			return (await res.json()) as { version?: unknown; instanceId?: unknown };
		} catch {
			return null;
		}
	},
	sleep: clock.sleep,
	now: clock.now,
	launch(runtimeDir, cfg) {
		const out = openSync(cfg.logPath, "a");
		const file = launcher(runtimeDir, cfg.platform);
		const child = spawnLauncher(file, cfg.upArgs, out);
		let exited = false;
		child.on("exit", () => {
			exited = true;
		});
		child.on("error", () => {
			exited = true;
		});
		child.unref();
		return {
			exited: () => exited,
			// The tree: on Windows the launcher is a cmd.exe with the server under it.
			kill: (signal) => {
				if (!exited) killProcessTree(child, signal, cfg.platform);
			},
		};
	},
	run(argv) {
		return (
			spawnSync(argv[0], argv.slice(1), { windowsHide: true, stdio: "ignore" })
				.status === 0
		);
	},
	async task(action, cfg) {
		const path = serviceUnitPath() ?? "";
		const unit = readWindowsUnit(path);
		if (!unit) return `${path} is missing or damaged`;
		if (unit.token !== cfg.serviceToken)
			return `${path} now names another service, so it was left alone`;
		return action === "stop" ? stopTask(unit) : startTask(unit, path);
	},
};

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	void startHandoff(process.argv[2], realDeps).then(() => process.exit(0));
}
/* v8 ignore stop */
