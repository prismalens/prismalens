// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { statOf } from "./caller-linux.js";
import { ownersIn, processIn } from "./caller-macos.js";
import { blockHas } from "./caller-windows.js";

const BOOTED = 1_700_000_000_000;

describe("statOf", () => {
	const stat = `4120 (node (x) y) S 41 4100 4090 0 -1 4194560 100 0 0 0 5 2 0 0 20 0 11 0 88000 1000 50 ${"0 ".repeat(30)}`;

	it("reads a name with spaces and parentheses, the parent, group and birth", () => {
		expect(statOf(stat, BOOTED)).toEqual({
			name: "node (x) y",
			parent: 41,
			group: 4100,
			birth: "88000",
			created: BOOTED + 880_000,
		});
	});

	it.each(["", "garbage", "4120 (node) S 41", "4120 node S 41 4100 4090 0 -1 4194560 100 0 0 0 5 2 0 0 20 0 11 0 88000"])(
		"is null for %j",
		(bad) => {
			expect(statOf(bad, BOOTED)).toBeNull();
		},
	);
});

describe("ownersIn", () => {
	const listing = [
		"p111",
		"f20",
		"n127.0.0.1:4000->127.0.0.1:50123",
		"p222",
		"f21",
		"n127.0.0.1:50123->127.0.0.1:4000",
		"p333",
		"f22",
		"n127.0.0.1:50999->127.0.0.1:4000",
		"",
	].join("\n");

	it("gives only the client end of a connection lsof lists from both ends", () => {
		expect(ownersIn(listing, 50_123, 4_000)).toEqual([222]);
	});

	it("gives nothing for a connection the listing does not hold", () => {
		expect(ownersIn(listing, 50_124, 4_000)).toEqual([]);
	});
});

describe("processIn", () => {
	it("reads a line, with spaces in the program's path", () => {
		const line = "  4120    41  4100 Mon Nov 23 10:05:09 2026     /Applications/My App.app/Contents/MacOS/My App";
		expect(processIn(line)).toEqual({
			pid: 4120,
			parent: 41,
			group: 4100,
			birth: String(new Date(2026, 10, 23, 10, 5, 9).getTime()),
			created: new Date(2026, 10, 23, 10, 5, 9).getTime(),
			name: "My App",
		});
	});

	it.each(["", "  PID  PPID  PGID STARTED COMM", "4120 41 4100 /bin/sh", "garbage"])("is null for %j", (line) => {
		expect(processIn(line)).toBeNull();
	});
});

describe("blockHas", () => {
	const block = (text: string) => Buffer.from(text, "utf16le");

	it("finds the first entry and a later one", () => {
		expect(blockHas(block("A=1\0NAME=x\0\0"), "A")).toBe(true);
		expect(blockHas(block("A=1\0NAME=x\0\0"), "NAME")).toBe(true);
	});

	it("does not find a name that only ends another, or sits inside a value", () => {
		expect(blockHas(block("A=1\0XNAME=x\0\0"), "NAME")).toBe(false);
		expect(blockHas(block("A=1\0OTHER=NAME=x\0\0"), "NAME")).toBe(false);
		expect(blockHas(block("A=1\0NAMEX=x\0\0"), "NAME")).toBe(false);
	});
});
