// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
/** On Windows a bare `bash` can be WSL's, which cannot read these paths. */
const bash =
	process.platform === "win32"
		? resolve(git(".", "--exec-path").trim(), "../../../bin/bash.exe")
		: "bash";

/** Each case starts git and bash some 30 times, which is slow on Windows. */
const SLOW = { timeout: 60_000 };

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "ui-gates-"));
	mkdirSync(join(root, "scripts"));
	copyFileSync(
		join(import.meta.dirname, "ui-gates.sh"),
		join(root, "scripts/ui-gates.sh"),
	);
	git(root, "init", "-q");
	git(root, "add", ".");
	git(
		root,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@example.com",
		"commit",
		"-qm",
		"base",
	);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The gates over these files, added since the base commit. */
function gates(files: Record<string, string>) {
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	git(root, "add", ".");
	const { status, stdout } = spawnSync(
		bash,
		["scripts/ui-gates.sh", "HEAD"],
		{ cwd: root, encoding: "utf8", windowsHide: true },
	);
	return { status, stdout: stdout.trim() };
}

const LETTER = {
	"src/components/shared/mark-size.ts": 'export const A = "text-[9px]";\n',
};

it("lets the shared marks' letter sizes through when nothing else was added", SLOW, () => {
	expect(gates(LETTER)).toEqual({ status: 0, stdout: "ui gates: pass" });
});

it("still refuses text under 12 px in any other file", SLOW, () => {
	expect(
		gates({ ...LETTER, "src/Row.tsx": 'export const B = "text-[11px]";\n' }),
	).toEqual({
		status: 1,
		stdout: 'text under 12 px:\n1:+export const B = "text-[11px]";',
	});
});
