// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { serviceUnitPath } from "../host/config/index.js";
import { type CommandDef, runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import service from "./service.js";

const terminal = vi.hoisted(() => {
	const said: [string, string][] = [];
	const record = (level: string) => (line: string) => {
		said.push([level, line]);
	};
	return {
		said,
		log: {
			error: record("error"),
			info: record("info"),
			log: record("log"),
			start: record("start"),
			success: record("success"),
			warn: record("warn"),
		},
	};
});

vi.mock("consola", () => ({ default: terminal.log, consola: terminal.log }));

const task = vi.hoisted(() => ({
	endTaskByName: vi.fn(async () => null),
	startTask: vi.fn(async () => null),
	restartTask: vi.fn(async () => null),
}));

// The Windows service on any host: its real file reading, with Task Scheduler faked.
vi.mock("../host/config/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../host/config/index.js")>();
	return {
		...actual,
		...task,
		serviceManagerKind: () => "schtasks",
		serviceUnitPath: () => actual.serviceUnitPath("win32"),
		installedService: () => actual.installedService("win32"),
	};
});

const run = async (name: "stop" | "start" | "restart") => {
	const commands = service.subCommands as Record<string, CommandDef>;
	await runCommand(commands[name] as CommandDef, { rawArgs: [] });
};

describe("pl service on Windows with a damaged service file", () => {
	let unitPath: string;

	beforeEach(() => {
		vi.stubEnv("PRISMALENS_SERVICE_TASK", "");
		vi.stubEnv("USERDOMAIN", "PC");
		vi.stubEnv("USERNAME", "me");
		unitPath = serviceUnitPath("win32") as string;
		mkdirSync(dirname(unitPath), { recursive: true });
		writeFileSync(unitPath, "{broken");
		terminal.said.length = 0;
		vi.clearAllMocks();
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit ${code}`);
		});
	});

	afterEach(() => {
		rmSync(unitPath, { force: true });
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("stop disables and ends this account's task by name, keeping it", async () => {
		await run("stop");

		expect(terminal.said).toEqual([
			["success", "Stopped. Start it again with: pl service start"],
		]);
		expect(task.endTaskByName.mock.calls).toEqual([["PrismaLens-PC-me", false]]);
		expect(vi.mocked(process.exit).mock.calls).toEqual([]);
	});

	it.each(["start", "restart"] as const)(
		"%s exits 1 with the repair and starts nothing",
		async (name) => {
			await expect(run(name)).rejects.toThrow(new Error("exit 1"));

			expect(terminal.said).toEqual([
				[
					"error",
					`${unitPath} is damaged. Repair it with: pl service uninstall, then pl service install`,
				],
			]);
			expect(vi.mocked(process.exit).mock.calls).toEqual([[1]]);
			expect(task.startTask.mock.calls).toEqual([]);
			expect(task.restartTask.mock.calls).toEqual([]);
			expect(task.endTaskByName.mock.calls).toEqual([]);
		},
	);
});
