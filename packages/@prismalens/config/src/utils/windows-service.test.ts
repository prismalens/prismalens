// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { parseServiceUnit, serviceUnitPath } from "./background-service.js";
import { serviceCheck } from "./diagnostics.js";
import {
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
const up: SupervisorStatus = { pid: 7, state: "running", child: 8, starts: 1, lastExit: null };

/** Task Scheduler and one supervisor: `/Run` starts it unless told to ignore the first runs. */
function fake(opts: { running?: boolean; ignoreRuns?: number; deaf?: boolean; fails?: Record<string, string> } = {}) {
	let clock = 0;
	let running = opts.running ?? false;
	let ignore = opts.ignoreRuns ?? 0;
	let exists = true;
	const calls: string[] = [];
	const deps: TaskDeps = {
		async run(argv) {
			const [exe, verb = "", ...rest] = argv;
			expect(exe).toMatch(/\\System32\\schtasks\.exe$/);
			calls.push([verb, ...rest].join(" "));
			const failed = opts.fails?.[verb];
			if (failed) return { ok: false, out: failed };
			if (verb === "/Run" && ignore-- <= 0) running = true;
			if (verb === "/End") running = false;
			if (verb === "/Delete") exists = false;
			if (verb === "/Query") return { ok: true, out: exists ? '"\\PrismaLens-PC-me","N/A","Ready"' : "" };
			return { ok: true, out: "" };
		},
		async ask(_unit, request) {
			calls.push(`ask ${request}`);
			if (!running) return "absent";
			if (request === "stop" && !opts.deaf) running = false;
			return up;
		},
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
	};
	return { deps, ran: () => calls.filter((c) => c.startsWith("/")), asked: () => calls.includes("ask stop") };
}
const CREATE = "/Create /XML C:\\s\\task.xml /TN PrismaLens-PC-me /F";
const RUN = "/Run /TN PrismaLens-PC-me";
const DISABLE = "/Change /TN PrismaLens-PC-me /DISABLE";
const END = "/End /TN PrismaLens-PC-me";
const QUERY = "/Query /FO CSV /NH";

describe("the Windows task's steps", () => {
	it("start registers the task, then runs it", async () => {
		const f = fake();
		expect(await startTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([CREATE, RUN]);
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
		expect(f.ran()).toEqual([DISABLE]);
		expect(f.asked()).toBe(true);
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

	it("restart stops, then registers and runs", async () => {
		const f = fake({ running: true });
		expect(await restartTask(unit, UNIT, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, CREATE, RUN]);
	});

	it("remove stops the service and deletes the task", async () => {
		const f = fake({ running: true });
		expect(await removeTask(unit, f.deps)).toBeNull();
		expect(f.ran()).toEqual([DISABLE, QUERY, "/Delete /TN PrismaLens-PC-me /F"]);
		expect(await removeTask(unit, fake({ fails: { "/Delete": "denied" } }).deps)).toBe(
			"schtasks /Delete failed: denied",
		);
	});

	it("reads the task as ready, disabled or missing; a disabled trigger is not a disabled task", async () => {
		const reply = (ok: boolean, out: string) => ({ run: async (argv: string[]) => (argv.includes("/FO") ? { ok: true, out: "" } : { ok, out }) });
		const off = "<Enabled>false</Enabled>";
		expect(await taskState(unit, reply(true, `<LogonTrigger>${off}</LogonTrigger><Settings></Settings>`))).toBe("ready");
		expect(await taskState(unit, reply(true, `<Settings>\r\n${off}\r\n</Settings>`))).toBe("disabled");
		expect(await taskState(unit, reply(false, "ERROR"))).toBe("missing");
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
