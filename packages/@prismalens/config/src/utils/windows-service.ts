// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The background service on Windows: a per-user Task Scheduler task that runs
 * `pl service run`, the supervisor, in a headless console. The service file
 * beside the task holds what a task can't (environment, log, stop token).
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { win32 } from "node:path";

/** How long before Task Scheduler brings back a supervisor that was killed. */
export const TASK_RETRY_MINUTES = 5;

export interface WindowsServiceUnit {
	manager: "schtasks";
	/** The task's name in Task Scheduler. */
	task: string;
	/** What a stop or status request must present; the file is readable by this user only. */
	token: string;
	workspace: string;
	port: number;
	host?: string;
	/** The stable `pl`: its `.cmd`, or a Node and npm's launcher. */
	program: string[];
	/** `pl up` and its flags. */
	args: string[];
	env: Record<string, string>;
	logPath: string;
}

export function parseWindowsUnit(contents: string): WindowsServiceUnit | null {
	if (!contents.startsWith("{")) return null;
	try {
		const unit = JSON.parse(contents) as WindowsServiceUnit;
		return unit.manager === "schtasks" &&
			unit.task &&
			unit.token &&
			unit.workspace &&
			Number.isInteger(unit.port) &&
			Array.isArray(unit.program) &&
			Array.isArray(unit.args)
			? unit
			: null;
	} catch {
		return null;
	}
}

/** The task definition Task Scheduler is given, beside the service file. */
const taskXmlPath = (unitPath: string): string =>
	win32.join(win32.dirname(unitPath), "task.xml");

const taskEnvPath = (unitPath: string): string =>
	win32.join(win32.dirname(unitPath), "task.env");

/** The stored `pl` paths that are gone, as after a Node version was removed. */
export function missingProgram(
	unit: Pick<WindowsServiceUnit, "program">,
	exists: (path: string) => boolean = existsSync,
): string[] {
	return unit.program.filter((path) => !exists(path));
}

/** The install that points the service at the `pl` running it, with the same options. */
export function reinstallCommand(unit: WindowsServiceUnit): string {
	return [
		"pl service install",
		`--port ${unit.port}`,
		...(unit.host ? [`--host ${unit.host}`] : []),
		...unit.args.filter((a) => a === "--lan" || a === "--tailscale-serve"),
		`--home "${unit.workspace}"`,
	].join(" ");
}

/** Holds the token's hash, so nobody who can't read the service file can take the name first. */
export const servicePipe = (unit: Pick<WindowsServiceUnit, "token">): string =>
	`\\\\.\\pipe\\prismalens-service-${createHash("sha256").update(unit.token).digest("hex").slice(0, 32)}`;

export interface SupervisorStatus {
	pid: number;
	/** `waiting`: the app exited and the next start is due. */
	state: "running" | "waiting" | "stopping";
	/** The app's own process; the npm launcher's when it came from npm. */
	child: number | null;
	starts: number;
	lastExit: number | null;
}

type Request = "status" | "stop";

/** One request to the supervisor; null when none is running or it doesn't answer. */
export function askSupervisor(
	unit: Pick<WindowsServiceUnit, "token">,
	request: Request,
): Promise<SupervisorStatus | null> {
	return new Promise((resolve) => {
		const socket = connect(servicePipe(unit));
		let reply = "";
		socket.setTimeout(2_000, () => socket.destroy());
		socket.on("error", () => {});
		socket.on("connect", () => socket.write(`${unit.token} ${request}\n`));
		socket.on("data", (chunk) => {
			reply += chunk.toString("utf8");
		});
		socket.on("close", () => {
			try {
				resolve(JSON.parse(reply) as SupervisorStatus);
			} catch {
				resolve(null);
			}
		});
	});
}

export interface TaskDeps {
	run(argv: string[]): Promise<{ ok: boolean; out: string }>;
	ask(
		unit: WindowsServiceUnit,
		request: Request,
	): Promise<SupervisorStatus | null>;
	sleep(ms: number): Promise<void>;
	now(): number;
}

export const system32 = (name: string, env = process.env): string =>
	win32.join(env.SystemRoot || "C:\\Windows", "System32", name);

const realDeps: TaskDeps = {
	run: ([file = "", ...args]) =>
		new Promise((resolve) => {
			execFile(file, args, { windowsHide: true }, (error, stdout, stderr) =>
				resolve({
					ok: !error,
					out: `${stdout}${stderr}`.trim() || (error?.message ?? ""),
				}),
			);
		}),
	ask: askSupervisor,
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	now: Date.now,
};

const schtasks = (...args: string[]) => [system32("schtasks.exe"), ...args];

const START_MS = 60_000;
/** Past the supervisor's own limit for stopping the app. */
const STOP_MS = 30_000;

/** Registers the task again, which also enables it, and starts it; null, or why it failed. */
export async function startTask(
	unit: WindowsServiceUnit,
	unitPath: string,
	deps: TaskDeps = realDeps,
): Promise<string | null> {
	const created = await deps.run(
		schtasks("/Create", "/XML", taskXmlPath(unitPath), "/TN", unit.task, "/F"),
	);
	if (!created.ok) return `schtasks /Create failed: ${created.out}`;
	const end = deps.now() + START_MS;
	// Asked again: a run requested while the last one is still ending is ignored.
	while (!(await deps.ask(unit, "status"))) {
		if (deps.now() >= end)
			return `the task "${unit.task}" started nothing within ${START_MS / 1000}s`;
		const started = await deps.run(schtasks("/Run", "/TN", unit.task));
		if (!started.ok) return `schtasks /Run failed: ${started.out}`;
		const next = deps.now() + 5_000;
		while (deps.now() < next && !(await deps.ask(unit, "status")))
			await deps.sleep(250);
	}
	return null;
}

/** Disables the task, or its repeating trigger would start it again, and waits for a clean stop. */
export async function stopTask(
	unit: WindowsServiceUnit,
	deps: TaskDeps = realDeps,
): Promise<string | null> {
	const disabled = await deps.run(
		schtasks("/Change", "/TN", unit.task, "/DISABLE"),
	);
	if (!disabled.ok && (await deps.run(schtasks("/Query", "/TN", unit.task))).ok)
		return `schtasks /Change failed: ${disabled.out}`;
	const gone = async () => {
		const end = deps.now() + STOP_MS;
		while (await deps.ask(unit, "status")) {
			if (deps.now() >= end) return false;
			await deps.sleep(250);
		}
		return true;
	};
	const asked = await deps.ask(unit, "stop");
	if (!asked || (await gone())) return null;
	// Ending the task closes the supervisor's console, its other reason to stop.
	await deps.run(schtasks("/End", "/TN", unit.task));
	return (await gone())
		? null
		: `the supervisor (pid ${asked.pid}) didn't stop`;
}

export async function restartTask(
	unit: WindowsServiceUnit,
	unitPath: string,
	deps: TaskDeps = realDeps,
): Promise<string | null> {
	return (await stopTask(unit, deps)) ?? startTask(unit, unitPath, deps);
}

export async function removeTask(
	unit: WindowsServiceUnit,
	deps: TaskDeps = realDeps,
): Promise<string | null> {
	const failed = await stopTask(unit, deps);
	if (failed) return failed;
	const query = async () =>
		(await deps.run(schtasks("/Query", "/TN", unit.task))).ok;
	if (!(await query())) return null;
	const deleted = await deps.run(schtasks("/Delete", "/TN", unit.task, "/F"));
	return deleted.ok || !(await query())
		? null
		: `schtasks /Delete failed: ${deleted.out}`;
}

/** Whether Task Scheduler would start the task at the next sign-in. */
export async function taskState(
	unit: WindowsServiceUnit,
	deps: Pick<TaskDeps, "run"> = realDeps,
): Promise<"ready" | "disabled" | "missing"> {
	const found = await deps.run(schtasks("/Query", "/TN", unit.task, "/XML"));
	if (!found.ok) return "missing";
	const settings = /<Settings>[\s\S]*<\/Settings>/.exec(
		found.out.replaceAll("\0", ""),
	)?.[0];
	return settings?.includes("<Enabled>false</Enabled>") ? "disabled" : "ready";
}

const xml = (value: string): string =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

/** A path as one argument: it can't hold a quote, and a backslash before the closing one is doubled. */
const quoted = (value: string): string =>
	`"${value.replace(/\\+$/, (slashes) => slashes + slashes)}"`;

/** The service's settings as a Node env file; PATH is left to the account's own. */
export function renderTaskEnv(unit: WindowsServiceUnit): string {
	return Object.entries(unit.env)
		.filter(([key]) => key !== "PATH")
		.map(([key, value]) => {
			// Double quotes would turn the \n of a path into a line break.
			const quote = value.includes("'") ? "`" : "'";
			return `${key}=${quote}${value}${quote}\n`;
		})
		.join("");
}

/** Writes what `startTask` registers and the task reads. */
export async function writeTaskFiles(
	unit: WindowsServiceUnit,
	user: { sid: string; home: string; unitPath: string },
): Promise<void> {
	await writeFile(taskXmlPath(user.unitPath), renderTaskXml(unit, user));
	await writeFile(taskEnvPath(user.unitPath), renderTaskEnv(unit));
	await writeFile(user.unitPath, `${JSON.stringify(unit, null, 2)}\n`);
}

/** The task, as the UTF-16 text schtasks reads without guessing a code page. */
export function renderTaskXml(
	unit: WindowsServiceUnit,
	user: { sid: string; home: string; unitPath: string },
	env: NodeJS.ProcessEnv = process.env,
): Buffer {
	const [pl = "", ...launcher] = unit.program;
	const run = [
		pl,
		// A task has no environment of its own, and npm's launcher picks its runtime from it.
		...(launcher.length
			? [`--env-file-if-exists=${taskEnvPath(user.unitPath)}`]
			: []),
		...launcher,
		"service",
		"run",
		"--home",
		unit.workspace,
	];
	const id = `<UserId>${xml(user.sid)}</UserId>`;
	// Windows' defaults would end it after 72 hours, hold it back on battery and run it below
	// normal priority. Restart-on-failure is left out: conhost exits 0 whatever ran in it.
	const text = `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Runs PrismaLens in the background. Manage it with: pl service</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger>${id}</LogonTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT${TASK_RETRY_MINUTES}M</Interval></Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">${id}<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(system32("conhost.exe", env))}</Command>
      <Arguments>${xml(`--headless ${run.map(quoted).join(" ")}`)}</Arguments>
      <WorkingDirectory>${xml(user.home)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
	return Buffer.from(`\uFEFF${text}`, "utf16le");
}
