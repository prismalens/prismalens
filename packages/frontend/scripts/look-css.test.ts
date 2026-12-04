// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	mkdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const TEST_TIMEOUT_MS = 20_000;
const PIPE_TEST_TIMEOUT_MS = 30_000;
const LARGE_FIXTURE_LINES = 25_000;
const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function findSh(): string | null {
	const onPath = spawnSync("sh", ["-c", "exit 0"], { encoding: "utf8" });
	if (onPath.status === 0) return "sh";
	if (process.platform !== "win32") return null;
	const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
	if (exec.status !== 0) return null;
	// <Git>/mingw64/libexec/git-core -> <Git>/bin/sh.exe
	const sh = join(
		dirname(dirname(dirname(exec.stdout.trim()))),
		"bin",
		"sh.exe",
	);
	return existsSync(sh) ? sh : null;
}

const sh = findSh();
const tmpRoot = mkdtempSync(join(tmpdir(), "look-css-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

let fixtureSeq = 0;
function writeFixture(filename: string, css: string): string {
	const dir = join(tmpRoot, `case-${++fixtureSeq}`);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, filename);
	writeFileSync(file, css, "utf8");
	return file;
}

function runLookCss(args: string[]) {
	return spawnSync(process.execPath, ["scripts/look-css.mjs", ...args], {
		cwd: frontendDir,
		encoding: "utf8",
	});
}

function buildExpectedBorderBlock(file: string, count: number): string {
	const hits = Array.from(
		{ length: count },
		(_, i) => `${file}:${i + 2}:\tborder: 1px solid red;`,
	);
	return `border as structure:\n${hits.join("\n")}\n\n`;
}

function runLookCssWithSlowReader(args: string[]): Promise<{
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}> {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(process.execPath, ["scripts/look-css.mjs", ...args], {
			cwd: frontendDir,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		let stdoutDone = false;
		let stderrDone = false;
		let closed = false;
		let exitCode: number | null = null;
		let exitSignal: NodeJS.Signals | null = null;
		let settled = false;
		let startTimer: ReturnType<typeof setTimeout> | undefined;
		let resumeTimer: ReturnType<typeof setTimeout> | undefined;

		const clearTimers = () => {
			if (startTimer) clearTimeout(startTimer);
			if (resumeTimer) clearTimeout(resumeTimer);
		};

		const maybeResolve = () => {
			if (!settled && closed && stdoutDone && stderrDone) {
				settled = true;
				clearTimers();
				resolvePromise({
					code: exitCode,
					signal: exitSignal,
					stdout: Buffer.concat(stdoutChunks).toString("utf8"),
					stderr: Buffer.concat(stderrChunks).toString("utf8"),
				});
			}
		};

		child.on("error", (err) => {
			clearTimers();
			if (!settled) {
				settled = true;
				rejectPromise(err);
			}
		});

		child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
		child.stderr.on("end", () => {
			stderrDone = true;
			maybeResolve();
		});

		child.stdout.on("data", (chunk: Buffer) => {
			stdoutChunks.push(chunk);
			child.stdout.pause();
			if (resumeTimer) clearTimeout(resumeTimer);
			resumeTimer = setTimeout(() => child.stdout.resume(), 5);
		});
		child.stdout.pause();
		child.stdout.on("end", () => {
			stdoutDone = true;
			maybeResolve();
		});

		child.on("close", (code, signal) => {
			exitCode = code;
			exitSignal = signal;
			closed = true;
			maybeResolve();
		});

		startTimer = setTimeout(() => child.stdout.resume(), 400);
	});
}

describe("look-css.mjs", () => {
	it(
		"reports border and directional border hits as file:line:text and exits 1",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"borders.css",
				[
					".card {",
					"\tborder: 1px solid red;",
					"\tborder-top: 2px solid blue;",
					"\tborder-right: 1px dashed green;",
					"\tborder-bottom: 1px solid black;",
					"\tborder-left: 3px solid gray;",
					"}",
					"",
				].join("\n"),
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				[
					"border as structure:",
					`${file}:2:\tborder: 1px solid red;`,
					`${file}:3:\tborder-top: 2px solid blue;`,
					`${file}:4:\tborder-right: 1px dashed green;`,
					`${file}:5:\tborder-bottom: 1px solid black;`,
					`${file}:6:\tborder-left: 3px solid gray;`,
					"",
					"",
				].join("\n"),
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"allows border declarations whose value is 0 or none and exits 0",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"border-exempt.css",
				[
					".clean {",
					"\tborder: 0;",
					"\tborder-top: none;",
					"\tborder-right: 0 ;",
					"\tborder-bottom: none ;",
					"\tborder-left: 0;",
					"}",
					"",
				].join("\n"),
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toBe("");
		},
	);

	it(
		"reports deleted token hits for raised-edge and hairline-strong and exits 1",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"deleted-tokens.css",
				[
					".panel {",
					"\tcolor: var(--raised-edge);",
					"\toutline-color: var(--hairline-strong);",
					"}",
					"",
				].join("\n"),
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				[
					"deleted token:",
					`${file}:2:\tcolor: var(--raised-edge);`,
					`${file}:3:\toutline-color: var(--hairline-strong);`,
					"",
					"",
				].join("\n"),
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"reports an inset ring outside an elevation token as file:line: prop: value and exits 1",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"ring.css",
				".a {\n\t--shadow-x: none; box-shadow: inset 0 0 0 1px red;\n}\n",
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				`inset ring outside an elevation token:\n${file}:2: box-shadow: inset 0 0 0 1px red\n\n`,
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"allows single-line and multi-line --shadow-* declarations with inset rings and exits 0",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"shadow-tokens.css",
				[
					":root {",
					"\t--shadow-card: inset 0 0 0 1px red;",
					"\t--shadow-y:",
					"\t\tinset 0 1px 2px red,",
					"\t\tinset 0 0 0 1px blue;",
					"}",
					"",
				].join("\n"),
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toBe("");
		},
	);

	it(
		"prints blocks in check order when two checks hit in one run and exits 1",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"two-checks.css",
				".card {\n\tcolor: var(--raised-edge);\n\tborder: 1px solid red;\n}\n",
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				[
					"border as structure:",
					`${file}:3:\tborder: 1px solid red;`,
					"",
					"deleted token:",
					`${file}:2:\tcolor: var(--raised-edge);`,
					"",
					"",
				].join("\n"),
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"resolves relative CSS paths from packages/frontend and echoes the given path",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"rel.css",
				".a { color: var(--hairline-strong); }\n",
			);
			const relPath = relative(frontendDir, file);
			const result = runLookCss([relPath]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				`deleted token:\n${relPath}:1:.a { color: var(--hairline-strong); }\n\n`,
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"exits 2 with the first check error line on stderr when a CSS file is missing",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const missing = join(tmpRoot, "does-not-exist.css");
			const result = runLookCss([missing]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(2);
			expect(result.stdout).toBe("");
			const stderrLines = result.stderr.trimEnd().split(/\r?\n/);
			expect(stderrLines.at(-1)).toBe(
				"border as structure: check could not run (exit 1)",
			);
		},
	);

	it(
		"exits 2 on the ring check for invalid CSS while keeping earlier stdout blocks",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"invalid.css",
				".a {\n\tborder: 1px solid red;\n",
			);
			const result = runLookCss([file]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(2);
			expect(result.stdout).toBe(
				`border as structure:\n${file}:2:\tborder: 1px solid red;\n\n`,
			);
			const stderrLines = result.stderr.trimEnd().split(/\r?\n/);
			expect(stderrLines.at(-1)).toBe(
				"inset ring outside an elevation token: check could not run (exit 1)",
			);
		},
	);

	it(
		"ignores non-.css arguments and exits 0 with empty stdout",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const scss = writeFixture(
				"ignored.scss",
				".a {\n\tborder: 1px solid red;\n\tcolor: var(--raised-edge);\n\tbox-shadow: inset 0 0 0 1px red;\n}\n",
			);
			const txt = writeFixture("notes.txt", "border: 1px solid red;\n");
			const result = runLookCss([scss, txt]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toBe("");
		},
	);

	it(
		"passes on the repository stylesheets when called with no file arguments",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const result = runLookCss([]);
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toBe("");
		},
	);

	it(
		"discovers tracked src/*.css files via git ls-files when called with no arguments and ignores untracked CSS",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const repoDir = join(tmpRoot, "git-discovery");
			const scriptsDir = join(repoDir, "scripts");
			const srcDir = join(repoDir, "src");
			mkdirSync(scriptsDir, { recursive: true });
			mkdirSync(srcDir, { recursive: true });

			const scriptCopy = join(scriptsDir, "look-css.mjs");
			copyFileSync(join(frontendDir, "scripts", "look-css.mjs"), scriptCopy);
			symlinkSync(
				join(frontendDir, "node_modules"),
				join(repoDir, "node_modules"),
				process.platform === "win32" ? "junction" : "dir",
			);

			writeFileSync(
				join(srcDir, "a.css"),
				".a {\n\tborder: 1px solid red;\n}\n",
				"utf8",
			);
			writeFileSync(
				join(srcDir, "b.css"),
				".b {\n\tborder: 1px solid blue;\n}\n",
				"utf8",
			);

			const init = spawnSync("git", ["init"], {
				cwd: repoDir,
				encoding: "utf8",
			});
			expect(init.error).toBeUndefined();
			expect(init.status).toBe(0);

			const add = spawnSync("git", ["add", "src/a.css"], {
				cwd: repoDir,
				encoding: "utf8",
			});
			expect(add.error).toBeUndefined();
			expect(add.status).toBe(0);

			const result = spawnSync(process.execPath, [scriptCopy], {
				cwd: tmpRoot,
				encoding: "utf8",
			});
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				"border as structure:\nsrc/a.css:2:\tborder: 1px solid red;\n\n",
			);
			expect(result.stdout).not.toContain("src/b.css");
			expect(result.stderr).toBe("");
		},
	);

	it.skipIf(!sh)(
		"runs lint-look.sh via sh and reports an inset ring (skipped if sh is missing on Windows)",
		{ timeout: TEST_TIMEOUT_MS },
		() => {
			const file = writeFixture(
				"sh-ring.css",
				".a { box-shadow: inset 0 0 0 1px red; }\n",
			).replaceAll("\\", "/");
			const result = spawnSync(sh as string, ["scripts/lint-look.sh", file], {
				cwd: frontendDir,
				encoding: "utf8",
			});
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe(
				`inset ring outside an elevation token:\n${file}:1: box-shadow: inset 0 0 0 1px red\n\n`,
			);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"flushes large border-check stdout to a slow pipe reader before exiting 1",
		{ timeout: PIPE_TEST_TIMEOUT_MS },
		async () => {
			const file = writeFixture(
				"large-borders.css",
				[
					".card {",
					...Array.from(
						{ length: LARGE_FIXTURE_LINES },
						() => "\tborder: 1px solid red;",
					),
					"}",
					"",
				].join("\n"),
			);
			const expectedStdout = buildExpectedBorderBlock(
				file,
				LARGE_FIXTURE_LINES,
			);
			const result = await runLookCssWithSlowReader([file]);
			expect(result.signal).toBeNull();
			expect(result.code).toBe(1);
			expect(result.stdout).toBe(expectedStdout);
			expect(result.stderr).toBe("");
		},
	);

	it(
		"flushes large border-check stdout to a slow pipe reader and reports ring-check failure on stderr before exiting 2",
		{ timeout: PIPE_TEST_TIMEOUT_MS },
		async () => {
			const file = writeFixture(
				"large-borders-invalid.css",
				[
					".card {",
					...Array.from(
						{ length: LARGE_FIXTURE_LINES },
						() => "\tborder: 1px solid red;",
					),
					"}",
					".a {",
					"",
				].join("\n"),
			);
			const expectedStdout = buildExpectedBorderBlock(
				file,
				LARGE_FIXTURE_LINES,
			);
			const result = await runLookCssWithSlowReader([file]);
			expect(result.signal).toBeNull();
			expect(result.code).toBe(2);
			expect(result.stdout).toBe(expectedStdout);
			const stderrLines = result.stderr.trimEnd().split(/\r?\n/);
			expect(stderrLines.at(-1)).toBe(
				"inset ring outside an elevation token: check could not run (exit 1)",
			);
		},
	);
});
