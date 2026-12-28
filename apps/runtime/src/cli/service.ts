// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `pl service` — run PrismaLens as a background service for this user (#732): a
 * systemd user unit on Linux, a launchd agent on macOS, a Task Scheduler task on
 * Windows (through `pl service run`). The service runs
 * `pl up --no-open`, so it holds the workspace lock like any `pl up`.
 */

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import consola from "consola";
import { rmSync } from "../host/config/held-files.js";
import {
	askSupervisor,
	endTaskByName,
	loadLaunchdAgent,
	missingProgram,
	pauseTask,
	readWindowsUnit,
	reinstallCommand,
	removeTask,
	renderTaskEnv,
	restartTask,
	serviceUnitPath,
	startTask,
	stopTask,
	system32,
	TASK_RETRY_MINUTES,
	taskState,
	type WindowsServiceUnit,
	writeTaskFiles,
} from "../host/config/index.js";
import { assertKnownFlags } from "./flags.js";
import { HOME_FLAG } from "./home-flag.js";
import {
	checkIdentity,
	describeOutcome,
	type IdentityOutcome,
	lockBase,
} from "./instance-check.js";
import serviceRun from "./service-run.js";
import {
	type Action,
	activeProbe,
	buildPlan,
	renderLaunchdPlist,
	renderSystemdUnit,
	resolveLauncher,
	servicePath,
	steps,
	windowsPathProblem,
	windowsProgram,
	windowsServicePath,
	windowsTaskName,
	windowsUnit,
} from "./service-unit.js";
import { healthUrl, waitForReady } from "./up-console.js";
import {
	fetchInstance,
	keptText,
	type Outcome,
	readOutcome,
} from "./upgrade-trial.js";

type Config = typeof import("../host/config/index.js");

const loadConfig = () => import("../host/config/index.js") as Promise<Config>;

function exec(argv: string[]): { ok: boolean; out: string } {
	const result = spawnSync(argv[0], argv.slice(1), {
		windowsHide: true,
		encoding: "utf8",
	});
	return {
		ok: result.status === 0,
		out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
	};
}

/** The manager for this OS, or an exit with the reason there is none. */
async function manager(config: Config) {
	const kind = config.serviceManagerKind();
	if (!kind) {
		consola.error("A background service isn't supported on this system.");
		process.exit(1);
	}
	if (
		kind === "systemd" &&
		!exec(["systemctl", "--user", "show-environment"]).ok
	) {
		const uid = process.getuid?.() ?? 0;
		const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
		consola.error(
			userManagerMissing({
				wsl: /microsoft/i.test(safeRead("/proc/version")),
				pid1: safeRead("/proc/1/comm").trim(),
				userBus: existsSync(join(runtimeDir, "bus")),
			}),
		);
		process.exit(1);
	}
	const unitPath = config.serviceUnitPath() as string;
	return { kind, unitPath, uid: process.getuid?.() ?? 0 };
}

const ENABLE_LINGER = 'sudo loginctl enable-linger "$(id -un)"';

/** Why `systemctl --user` can't be reached: no systemd at all, or no user manager (#673). */
export function userManagerMissing(host: {
	wsl: boolean;
	pid1: string;
	userBus: boolean;
}): string {
	if (host.wsl && host.pid1 !== "systemd") {
		return "WSL isn't running systemd. Add `[boot]` and `systemd=true` to /etc/wsl.conf, run `wsl --shutdown` from Windows, then try again.";
	}
	if (host.pid1 === "systemd" && !host.userBus) {
		return `systemd is running, but there's no user manager for you. Run \`${ENABLE_LINGER}\`, then open a new shell and try again.`;
	}
	return "Can't reach the systemd user manager (`systemctl --user`). Run this from a login session as your own user, not with sudo.";
}

function safeRead(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
}

/** Runs one action's steps; false when a required step failed. A stop `forUpdate` still starts at the next sign-in. */
export async function runAction(
	kind: ReturnType<Config["serviceManagerKind"]> & string,
	action: Action,
	unitPath: string,
	uid: number,
	{ forUpdate = false } = {},
): Promise<boolean> {
	if (kind === "schtasks") {
		const unit = readWindowsUnit(unitPath);
		if (!unit) {
			// The task's name is this account's, so it can still be stopped without the file.
			const failed =
				action === "stop" || action === "remove"
					? await endTaskByName(
							windowsTaskName(process.env),
							action === "remove",
						)
					: `${unitPath} is missing or damaged`;
			if (failed)
				consola.error(
					`Couldn't ${action} the service: ${failed}. Repair it with: pl service uninstall, then pl service install`,
				);
			return !failed;
		}
		const failed = await {
			start: () => startTask(unit, unitPath),
			stop: () => (forUpdate ? pauseTask(unit, unitPath) : stopTask(unit)),
			restart: () => restartTask(unit, unitPath),
			remove: () => removeTask(unit),
		}[action]();
		if (failed) consola.error(`Couldn't ${action} the service: ${failed}`);
		return !failed;
	}
	for (const step of steps(kind, action, unitPath, uid)) {
		let result = { ok: false, out: "" };
		const run = (argv: string[]) => {
			result = exec(argv);
			return result.ok;
		};
		if (step.argv[1] === "bootstrap")
			await loadLaunchdAgent(uid, unitPath, {
				run,
				sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
				now: Date.now,
			});
		else run(step.argv);
		if (!result.ok && !step.optional) {
			consola.error(
				`\`${step.argv.join(" ")}\` failed${result.out ? `: ${result.out}` : ""}`,
			);
			return false;
		}
	}
	return true;
}

/**
 * True when the service is down: failed, waiting to restart after a crash,
 * or exited cleanly, which neither manager restarts (`Restart=on-failure`,
 * `SuccessfulExit=false`). A service still starting passes (#776 review).
 */
export async function serviceFailed(
	kind: ReturnType<Config["serviceManagerKind"]> & string,
	uid: number,
	execImpl = exec,
	supervisor = currentSupervisor,
): Promise<boolean> {
	if (kind === "schtasks") {
		return (await supervisor())?.state !== "running";
	}
	if (kind === "systemd") {
		const out = execImpl([
			"systemctl",
			"--user",
			"show",
			"prismalens.service",
			"-p",
			"ActiveState",
			"-p",
			"SubState",
		]);
		if (!out.ok) return true;
		const active = /^ActiveState=(.*)$/m.exec(out.out)?.[1];
		const sub = /^SubState=(.*)$/m.exec(out.out)?.[1];
		return (
			active === "failed" || active === "inactive" || sub === "auto-restart"
		);
	}
	if (kind === "launchd") {
		const out = execImpl([
			"launchctl",
			"print",
			`gui/${uid}/io.prismalens.server`,
		]);
		if (!out.ok) return true;
		const exit = /last exit (?:status|code) = ([0-9]+)/.exec(out.out)?.[1];
		if (exit === undefined) return false;
		return exit !== "0" || /^\s*state = not running$/m.test(out.out);
	}
	return false;
}

async function currentSupervisor() {
	const unitPath = serviceUnitPath();
	const unit = unitPath && readWindowsUnit(unitPath);
	return unit ? askSupervisor(unit, "status") : null;
}

/** This account's security ID, which a task can name whatever the sign-in is called. */
function accountSid(): string {
	const out = exec([system32("whoami.exe"), "/user", "/fo", "csv", "/nh"]).out;
	const sid = /S-1-[\d-]+/.exec(out)?.[0];
	if (!sid) throw new Error(`Couldn't read this account's ID: ${out}`);
	return sid;
}

export function installerBinDir(config: Config): string | null {
	const receipt = safeRead(join(config.installerDataDir(), "receipt"));
	return /^bin_dir=(.+)$/m.exec(receipt)?.[1] ?? null;
}

function waitForHealth(
	bind: { host?: string; port: number },
	timeoutMs = 60_000,
): Promise<boolean> {
	const url = healthUrl({
		host: bind.host || "127.0.0.1",
		port: bind.port,
		protocol: "http",
	});
	return waitForReady(url, { timeoutMs, intervalMs: 500 });
}

/** Waits until `free()` or the deadline; the stopped unit's pl up needs a moment to drop the lock. */
export async function lockReleased(
	free: () => boolean,
	ms = 30_000,
): Promise<void> {
	const deadline = Date.now() + ms;
	while (!free() && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 500));
	}
}

function lingerHint(): string | null {
	if (process.platform !== "linux") return null;
	const linger = exec([
		"loginctl",
		"show-user",
		String(process.getuid?.() ?? ""),
		"--property=Linger",
		"--value",
	]);
	if (linger.ok && linger.out === "yes") return null;
	return `Lingering is off, so the service stops when you log out and doesn't start at boot. Turn it on with: ${ENABLE_LINGER}`;
}

const install = defineCommand({
	meta: {
		name: "install",
		description:
			"Install and start the background service. It keeps this shell's PRISMALENS_TELEMETRY, DO_NOT_TRACK and PRISMALENS_UPDATE_CHECK; CI turns its telemetry off",
	},
	args: {
		port: {
			type: "string",
			description: "Port to listen on (default: the workspace's port)",
		},
		host: { type: "string", description: "Host to bind (default 127.0.0.1)" },
		lan: {
			type: "boolean",
			description:
				"Serve plain HTTP to your local network on every start (see `pl up --lan`)",
		},
		"tailscale-serve": {
			type: "boolean",
			description:
				"Publish the service on your tailnet over HTTPS with `tailscale serve`, on every start",
		},
		home: HOME_FLAG,
	},
	async run({ args, cmd }) {
		assertKnownFlags(args, cmd);
		const explicitPort = args.port ?? process.env.PRISMALENS_PORT;
		const rawPort = String(explicitPort ?? "");
		if (
			explicitPort !== undefined &&
			(!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)
		) {
			consola.error(
				`--port must be a number from 1 to 65535, not "${rawPort}".`,
			);
			process.exit(1);
		}
		const config = await loadConfig();
		const { kind, unitPath, uid } = await manager(config);
		const workspace = resolve(config.getAppDataDir());
		// Opened before the unit's log folder is made in it; an explicit port only overrides.
		const stored = config.openHome(workspace).port;
		const port = explicitPort !== undefined ? Number(rawPort) : stored;
		const host =
			(args.host ? String(args.host) : process.env.PRISMALENS_HOST) ||
			undefined;

		const install = {
			channel: config.installChannel(),
			argv1: process.argv[1],
			installerBinDir: installerBinDir(config),
			npmLauncher: process.env.PRISMALENS_LAUNCHER,
		};
		const windowsPl =
			kind === "schtasks"
				? windowsProgram({
						...install,
						execPath: process.execPath,
						npmLauncherNode: process.env.PRISMALENS_LAUNCHER_NODE,
						exists: existsSync,
					})
				: null;
		const problem = windowsPl && windowsPathProblem(windowsPl, workspace);
		if (problem) {
			consola.error(problem);
			process.exit(1);
		}

		const plan = buildPlan({
			launcher: windowsPl?.[0] ?? resolveLauncher(install),
			workspace,
			port,
			host,
			path: (windowsPl ? windowsServicePath : servicePath)(
				process.env.PATH ?? "",
				process.env.PRISMALENS_LAUNCHER_NODE ?? process.execPath,
			),
			env: process.env,
			tailscaleServe: Boolean(args["tailscale-serve"]),
			lan: Boolean(args.lan),
		});
		if (windowsPl) {
			try {
				renderTaskEnv(plan);
			} catch (error) {
				consola.error((error as Error).message);
				process.exit(1);
			}
		}

		// Refuse before stopping anything; when the unit is ours, stop it first so a
		// lock still held afterwards is a foreground pl up (#735 review).
		const existing = config.installedService();
		const ours = config.serviceOwnsWorkspace(workspace, existing);
		const refuseIfHeld = async (restart: boolean) => {
			const lock = config.readWorkspaceLockState(workspace);
			if (lock.kind !== "held") return;
			consola.error(
				`pl up is running on this workspace (pid ${lock.owner.pid}, port ${lock.owner.port}). Stop it, then install the service.`,
			);
			if (restart) await runAction(kind, "start", unitPath, uid);
			process.exit(1);
		};
		if (!ours) await refuseIfHeld(false);
		// Only a unit that was running before this install is started again on refusal.
		const wasActive =
			existing !== null &&
			(kind === "schtasks"
				? (await currentSupervisor()) !== null
				: exec(activeProbe(kind, uid)).ok);
		if (existing && !(await runAction(kind, "stop", unitPath, uid)))
			process.exit(1);
		if (ours) {
			await lockReleased(
				() => config.readWorkspaceLockState(workspace).kind !== "held",
			);
			await refuseIfHeld(wasActive);
		}

		for (const warning of plan.warnings) consola.warn(warning);
		mkdirSync(dirname(unitPath), { recursive: true });
		mkdirSync(dirname(plan.logPath), { recursive: true });
		if (windowsPl) {
			const unit = windowsUnit(plan, {
				task: windowsTaskName(process.env),
				token: randomBytes(32).toString("hex"),
				program: windowsPl,
				workspace,
				port,
				host,
			});
			await writeTaskFiles(unit, {
				sid: accountSid(),
				home: homedir(),
				unitPath,
			});
		} else
			writeFileSync(
				unitPath,
				kind === "systemd"
					? renderSystemdUnit(plan)
					: renderLaunchdPlist(plan, homedir()),
			);
		if (!(await runAction(kind, "start", unitPath, uid))) process.exit(1);

		consola.start(`Starting PrismaLens on port ${port}…`);
		if (!(await waitForHealth({ host, port }))) {
			consola.error(
				`The service didn't answer on port ${port} within a minute. Its log: ${plan.logPath}`,
			);
			process.exit(1);
		}
		consola.success(
			`PrismaLens runs in the background on http://localhost:${port}, and starts again when you log in.`,
		);
		await printOperatorLink(workspace, port);
		const hint = lingerHint();
		if (hint) consola.warn(hint);
	},
});

async function printOperatorLink(
	workspace: string,
	port: number,
): Promise<void> {
	const {
		buildPairingUrl,
		createPairingLinkInWorkspace,
		OPERATOR_SCOPES,
		STARTUP_LINK_LABEL,
	} = await import("../host/auth/index.js");
	const link = await createPairingLinkInWorkspace(workspace, {
		label: STARTUP_LINK_LABEL,
		scopes: OPERATOR_SCOPES,
	});
	consola.info(
		`Open this in this machine's browser within 15 minutes (it works once):\n\n  ${buildPairingUrl(`http://localhost:${port}`, link.token)}\n\nLater, \`pl pair --operator\` prints another.`,
	);
}

function safeInstanceId(config: Config, workspace: string): string {
	try {
		return config.readHomeMarker(workspace)?.instanceId ?? "";
	} catch {
		return "";
	}
}

/**
 * True while systemd moves the unit between states, as during `pl service
 * restart`. A crash's wait before the next try (auto-restart) is down, as in
 * serviceFailed.
 */
export function unitInTransition(
	kind: ReturnType<Config["serviceManagerKind"]>,
	execImpl = exec,
): boolean {
	if (kind !== "systemd") return false;
	const out = execImpl([
		"systemctl",
		"--user",
		"show",
		"prismalens.service",
		"-p",
		"ActiveState",
		"-p",
		"SubState",
	]);
	if (!out.ok) return false;
	const active = /^ActiveState=(.*)$/m.exec(out.out)?.[1] ?? "";
	const sub = /^SubState=(.*)$/m.exec(out.out)?.[1];
	return (
		["activating", "deactivating", "reloading"].includes(active) &&
		sub !== "auto-restart"
	);
}

export function runningLine(
	identity: IdentityOutcome,
	base: string,
	pid: number | null,
	transitioning = false,
): string {
	if (identity.kind === "ok") return `yes (pid ${pid})`;
	if (transitioning) return "restarting";
	if (identity.kind === "not-running") return "no";
	return `no: ${describeOutcome(identity, base).trim()}`;
}

/** The last update's outcome, for `pl service status` (#766). */
export function upgradeLine(o: Outcome, running: boolean): string {
	const when = o.at.slice(0, 16).replace("T", " ");
	if (o.result === "committed") {
		const done = `${o.from} → ${o.to} on ${when}`;
		return o.reason && !running
			? `${done}. ${keptText(o.to, o.reason, "pl service restart")}`
			: done;
	}
	const what =
		o.result === "rolled-back"
			? `rolled back to ${o.from}`
			: "database restored";
	const why = `${o.from} → ${o.to} ${what} on ${when}: ${o.reason ?? "no reason recorded"}`;
	return o.goBack && !running ? `${why}\n           ${o.goBack}` : why;
}

const NO_SERVICE =
	"No background service is installed. Install one with: pl service install";

const STOP_HINT = `To stop it, use pl service stop. If you end its process by hand, Windows starts it again within ${TASK_RETRY_MINUTES} minutes.`;

/** What only the Windows service has to say: its task, the `pl` it stores, and how to stop it. */
export function windowsStatus(
	unit: WindowsServiceUnit,
	state: Awaited<ReturnType<typeof taskState>> | "unknown",
	missing: string[],
	supervisor: Awaited<ReturnType<typeof askSupervisor>>,
): { lines: string[]; warnings: string[] } {
	const task = {
		ready: "starts when you sign in",
		disabled: "stopped, and won't start when you sign in",
		missing: "gone from Task Scheduler",
		unknown: "Task Scheduler didn't answer",
	}[state];
	return {
		lines: [
			`Task:      ${unit.task} (${task})`,
			`Starts:    ${unit.program.join(" ")}`,
			...(supervisor?.state === "waiting"
				? [
						`Restarts:  PrismaLens exited (${supervisor.lastExit ?? "no exit code"}) and is being started again`,
					]
				: []),
		],
		warnings: [
			...(missing.length
				? [
						`${missing.join(" and ")} is gone, so the service can't start. Repair it with: ${reinstallCommand(unit)}`,
					]
				: state !== "ready"
					? ["Start it with: pl service start"]
					: []),
			...(supervisor ? [STOP_HINT] : []),
		],
	};
}

const status = defineCommand({
	meta: {
		name: "status",
		description: "Show whether the background service is installed and running",
	},
	async run() {
		const config = await loadConfig();
		const kind = config.serviceManagerKind();
		const service = config.installedService();
		if (!kind || !service) {
			consola.info(NO_SERVICE);
			return;
		}
		const lock = config.readWorkspaceLockState(service.workspace);
		const base = lockBase(
			lock.kind === "held"
				? lock.owner
				: { host: service.host, port: service.port },
		);
		const identity = await checkIdentity({
			pid: lock.kind === "held" ? lock.owner.pid : null,
			base,
			instanceId: safeInstanceId(config, service.workspace),
		});
		const healthy = identity.kind === "ok";
		const info = healthy ? await fetchInstance(base) : null;
		const outcome = readOutcome(service.workspace);
		const unit = readWindowsUnit(service.unitPath);
		const windows = unit
			? windowsStatus(
					unit,
					await taskState(unit).catch(() => "unknown" as const),
					missingProgram(unit),
					await askSupervisor(unit, "status"),
				)
			: null;
		consola.log(
			[
				`Unit:      ${service.unitPath}`,
				...(windows?.lines ?? []),
				`Workspace: ${service.workspace}`,
				`Port:      ${service.port}`,
				`Running:   ${runningLine(identity, base, lock.kind === "held" ? lock.owner.pid : null, !healthy && unitInTransition(kind))}`,
				...(info && typeof info !== "string"
					? [`Version:   ${info.version ?? "unknown"}`]
					: []),
				...(outcome ? [`Upgrade:   ${upgradeLine(outcome, healthy)}`] : []),
				`Log:       ${join(service.workspace, "logs", "service.log")}`,
			].join("\n"),
		);
		const hint = lingerHint();
		if (hint) consola.warn(hint);
		for (const line of windows?.warnings ?? []) consola.info(line);
		if (!healthy) process.exitCode = 1;
	},
});

/** The installed service and its manager, or an exit saying there is none. */
async function installed() {
	const config = await loadConfig();
	const on = await manager(config);
	const service = config.installedService();
	if (!service) {
		consola.error(
			existsSync(on.unitPath)
				? `${on.unitPath} is damaged. Repair it with: pl service uninstall, then pl service install`
				: NO_SERVICE,
		);
		process.exit(1);
	}
	return { ...on, service };
}

const stop = defineCommand({
	meta: {
		name: "stop",
		description:
			"Stop the background service and keep it installed. On Windows it stays stopped until `pl service start`; on Linux and macOS it starts again when you log in",
	},
	async run() {
		const config = await loadConfig();
		const { kind, unitPath, uid } = await manager(config);
		// A damaged unit can still be stopped: runAction ends a Windows task by its name.
		if (!config.installedService() && !existsSync(unitPath)) {
			consola.error(NO_SERVICE);
			process.exit(1);
		}
		if (!(await runAction(kind, "stop", unitPath, uid))) process.exit(1);
		consola.success("Stopped. Start it again with: pl service start");
	},
});

const start = defineCommand({
	meta: { name: "start", description: "Start the installed service" },
	async run() {
		const { kind, unitPath, uid, service } = await installed();
		if (!(await runAction(kind, "start", unitPath, uid))) process.exit(1);
		if (!(await waitForHealth(service))) {
			consola.error(
				`The service didn't answer on port ${service.port}. Its log: ${join(service.workspace, "logs", "service.log")}`,
			);
			process.exit(1);
		}
		consola.success("Started.");
	},
});

const restart = defineCommand({
	meta: { name: "restart", description: "Restart the background service" },
	async run() {
		const { kind, unitPath, uid, service } = await installed();
		if (!(await runAction(kind, "restart", unitPath, uid))) process.exit(1);
		if (!(await waitForHealth(service))) {
			consola.error(
				`The service didn't come back on port ${service.port}. Its log: ${join(service.workspace, "logs", "service.log")}`,
			);
			process.exit(1);
		}
		consola.success("Restarted.");
	},
});

const uninstall = defineCommand({
	meta: {
		name: "uninstall",
		description:
			"Stop the background service and remove it; the workspace stays",
	},
	async run() {
		const config = await loadConfig();
		const { kind, unitPath, uid } = await manager(config);
		if (!existsSync(unitPath)) {
			consola.info("No background service is installed.");
			return;
		}
		// Without its files a task that is still there could no longer be stopped from here.
		if (
			!(await runAction(kind, "remove", unitPath, uid)) &&
			kind === "schtasks"
		)
			process.exit(1);
		rmSync(unitPath, { force: true });
		if (kind === "schtasks")
			rmSync(dirname(unitPath), { recursive: true, force: true });
		if (kind === "systemd") exec(["systemctl", "--user", "daemon-reload"]);
		consola.success(
			"The background service is removed. Your workspace and its data are kept.",
		);
	},
});

export default defineCommand({
	meta: {
		name: "service",
		description:
			"Run PrismaLens in the background for this user (systemd on Linux, launchd on macOS, Task Scheduler on Windows). Stop it with `pl service stop`: ending its process by hand brings it back",
	},
	subCommands: {
		install,
		status,
		start,
		stop,
		restart,
		uninstall,
		run: serviceRun,
	},
});
