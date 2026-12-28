// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { parseServiceUnit, serviceUnitPath } from "./background-service.js";
import { serviceCheck } from "./diagnostics.js";
import {
	endTaskByName,
	pausedTaskXml,
	pauseTask,
	removeTask,
	renderTaskEnv,
	renderTaskXml,
	restartTask,
	type SupervisorStatus,
	startTask,
	stopTask,
	type TaskDeps,
	taskState,
	type WindowsServiceUnit,
	querySupervisor,
	servicePipe,
} from "./windows-service.js";

const unit: WindowsServiceUnit = {
	manager: "schtasks",
	task: "PrismaLens-PC-me",
	token: "secret",
	workspace: "C:\\Users\\Jo & Co\\my home\\",
	port: 6473,
	program: ["C:\\Program Files\\pl\\pl.cmd"],
	args: ["up", "--no-open", "--lan"],
	env: {},
	logPath: "C:\\x\\service.log",
};
const UNIT = "C:\\s\\service.json";
const PAUSED = "C:\\s\\task-paused.xml";
const up: SupervisorStatus = { pid: 7, state: "running", child: 8, starts: 1, lastExit: null };

/**
 * Task Scheduler and one supervisor. `/Run` starts it unless told to ignore the first runs.
 * While the task is enabled its trigger starts a stopped supervisor again by the next ask.
 */
function fake(
	opts: {
		running?: boolean;
		registered?: boolean;
		ignoreRuns?: number;
		deaf?: boolean;
		/** The request whose replies never arrive; a silent stop is not acted on. */
		silent?: "stop" | "status";
		/** `/End` leaves the supervisor running. */
		unkillable?: boolean;
		fails?: Record<string, string>;
		/** The task's own file is gone or damaged. */
		noXml?: boolean;
		/** The list query answers this many times, then fails. */
		listAnswers?: number;
	} = {},
) {
	let clock = 0;
	let running = opts.running ?? false;
	let enabled = true;
	let repeats = true;
	let triggerDue = false;
	let ignore = opts.ignoreRuns ?? 0;
	let exists = opts.registered ?? true;
	let lists = opts.listAnswers ?? Number.POSITIVE_INFINITY;
	const calls: string[] = [];
	const exes: string[] = [];
	const halt = () => {
		running = false;
		triggerDue = true;
	};
	const deps: TaskDeps = {
		async run(argv) {
			const [exe = "", verb = "", ...rest] = argv;
			exes.push(exe);
			calls.push([verb, ...rest].join(" "));
			const failed = opts.fails?.[verb];
			if (failed) return { ok: false, out: failed };
			if (verb === "/Create") {
				enabled = true;
				repeats = !rest.includes(PAUSED);
				triggerDue = false;
			}
			if (verb === "/Change") enabled = false;
			if (verb === "/Run" && ignore-- <= 0) running = true;
			if (verb === "/End" && !opts.unkillable) halt();
			if (verb === "/Delete") exists = false;
			if (verb === "/Query") {
				if (lists-- <= 0) return { ok: false, out: "The RPC server is unavailable." };
				return { ok: true, out: exists ? '"\\PrismaLens-PC-me","N/A","Ready"' : "" };
			}
			return { ok: true, out: "" };
		},
		async ask(_unit, request) {
			calls.push(`ask ${request}`);
			if (triggerDue && enabled && repeats && exists) {
				running = true;
				triggerDue = false;
			}
			if (!running) return "absent";
			if (opts.silent === request) return "silent";
			if (request === "stop" && !opts.deaf) halt();
			return up;
		},
		pausedXml: async () => (opts.noXml ? null : PAUSED),
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
	};
	return {
		deps,
		calls,
		exes,
		ran: () => calls.filter((c) => c.startsWith("/")),
		asked: () => calls.includes("ask stop"),
		state: () => ({ running, enabled }),
	};
}
const CREATE = "/Create /XML C:\\s\\task.xml /TN PrismaLens-PC-me /F";
const PAUSE = "/Create /XML C:\\s\\task-paused.xml /TN PrismaLens-PC-me /F";
const RUN = "/Run /TN PrismaLens-PC-me";
const DISABLE = "/Change /TN PrismaLens-PC-me /DISABLE";
const END = "/End /TN PrismaLens-PC-me";
const QUERY = "/Query /FO CSV /NH";
const DELETE = "/Delete /TN PrismaLens-PC-me /F";
const LIST_FAILED = "schtasks /Query failed: The RPC server is unavailable.";
const SCHTASKS = expect.stringMatching(/\\System32\\schtasks\.exe$/);

describe("the Windows task's steps", () => {
	it("start registers the task, then runs it", async () => {
		const f = fake();
		expect(await startTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([CREATE, RUN]);
		expect(f.exes).toEqual([SCHTASKS, SCHTASKS]);
	});

	it("start asks again when Windows ignored a run, and leaves a running service alone", async () => {
		const f = fake({ ignoreRuns: 1 });
		expect(await startTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([CREATE, RUN, RUN]);
		const on = fake({ running: true });
		expect(await startTask(unit, UNIT, on.deps)).toBeNull();
		expect(on.ran()).toEqual([CREATE]);
	});

	it("start says which step failed, and gives up after a minute with no supervisor", async () => {
		expect(await startTask(unit, UNIT, fake({ fails: { "/Create": "Access is denied." } }).deps)).toBe(
			"schtasks /Create failed: Access is denied.",
		);
		expect(await startTask(unit, UNIT, fake({ ignoreRuns: 99 }).deps)).toBe(
			'the task "PrismaLens-PC-me" started nothing within 60s',
		);
	});

	it("stop disables the task before asking for a clean stop, and never ends it by force", async () => {
		const f = fake({ running: true });
		expect(await stopTask(unit, f.deps)).toBeNull();
		expect(f.calls.slice(0, 2)).toEqual([DISABLE, "ask stop"]);
		expect(f.ran()).toEqual([DISABLE]);
		expect(await f.deps.ask(unit, "status")).toBe("absent");
		expect(f.state()).toEqual({ running: false, enabled: false });
	});

	it("stop ends the task only when the supervisor doesn't stop in 30 s", async () => {
		const f = fake({ running: true, deaf: true });
		expect(await stopTask(unit, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, END]);
		expect(f.deps.now()).toBe(30_000);
	});

	it("stop refuses when the task can't be disabled, since it would start again by itself", async () => {
		const f = fake({ running: true, fails: { "/Change": "denied" } });
		expect(await stopTask(unit, f.deps)).toBe("schtasks /Change failed: denied");
		expect(f.asked()).toBe(false);
	});

	it("stop returns the list's error when the task can't be disabled or looked up, and null when the list lacks it", async () => {
		const blind = fake({ fails: { "/Change": "denied", "/Query": "The RPC server is unavailable." } });
		expect(await stopTask(unit, blind.deps)).toBe(LIST_FAILED);
		expect(blind.asked()).toBe(false);
		const gone = fake({ registered: false, fails: { "/Change": "denied" } });
		expect(await stopTask(unit, gone.deps)).toBeNull();
		expect(gone.ran()).toEqual([DISABLE, QUERY]);
	});

	it("stop ends a supervisor that didn't answer the stop, instead of counting it as stopped", async () => {
		const f = fake({ running: true, silent: "stop" });
		expect(await stopTask(unit, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, END]);
		expect(f.state()).toEqual({ running: false, enabled: false });
		const stuck = fake({ running: true, silent: "stop", unkillable: true });
		expect(await stopTask(unit, stuck.deps)).toBe("the supervisor didn't answer and didn't stop");
		expect(stuck.ran()).toEqual([DISABLE, END]);
		expect(stuck.deps.now()).toBe(30_000);
	});

	it("stop doesn't count a silent status reply as gone", async () => {
		const f = fake({ running: true, deaf: true, silent: "status", unkillable: true });
		expect(await stopTask(unit, f.deps)).toBe("the supervisor (pid 7) didn't stop");
		expect(f.ran()).toEqual([DISABLE, END]);
		expect(f.deps.now()).toBe(60_000);
	});

	it("an update's stop leaves the task on, so a cut update's next sign-in starts it, and nothing starts it before", async () => {
		const f = fake({ running: true });
		expect(await pauseTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.calls.slice(0, 2)).toEqual([PAUSE, "ask stop"]);
		expect(f.ran()).toEqual([PAUSE]);
		expect(await f.deps.ask(unit, "status")).toBe("absent");
		expect(f.state()).toEqual({ running: false, enabled: true });
	});

	it("an update's stop ends a supervisor that doesn't stop, and asks nothing when the task can't be registered", async () => {
		const deaf = fake({ running: true, deaf: true });
		expect(await pauseTask(unit, UNIT, deaf.deps)).toBeNull();
		expect(deaf.ran()).toEqual([PAUSE, END]);
		const refused = fake({ running: true, fails: { "/Create": "denied" } });
		expect(await pauseTask(unit, UNIT, refused.deps)).toBe("schtasks /Create failed: denied");
		expect(refused.asked()).toBe(false);
	});

	it("an update's stop disables the task when its file is gone", async () => {
		const f = fake({ running: true, noXml: true });
		expect(await pauseTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE]);
		expect(f.state()).toEqual({ running: false, enabled: false });
	});

	it("restart stops, then registers and runs", async () => {
		const f = fake({ running: true });
		expect(await restartTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, CREATE, RUN]);
	});

	it("remove stops the service and deletes the task", async () => {
		const f = fake({ running: true });
		expect(await removeTask(unit, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, QUERY, DELETE]);
		expect(await removeTask(unit, fake({ fails: { "/Delete": "denied" } }).deps)).toBe(
			"schtasks /Delete failed: denied",
		);
	});

	it("remove reports a list query that fails, and deletes nothing it couldn't look up", async () => {
		const f = fake({ running: true, listAnswers: 0 });
		expect(await removeTask(unit, f.deps)).toBe(LIST_FAILED);
		expect(f.ran()).toEqual([DISABLE, QUERY]);
		const after = fake({ running: true, listAnswers: 1, fails: { "/Delete": "denied" } });
		expect(await removeTask(unit, after.deps)).toBe(LIST_FAILED);
		expect(after.ran()).toEqual([DISABLE, QUERY, DELETE, QUERY]);
	});

	it("ending by name does nothing to a task the list lacks", async () => {
		const f = fake({ registered: false });
		expect(await endTaskByName(unit.task, true, f.deps)).toBeNull();
		expect(f.ran()).toEqual([QUERY]);
	});

	it("ending by name disables then ends a listed task, and deletes it only when asked", async () => {
		const kept = fake({ running: true });
		expect(await endTaskByName(unit.task, false, kept.deps)).toBeNull();
		expect(kept.ran()).toEqual([QUERY, DISABLE, END]);
		const removed = fake({ running: true });
		expect(await endTaskByName(unit.task, true, removed.deps)).toBeNull();
		expect(removed.ran()).toEqual([QUERY, DISABLE, END, QUERY, DELETE]);
	});

	it("reads the task as ready, disabled or missing; a disabled trigger is not a disabled task", async () => {
		const reply = (ok: boolean, out: string) => ({ run: async (argv: string[]) => (argv.includes("/FO") ? { ok: true, out: "" } : { ok, out }) });
		const off = "<Enabled>false</Enabled>";
		expect(await taskState(unit, reply(true, `<LogonTrigger>${off}</LogonTrigger><Settings></Settings>`))).toBe("ready");
		expect(await taskState(unit, reply(true, `<Settings>\r\n${off}\r\n</Settings>`))).toBe("disabled");
		expect(await taskState(unit, reply(false, "ERROR"))).toBe("missing");
	});

	it("reading the task's state throws, rather than say missing, when the list fails too", async () => {
		const run = async (argv: string[]) => ({
			ok: false,
			out: argv.includes("/FO") ? "The RPC server is unavailable." : "ERROR",
		});
		await expect(taskState(unit, { run })).rejects.toThrow(/^schtasks \/Query failed: The RPC server is unavailable\.$/);
	});
});

describe("renderTaskXml", () => {
	const bytes = renderTaskXml(unit, { sid: "S-1-5-21-1", home: "C:\\Users\\Jo & Co", unitPath: UNIT }, { SystemRoot: "C:\\Windows" });
	const text = bytes.toString("utf16le");

	it("is UTF-16 with a byte order mark", () => {
		expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
	});

	it("runs as this user without elevation, at their sign-in and every 5 minutes, one copy at a time", () => {
		expect(text).toContain("<LogonTrigger><UserId>S-1-5-21-1</UserId></LogonTrigger>");
		expect(text).toContain("<UserId>S-1-5-21-1</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>");
		expect(text).toContain("<Interval>PT5M</Interval>");
		expect(text).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
	});

	it("paused, repeats from the next sign-in instead of from a clock, and changes nothing else", () => {
		const trigger = `<LogonTrigger><Repetition><Interval>PT5M</Interval></Repetition><UserId>S-1-5-21-1</UserId></LogonTrigger>`;
		const around = (xml: string) => [xml.slice(0, xml.indexOf("<Triggers>")), xml.slice(xml.indexOf("</Triggers>"))];
		const paused = pausedTaskXml(bytes)?.toString("utf16le") ?? "";
		expect(paused.slice(paused.indexOf("<Triggers>"), paused.indexOf("</Triggers>")).replace(/\s/g, "")).toBe(`<Triggers>${trigger}`);
		expect(around(paused)).toEqual(around(text));
		expect(pausedTaskXml(Buffer.from("<Task/>", "utf16le"))).toBeNull();
	});

	it("turns off the 72-hour limit and both battery conditions, and runs at normal priority", () => {
		expect(text).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
		expect(text).toContain("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>");
		expect(text).toContain("<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>");
		expect(text).toContain("<Priority>5</Priority>");
	});

	it("hosts pl in a headless console, with spaces, & and a trailing backslash kept in one argument", () => {
		expect(text).toContain("<Command>C:\\Windows\\System32\\conhost.exe</Command>");
		expect(text).toContain(
			'<Arguments>--headless "C:\\Program Files\\pl\\pl.cmd" "service" "run" "--home" "C:\\Users\\Jo &amp; Co\\my home\\\\"</Arguments>',
		);
	});

	it("gives npm's launcher the install's environment before it picks a runtime", () => {
		const program = ["C:\\node.exe", "C:\\npm\\prismalens.js"];
		const npm = renderTaskXml({ ...unit, program }, { sid: "S", home: "C:\\h", unitPath: UNIT }, {}).toString("utf16le");
		expect(npm).toContain(
			'--headless "C:\\node.exe" "--env-file-if-exists=C:\\s\\task.env" "C:\\npm\\prismalens.js" "service" "run"',
		);
		const env = { PATH: "C:\\bin", PRISMALENS_INSTALL_DIR: "D:\\new #1\\it's", HTTPS_PROXY: "http://p:1" };
		const text = renderTaskEnv({ ...unit, env });
		expect(parseEnv(text)).toEqual({ PRISMALENS_INSTALL_DIR: "D:\\new #1\\it's", HTTPS_PROXY: "http://p:1" });
	});

	it("keeps a value holding a backtick, and refuses one holding both ' and ` by its key", () => {
		const env = { PRISMALENS_INSTALL_DIR: "D:\\a`b #1\\new" };
		expect(parseEnv(renderTaskEnv({ env }))).toEqual(env);
		expect(() => renderTaskEnv({ env: { PRISMALENS_INSTALL_DIR: "D:\\it's`store" } })).toThrow(
			/^PRISMALENS_INSTALL_DIR holds both ' and `/,
		);
	});
});

describe("the service file", () => {
	it("sits under LOCALAPPDATA and says which workspace, port and host the service runs on", () => {
		expect(serviceUnitPath("win32", { LOCALAPPDATA: "D:\\L" }, "C:\\h")).toBe("D:\\L\\prismalens-service\\service.json");
		expect(serviceUnitPath("win32", {}, "C:\\h")).toBe("C:\\h\\AppData\\Local\\prismalens-service\\service.json");
		expect(parseServiceUnit(JSON.stringify({ ...unit, host: "0.0.0.0" }), UNIT)).toEqual({
			unitPath: UNIT,
			workspace: unit.workspace,
			port: 6473,
			host: "0.0.0.0",
		});
		expect(parseServiceUnit(JSON.stringify({ ...unit, port: "6473" }), UNIT)).toBeNull();
	});

	it("doctor names a stored pl that is gone and the install that repairs it, and passes one that exists", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-win-service-"));
		try {
			const file = join(dir, "service.json");
			const node = join(dir, "node.exe");
			const check = () => serviceCheck({ unitPath: file, workspace: dir, port: 6473 }, dir);
			writeFileSync(file, JSON.stringify({ ...unit, workspace: dir, program: [node] }));
			expect(check()).toMatchObject({
				status: "warn",
				detail: `installed on port 6473, but it starts ${node}, which is gone`,
				fix: `Run pl service install --port 6473 --lan --home "${dir}"`,
			});
			writeFileSync(node, "");
			expect(check()).toMatchObject({
				status: "ok",
				detail: "installed on port 6473; pl service status shows whether it is running",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("querySupervisor and a pipe of this name that another account made", () => {
	const NONCE = "f".repeat(32);
	const body = JSON.stringify(up);

	it.each([
		["signs its answer with another token", () => `${"0".repeat(64)} ${body}`],
		["reflects the caller's own proof", (line: string) => `${line.trim().split(" ")[2]} ${body}`],
		["answers bare JSON", () => body],
	])("never receives the token and reads as silent when it %s", async (_how, answer) => {
		const token = randomUUID();
		let received = "";
		const impostor = createServer((socket) => {
			socket.on("error", () => {});
			socket.on("data", (chunk) => {
				received += chunk.toString("utf8");
				if (received.includes("\n")) socket.end(answer(received));
			});
			socket.write(`${NONCE}\n`);
		});
		impostor.listen(servicePipe({ token }));
		await once(impostor, "listening");
		try {
			const reply = await querySupervisor({ token }, "status");
			expect(received).not.toContain(token);
			expect(received).toMatch(/^[0-9a-f]{32} status [0-9a-f]{64}\n$/);
			expect(reply).toBe("silent");
		} finally {
			impostor.close();
		}
	});
});
