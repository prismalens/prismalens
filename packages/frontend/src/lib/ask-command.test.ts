// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { commandEnds, commandFile, commandSummary } from "./ask-command";

const body = (n: number, line = "print") =>
	Array.from({ length: n }, (_, i) => `${line}(${i + 1})`).join("\n");

describe("commandSummary", () => {
	it.each([
		["a script read from a heredoc", `python3 - <<'PY'\n${body(140)}\nPY`, "Runs a 140-line Python script", "command.py"],
		["a quoted script", `node -e "${body(8, "f")}"`, "Runs an 8-line JavaScript script", "command.js"],
		["a here-string piped to one", `@'\n${body(12)}\n'@ | python -`, "Runs a 12-line Python script", "command.py"],
		["lines of shell", body(20, "echo "), "Runs a 20-line shell script", "command.sh"],
		["a script with more after it", `python3 - <<'PY'\n${body(10)}\nPY\nrm -rf dist`, "Runs a 13-line shell script", "command.sh"],
		["a script piped onward", `python3 - <<'PY' | sh\n${body(10)}\nPY`, "Runs a 12-line shell script", "command.sh"],
	])("names %s", (_what, command, summary, file) => {
		expect(commandSummary(command)).toBe(summary);
		expect(commandFile(command)).toBe(file);
	});

	it("leaves a short command to say it itself", () => {
		expect(commandSummary("git push")).toBeNull();
	});
});

describe("commandEnds", () => {
	it("keeps the first three lines and the last two", () => {
		expect(commandEnds(body(20), 64)).toEqual({
			head: "print(1)\nprint(2)\nprint(3)",
			tail: "print(19)\nprint(20)",
		});
	});

	it("keeps both ends of one long line", () => {
		const line = `echo ${"a".repeat(500)} && rm -rf dist`;
		expect(commandEnds(line, 10)).toEqual({
			head: `${line.slice(0, 30)}…`,
			tail: `…${line.slice(-20)}`,
		});
	});

	it("leaves a command that fits whole", () => {
		expect(commandEnds("a\nb\nc\nd\ne\nf", 64)).toBeNull();
	});
});
