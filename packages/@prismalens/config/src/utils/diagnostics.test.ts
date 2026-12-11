// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DiagnosticGitRun,
	runDiagnostics,
	serviceCheck,
	WINDOWS_START_AT_LOGIN,
} from "./diagnostics.js";
import { secretPath } from "./secrets.js";

// Every test's temp folder sits under a run root named prismalens-test-*, so a real file there is
// ours by its path alone. A foreign `pl` needs a path that does not name prismalens: its script is served here.
const scripts = vi.hoisted(() => new Map<string, string>());
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const readFileSync = ((path: string, ...rest: unknown[]) =>
		scripts.get(path) ?? (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)) as typeof fs.readFileSync;
	return { ...fs, default: { ...fs, readFileSync }, readFileSync };
});

let workspace: string;
beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "pl-diag-"));
});
afterEach(() => rmSync(workspace, { recursive: true, force: true }));

const gitOk: DiagnosticGitRun = (args) =>
	args[0] === "--version" ? { status: 0, stdout: "git version 2.47.0\n" } : { status: 1, stdout: "" };

function run(over: Partial<Parameters<typeof runDiagnostics>[0]> = {}) {
	return Object.fromEntries(
		runDiagnostics({
			workspaceDir: workspace,
			version: "0.6.0",
			git: gitOk,
			runVersion: () => "0.6.0",
			gitScope: "this shell",
			env: { PATH: ["/usr/bin", "/bin", "/a", "/b"].join(":") },
			platform: "linux",
			channel: "installer",
			service: null,
			exists: () => false,
			nodeVersion: "24.22.1",
			...over,
		}).map((c) => [c.id, c]),
	);
}

describe("runDiagnostics (#936: one set of checks for About and pl doctor)", () => {
	it("runs the machine checks and marks which ones stop pl up", () => {
		const c = run();
		expect(c.node).toMatchObject({ status: "ok", required: true, detail: "24.22.1 (patched)" });
		expect(c.workspace).toMatchObject({ status: "ok", detail: workspace, required: true });
		expect(c.path.detail).toBe("4 entries, starting /usr/bin, /bin, /a, …");
		expect(c.installs).toMatchObject({ label: "PrismaLens 0.6.0 (the install script)", detail: "this one (0.6.0) is not on PATH. This copy follows stable." });
		expect(c.git).toMatchObject({ status: "ok", required: true, detail: "git 2.47.0 (for this shell); no credential helper" });
		expect(c["git-service"]).toBeUndefined();
		expect(c["webhook-token"]).toMatchObject({ status: "warn", required: false });
		expect(c.service.detail).toContain("not installed");
	});

	it("fails an unpatched Node, a missing git and an unwritable workspace", () => {
		writeFileSync(join(workspace, "file"), "x");
		const c = run({
			nodeVersion: "22.1.0",
			git: () => ({ status: null, stdout: "", error: new Error("ENOENT") }),
			workspaceDir: join(workspace, "file", "below"),
			env: {},
		});
		expect(c.node).toMatchObject({ status: "fail" });
		expect(c.git).toMatchObject({ status: "fail", required: true });
		expect(c.git.detail).toMatch(/git missing/);
		expect(c.path).toMatchObject({ status: "warn" });
		expect(c.workspace.status).toBe("fail");
	});

	it("names the credential helpers and the service's own git", () => {
		const c = run({
			git: (args) =>
				args[0] === "--version"
					? { status: 0, stdout: "git version 2.47.0" }
					: { status: 0, stdout: "credential.helper store\ncredential.https://github.com.helper manager\n" },
			service: { unitPath: "/u", workspace, port: 6473 },
		});
		expect(c.git.detail).toContain("credential helpers: all hosts: store; github.com: manager");
		expect(c["git-service"]).toMatchObject({ status: "ok", required: false });
		expect(c.service.detail).toContain("installed on port 6473");
	});

	// Real files, since a `pl` counts as ours only by its path or the first bytes of its script.
	const plOnPath = (dirs: Record<string, string>) => {
		const names = process.platform === "win32" ? "pl.cmd" : "pl";
		const files = Object.entries(dirs).map(([dir, script]) => {
			mkdirSync(join(workspace, dir));
			writeFileSync(join(workspace, dir, names), script);
			return join(workspace, dir, names);
		});
		return {
			files,
			over: {
				platform: process.platform,
				env: { PATH: Object.keys(dirs).map((d) => join(workspace, d)).join(delimiter) },
				exists: (p: string) => files.includes(p),
			},
		};
	};

	it("warns about two copies on PATH and finds the webhook token once it exists", () => {
		mkdirSync(join(workspace, "secrets"));
		writeFileSync(secretPath(workspace, "PRISMALENS_WEBHOOK_SECRET"), "x");
		const { files, over } = plOnPath({ a: "exec prismalens-runtime\n", b: "exec prismalens-runtime\n" });
		const c = run(over);
		expect(c.installs.status).toBe("warn");
		expect(c.installs.detail).toBe(`pl on PATH: ${files[0]} (npm, 0.6.0). Other copies: ${files[1]} (npm, 0.6.0). Older copies may stop after a workspace migration. This copy follows stable.`);
		expect(c["webhook-token"].status).toBe("ok");
		expect(c["webhook-token"].detail).toBe(`${join(workspace, "secrets", "webhook.secret")} (exists)`);
	});

	it("leaves a foreign pl on PATH out of the copies and never asks its version", () => {
		scripts.set("/opt/foreign-tools/bin/pl", "#!/bin/sh\necho property list tool\n");
		scripts.set("/opt/ours/bin/pl", "#!/bin/sh\nexec prismalens-runtime\n");
		const asked: string[] = [];
		const c = run({
			platform: "linux",
			env: { PATH: "/opt/foreign-tools/bin:/opt/ours/bin" },
			exists: (p) => scripts.has(p),
			runVersion: (p) => (asked.push(p), "0.6.0"),
		});
		scripts.clear();
		expect(c.installs.status).toBe("ok");
		expect(c.installs.detail).toBe("pl on PATH: /opt/ours/bin/pl (npm, 0.6.0). This copy follows stable.");
		expect(asked).toEqual(["/opt/ours/bin/pl"]);
	});
});

describe("serviceCheck with null service", () => {
	it("win32 detail is exactly not installed and directs to desktop app tray menu without pl service install", () => {
		const check = serviceCheck(null, workspace, "win32");
		expect(check.detail).toBe(
			`not installed. ${WINDOWS_START_AT_LOGIN}`,
		);
		expect(check.detail).toBe(
			"not installed. On Windows, turn on Start at login in the desktop app's tray menu.",
		);
		expect(check.detail).not.toContain("pl service install");
	});

	it.each(["linux", "darwin"] as const)(
		"%s detail is exactly not installed (pl service install runs PrismaLens in the background)",
		(platform) => {
			const check = serviceCheck(null, workspace, platform);
			expect(check.detail).toBe(
				"not installed (pl service install runs PrismaLens in the background)",
			);
		},
	);
});
