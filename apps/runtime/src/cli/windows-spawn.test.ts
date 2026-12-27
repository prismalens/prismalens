// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ resolveOnPath: vi.fn(() => null as string | null) }));
vi.mock("@prismalens/config/harness-selection", async (original) => ({
	...(await original<typeof import("@prismalens/config/harness-selection")>()),
	resolveOnPath: mocks.resolveOnPath,
}));

const { escapeBatchArgument, escapeBatchCommand, windowsSpawnPlan } = await import(
	"./windows-spawn.js"
);

const CMD = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
const CMD_FLAGS = ["/d", "/e:on", "/v:off", "/s", "/c"];
const LINE_BREAK_MESSAGE =
	"The command and its arguments cannot contain line breaks when executed through cmd.exe";

afterEach(() => {
	mocks.resolveOnPath.mockReset();
	mocks.resolveOnPath.mockReturnValue(null);
});

describe("windowsSpawnPlan (#634 — npm .cmd/.bat shims can't execve on Windows)", () => {
	it("re-plans a .cmd command through cmd.exe with verbatim args", () => {
		const plan = windowsSpawnPlan("opencode.cmd", ["acp", "--pure"], "win32");
		expect(plan).toEqual({
			command: CMD,
			args: [...CMD_FLAGS, '""opencode.cmd" "acp" "--pure""'],
			options: { windowsVerbatimArguments: true },
		});
	});

	it("runs a shim with Windows' own cmd.exe, whatever ComSpec names", () => {
		vi.stubEnv("ComSpec", "C:\\tools\\othershell.exe");
		try {
			expect(windowsSpawnPlan("npm.cmd", [], "win32").command).toBe(CMD);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("re-plans a .bat command the same way, case-insensitively", () => {
		const plan = windowsSpawnPlan("Foo.BAT", [], "win32");
		expect(plan).toEqual({
			command: CMD,
			args: [...CMD_FLAGS, '""Foo.BAT""'],
			options: { windowsVerbatimArguments: true },
		});
	});

	it("re-plans when the bare command isn't a shim but its resolved PATH copy is", () => {
		mocks.resolveOnPath.mockReturnValue("C:\\npm\\opencode.cmd");
		const plan = windowsSpawnPlan("opencode", ["acp"], "win32");
		expect(plan).toEqual({
			command: CMD,
			args: [...CMD_FLAGS, '""C:\\npm\\opencode.cmd" "acp""'],
			options: { windowsVerbatimArguments: true },
		});
		expect(mocks.resolveOnPath).toHaveBeenCalledWith("opencode");
	});

	it("is identity on linux, even for a .cmd-looking command", () => {
		const plan = windowsSpawnPlan("opencode.cmd", ["acp"], "linux");
		expect(plan).toEqual({ command: "opencode.cmd", args: ["acp"], options: {} });
	});

	it("is identity on win32 for a non-shim command not resolved to one either", () => {
		const plan = windowsSpawnPlan("opencode.exe", ["acp"], "win32");
		expect(plan).toEqual({ command: "opencode.exe", args: ["acp"], options: {} });
	});
});

describe("windowsSpawnPlan matches cross-spawn 7.1.2 batch-file escaping", () => {
	const crossSpawnRequire = createRequire(import.meta.url);
	const crossSpawnEscape = crossSpawnRequire("cross-spawn-7/lib/util/escape.js") as {
		batchCommand: (cmd: string) => string;
		batchArgument: (arg: string) => string;
	};
	const crossSpawnLine = (command: string, args: string[]) =>
		`"${[crossSpawnEscape.batchCommand(command), ...args.map(crossSpawnEscape.batchArgument)].join(" ")}"`;

	const testCases = [
		"a&b",
		"C:\\dir with space\\",
		'he said "x"',
		"%PATH%",
		"a|b^c",
		"!VAR!",
		"",
		'a\\\\\\"b',
		"trail\\\\",
	];

	it.each(testCases)("matches cross-spawn's batchCommand/batchArgument line for %j", (input) => {
		const plan = windowsSpawnPlan("test.cmd", [input], "win32");
		expect(plan.args).toEqual([...CMD_FLAGS, crossSpawnLine("test.cmd", [input])]);
	});

	it("matches cross-spawn's line when all cases are combined in one command", () => {
		const plan = windowsSpawnPlan("test.cmd", testCases, "win32");
		expect(plan.args).toEqual([...CMD_FLAGS, crossSpawnLine("test.cmd", testCases)]);
	});
});

describe("windowsSpawnPlan hand-derived cmd.exe lines", () => {
	const cases: [string, string][] = [
		["a&b", '""test.cmd" "a&b""'],
		["%PATH%", '""test.cmd" "%%cd:~,%PATH%%cd:~,%""'],
		['he said "x"', '""test.cmd" "he said ""x""""'],
		["C:\\dir with space\\", '""test.cmd" "C:\\dir with space\\\\""'],
		['a\\\\\\"b', '""test.cmd" "a\\\\\\\\\\\\""b""'],
		["", '""test.cmd" """'],
		["!VAR!", '""test.cmd" "!VAR!""'],
	];

	it.each(cases)("builds the literal line for %j: %s", (input, line) => {
		expect(windowsSpawnPlan("test.cmd", [input], "win32").args).toEqual([...CMD_FLAGS, line]);
	});
});

describe("windowsSpawnPlan rejects input cmd.exe cannot carry", () => {
	it("throws the line-break TypeError for \\n in an argument", () => {
		expect(() => windowsSpawnPlan("test.cmd", ["a\nb"], "win32")).toThrow(
			new TypeError(LINE_BREAK_MESSAGE),
		);
	});

	it("throws the line-break TypeError for \\r in an argument", () => {
		expect(() => windowsSpawnPlan("test.cmd", ["a\rb"], "win32")).toThrow(
			new TypeError(LINE_BREAK_MESSAGE),
		);
	});

	it("throws the line-break TypeError for \\n in the command", () => {
		expect(() => windowsSpawnPlan("te\nst.cmd", [], "win32")).toThrow(
			new TypeError(LINE_BREAK_MESSAGE),
		);
	});

	it("throws the line-break TypeError for \\r in the command", () => {
		expect(() => windowsSpawnPlan("te\rst.cmd", [], "win32")).toThrow(
			new TypeError(LINE_BREAK_MESSAGE),
		);
	});

	it("throws a TypeError mentioning double quotes for a quote in the command", () => {
		expect(() => windowsSpawnPlan('te"st.cmd', [], "win32")).toThrow(TypeError);
		expect(() => windowsSpawnPlan('te"st.cmd', [], "win32")).toThrow(/double quote/i);
	});
});

describe("escapeBatchCommand and escapeBatchArgument (cross-spawn 7.1.2 port)", () => {
	it("quotes a command and keeps metacharacters literal inside the quotes", () => {
		expect(escapeBatchCommand("foo & bar.cmd")).toBe('"foo & bar.cmd"');
	});

	it("neutralises %VAR% in a command with %%cd:~,%", () => {
		expect(escapeBatchCommand("%X%.cmd")).toBe('"%%cd:~,%X%%cd:~,%.cmd"');
	});

	it("throws the line-break TypeError for a command with \\n", () => {
		expect(() => escapeBatchCommand("a\nb")).toThrow(new TypeError(LINE_BREAK_MESSAGE));
	});

	it("doubles an embedded quote and the backslashes before it", () => {
		expect(escapeBatchArgument('say \\"hi"')).toBe('"say \\\\""hi"""');
	});

	it("doubles trailing backslashes and leaves inner ones alone", () => {
		expect(escapeBatchArgument("a\\b\\\\")).toBe('"a\\b\\\\\\\\"');
	});

	it("quotes an empty argument as a pair of quotes", () => {
		expect(escapeBatchArgument("")).toBe('""');
	});

	it("throws the line-break TypeError for an argument with \\r", () => {
		expect(() => escapeBatchArgument("a\rb")).toThrow(new TypeError(LINE_BREAK_MESSAGE));
	});
});
