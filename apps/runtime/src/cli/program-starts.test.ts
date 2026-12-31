// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTailscale } from "./tailscale.js";
import { browserCommand } from "./up-console.js";
import { runSteps, upgradeArgv } from "./upgrade.js";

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

const WIN = process.platform === "win32";

describe("the CLI starts programs from PATH only", () => {
	it.runIf(WIN)("the Tailscale command is not installed when PATH has none, whatever the current folder holds", () => {
		const marker = join(root, "ran");
		writeFileSync(join(root, "mark.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.exit(0);`);
		copyFileSync(process.execPath, join(here, "tailscale.exe"));
		process.env.NODE_OPTIONS = `--require ${JSON.stringify(join(root, "mark.cjs").replaceAll("\\", "/"))}`;
		process.env.PATH = bin;
		expect(runTailscale(["status", "--json"])).toMatchObject({ status: null, stdout: "" });
		expect(existsSync(marker)).toBe(false);
	});

	it.runIf(WIN)("the Tailscale command on PATH runs with its arguments", () => {
		copyFileSync(process.execPath, join(bin, "tailscale.exe"));
		process.env.PATH = bin;
		expect(runTailscale(["-p", "6*7"])).toMatchObject({ status: 0, stdout: "42\n" });
	});

	it.runIf(WIN).each(["npm", "scoop"] as const)("an upgrade through %s runs the one on PATH, and what that one starts by name, not the current folder's", (channel) => {
		const log = join(root, "log");
		for (const [dir, word] of [[here, "project"], [bin, "path"]] as const) {
			writeFileSync(join(dir, `${channel}.cmd`), `@echo ${word}:%*>>"${log}"\r\n@plhelper\r\n`);
			writeFileSync(join(dir, "plhelper.cmd"), `@echo ${word} helper>>"${log}"\r\n`);
		}
		process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
		expect(runSteps([upgradeArgv(channel, "0.5.1") as string[]], [])).toEqual({ ok: true });
		const args = channel === "npm" ? '"install" "-g" "prismalens@0.5.1"' : '"update" "prismalens"';
		expect(readFileSync(log, "utf8").split("\r\n")).toEqual([`path:${args}`, "path helper", ""]);
	});

	it("an upgrade names a program that is not on PATH", () => {
		process.env.PATH = bin;
		expect(runSteps([["plghost", "x"]], [])).toEqual({ ok: false, failed: "plghost x (spawn plghost ENOENT)", undone: true });
	});

	it("a browser on Windows is opened by the shell in the Windows folder", () => {
		expect(browserCommand("win32", {}, "https://x.test/#t=1")).toEqual({
			file: join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"),
			args: ["/c", "start", '""', "https://x.test/#t=1"],
		});
	});
});
