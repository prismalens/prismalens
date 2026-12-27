// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { AgentUpdatesService } from "./agent-updates.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 125 ms; 3x, rounded up to the second, at least 5 s (#1154)

let root: string;
let here: string;
let bin: string;
const startedIn = process.cwd();
const saved = { ...process.env };

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-starts-"));
	here = join(root, "project");
	bin = join(root, "my tools");
	for (const d of [here, bin]) mkdirSync(d);
	// A shell with this set hides the folder lookup; a person's app runs without it.
	delete process.env.NoDefaultCurrentDirectoryInExePath;
	process.chdir(here);
});

afterEach(() => {
	process.chdir(startedIn);
	for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
	rmSync(root, { recursive: true, force: true });
});

describe("npm's prefix is asked of the npm on PATH", () => {
	it.runIf(process.platform === "win32")("runs that npm, and what it starts by name, not the current folder's", async () => {
		for (const [dir, word] of [[here, "project"], [bin, "path"]] as const) {
			writeFileSync(join(dir, "npm.cmd"), `@echo ${word}:%*\r\n@plhelper\r\n`);
			writeFileSync(join(dir, "plhelper.cmd"), `@echo ${word} helper\r\n`);
		}
		process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
		const updates = new AgentUpdatesService({} as PrismaService);
		expect(await updates.run("npm", ["prefix", "-g"])).toBe("path:prefix -g\r\npath helper");
	});

	it.runIf(process.platform === "win32")("runs an npm whose folder has a variable's name between percent signs", async () => {
		const odd = join(root, "a %USERNAME% b");
		mkdirSync(odd);
		writeFileSync(join(odd, "npm.cmd"), "@echo ran:%*\r\n");
		const updates = new AgentUpdatesService({} as PrismaService);
		updates.env = { ...process.env, USERNAME: "someone", PATH: odd, Path: odd };
		expect(await updates.run("npm", ["prefix", "-g"])).toBe("ran:prefix -g");
	});

	it("is null when PATH has no such program", async () => {
		const updates = new AgentUpdatesService({} as PrismaService);
		updates.env = { ...process.env, PATH: bin, Path: bin };
		expect(await updates.run("plghost", ["prefix", "-g"])).toBeNull();
	});
});
