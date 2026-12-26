// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { commandEnds } from "./ask-command";

const body = (n: number, line = "print") =>
	Array.from({ length: n }, (_, i) => `${line}(${i + 1})`).join("\n");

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
