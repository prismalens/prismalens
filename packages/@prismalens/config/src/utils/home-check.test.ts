// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { workspaceCheck } from "./diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "pl-home-check-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fix = "Choose a folder this user can write with --home or PRISMALENS_HOME, or give this user write permission on it.";

it("creates a writable home and removes its probe", () => {
	const dir = join(root, "writable");
	expect(workspaceCheck(dir)).toEqual({ id: "workspace", label: "Home", status: "ok", detail: dir, required: true });
	expect(readdirSync(dir)).toEqual([]);
});

it("reports ok for a home holding a leftover probe named for this pid, and leaves that file", () => {
	const dir = mkdtempSync(join(root, "stale-probe-"));
	const stale = `.prismalens-write-probe-${process.pid}`;
	writeFileSync(join(dir, stale), "left by a failed removal");
	expect(workspaceCheck(dir)).toEqual({ id: "workspace", label: "Home", status: "ok", detail: dir, required: true });
	expect(readdirSync(dir)).toEqual([stale]);
	expect(readFileSync(join(dir, stale), "utf8")).toBe("left by a failed removal");
});

it.skipIf(process.platform !== "win32")("reports a Windows ACL deny-write home as not writable", () => {
	const dir = mkdtempSync(join(root, "denied-"));
	// The current user's SID names the account without USERDOMAIN, which a harness may not pass on.
	const whoami = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
	const sid = execFileSync(whoami, ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).trim().split(",")[1]?.replace(/"/g, "");
	const user = `*${sid}`;
	execFileSync("icacls", [dir, "/deny", `${user}:(W)`], { windowsHide: true });
	try {
		const result = workspaceCheck(dir);
		expect(result.status).toBe("fail");
		expect(result.detail.startsWith(`${dir} is not writable by this user — `)).toBe(true);
		expect(result.fix).toBe(fix);
	} finally {
		execFileSync("icacls", [dir, "/remove:d", user], { windowsHide: true });
	}
});

it.skipIf(process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0))("reports a mode 0555 home as not writable (skipped as root)", () => {
	const dir = mkdtempSync(join(root, "readonly-"));
	chmodSync(dir, 0o555);
	try {
		const result = workspaceCheck(dir);
		expect(result.status).toBe("fail");
		expect(result.detail.startsWith(`${dir} is not writable by this user — `)).toBe(true);
		expect(result.fix).toBe(fix);
	} finally { chmodSync(dir, 0o755); }
});

it("reports a file home and leaves its contents unchanged", () => {
	const file = join(root, "file");
	writeFileSync(file, "untouched");
	expect(workspaceCheck(file)).toEqual({ id: "workspace", label: "Home", status: "fail", detail: `${file} is a file, not a folder`, fix: "Choose a folder with --home or PRISMALENS_HOME.", required: true });
	expect(readFileSync(file, "utf8")).toBe("untouched");
});
