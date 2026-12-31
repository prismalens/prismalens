// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const TEST_TIMEOUT_MS = 20_000;
const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function gitBash(): string | null {
	if (process.platform !== "win32") return "bash";
	const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
	if (exec.status !== 0) return null;
	// <Git>/mingw64/libexec/git-core -> <Git>/bin/bash.exe
	const bash = join(
		dirname(dirname(dirname(exec.stdout.trim()))),
		"bin",
		"bash.exe",
	);
	return existsSync(bash) ? bash : null;
}

const bash = gitBash();
const tmpRoot = mkdtempSync(join(tmpdir(), "lint-look-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

let fixtureSeq = 0;
function writeFixture(filename: string, css: string): string {
	const dir = join(tmpRoot, `case-${++fixtureSeq}`);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, filename);
	writeFileSync(file, css, "utf8");
	// Git Bash xargs treats backslashes as escapes, so pass POSIX slashes.
	return file.replaceAll("\\", "/");
}

function runGate(args: string[]) {
	if (!bash) throw new Error("Git Bash not found");
	return spawnSync(bash, ["scripts/lint-look.sh", ...args], {
		cwd: frontendDir,
		encoding: "utf8",
	});
}

describe.skipIf(!bash)(
	"lint-look.sh (skipped if Git Bash is missing on Windows)",
	() => {
		it.each([
			{
				name: "reports box-shadow inset ring on the same line after a --shadow-* token",
				filename: "same-line.css",
				css: ".a {\n\t--shadow-x: none; box-shadow: inset 0 0 0 1px red;\n}\n",
				expectedStatus: 1,
				expectedStdout: (file: string) =>
					`inset ring outside an elevation token:\n${file}:2: box-shadow: inset 0 0 0 1px red\n\n`,
			},
			{
				name: "allows a multi-line --shadow-* declaration containing an inset ring",
				filename: "multiline-token.css",
				css: ":root {\n\t--shadow-y:\n\t\tinset 0 1px 2px red,\n\t\tinset 0 0 0 1px blue;\n}\n",
				expectedStatus: 0,
				expectedStdout: () => "",
			},
			{
				name: "reports an inset ring inside an ordinary selector in a file named tokens.css",
				filename: "tokens.css",
				css: ".a { box-shadow: inset 0 0 0 1px red; }\n",
				expectedStatus: 1,
				expectedStdout: (file: string) =>
					`inset ring outside an elevation token:\n${file}:1: box-shadow: inset 0 0 0 1px red\n\n`,
			},
		])(
			"$name (exit $expectedStatus)",
			{ timeout: TEST_TIMEOUT_MS },
			({ filename, css, expectedStatus, expectedStdout }) => {
				const file = writeFixture(filename, css);
				const result = runGate([file]);
				expect(result.error).toBeUndefined();
				expect(result.status).toBe(expectedStatus);
				expect(result.stdout).toBe(expectedStdout(file));
				expect(result.stderr).toBe("");
			},
		);

		it(
			"fails closed with exit 2 and a check-could-not-run error when inset-rings.mjs crashes on invalid CSS",
			{ timeout: TEST_TIMEOUT_MS },
			() => {
				const file = writeFixture("broken.css", ".a {\n");
				const result = runGate([file]);
				expect(result.error).toBeUndefined();
				expect(result.status).toBe(2);
				expect(result.stdout).toBe("");
				const stderrLines = result.stderr.trimEnd().split(/\r?\n/);
				expect(stderrLines.at(-1)).toBe(
					"inset ring outside an elevation token: check could not run (exit 1)",
				);
			},
		);

		it(
			"passes on the repository stylesheets when called with no file arguments",
			{ timeout: TEST_TIMEOUT_MS },
			() => {
				const result = runGate([]);
				expect(result.error).toBeUndefined();
				expect(result.status).toBe(0);
				expect(result.stdout).toBe("");
				expect(result.stderr).toBe("");
			},
		);
	},
);
