// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openHome } from "@prismalens/config";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { acquireWorkspaceLock, runDiagnostics, secretPath, type UpdateOwner } from "@prismalens/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	checkGit,
	checkInstalls,
	checkWebhookToken,
	checkWebhookUrl,
	doctorChecks,
	NODE_BELOW_FLOOR,
	nodeVersionProblem,
	summary,
} from "./doctor.js";

// A fake `pl` read through `exists` alone has no contents; installsCheck treats such a copy as foreign.
// The shim text names prismalens, as a real npm shim does (node_modules/prismalens).
const shims = new Map<string, string>();
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const readFileSync = ((path: string, ...rest: unknown[]) =>
		shims.get(path) ?? (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)) as typeof fs.readFileSync;
	return { ...fs, default: { ...fs, readFileSync }, readFileSync };
});
const SHIM = '#!/bin/sh\nexec node "$basedir/node_modules/prismalens/bin/pl.js" "$@"\n';
// cmd-shim v9.0.2's POSIX output for a bin with a node shebang.
const POSIX_NPM_SHIM = [
	"#!/bin/sh",
	"basedir=$(dirname \"$(echo \"$0\" | sed -e 's,\\\\,/,g')\")",
	'basedir_win="$basedir"',
	"",
	"case `uname -a` in",
	"  *CYGWIN*|*MINGW*|*MSYS*)",
	"    if command -v cygpath > /dev/null 2>&1; then",
	'      basedir_win=`cygpath -w "$basedir"`',
	"    fi",
	"  ;;",
	"  *WSL2*)",
	"    if command -v wslpath > /dev/null 2>&1; then",
	'      basedir_win="$(wslpath -w "$basedir" 2> /dev/null)"',
	'      if [ $? -ne 0 ] || [ -z "$basedir_win" ]; then',
	'        echo "Error: wslpath failed to convert path. WSL environment may be misconfigured." >&2',
	"        exit 1",
	"      fi",
	"    fi",
	"  ;;",
	"esac",
	"",
	'PROG_EXE="$basedir/node.exe"',
	'if ! [ -x "$PROG_EXE" ]; then',
	'  PROG_EXE="$basedir/node"',
	'  if ! [ -x "$PROG_EXE" ]; then',
	"    PROG_EXE=node",
	'    if ! [ -x "$PROG_EXE" ]; then',
	"      PROG_EXE=node.exe",
	"    fi",
	"  fi",
	"fi",
	"",
	'exec "$PROG_EXE"  "$basedir_win/node_modules/prismalens/dist/bin/prismalens.js" "$@"',
	"",
].join("\n");
afterEach(() => shims.clear());

describe("doctor — agents never decide the verdict (#907)", () => {
	it("passes with no agent anywhere", () => {
		const verdict = summary([
			{ name: "Node version", pass: true, detail: "24.0.0", hard: true },
		]);
		expect(verdict).toEqual({ level: "success", line: "All required checks passed." });
	});

	it("fails only on its own hard checks", () => {
		const verdict = summary([{ name: "Git", pass: false, detail: "git missing", hard: true }]);
		expect(verdict.level).toBe("error");
	});
});

describe("doctor — summary", () => {
	it("only the Node check failing returns error level and NODE_BELOW_FLOOR line", () => {
		const checks = [
			{ name: "Node version", pass: false, detail: "20.0.0", hard: true },
			{ name: "Git", pass: true, detail: "git 2.43.0", hard: true },
		];
		const verdict = summary(checks);
		expect(verdict).toEqual({ level: "error", line: NODE_BELOW_FLOOR });
		expect(verdict.line).toBe(
			"Node is below the supported version. pl up still starts, but it runs without the Node security fixes; upgrade Node.",
		);
	});

	it("Node plus one other hard failure reports the other count and appends NODE_BELOW_FLOOR", () => {
		const checks = [
			{ name: "Node version", pass: false, detail: "20.0.0", hard: true },
			{ name: "Git", pass: false, detail: "git missing", hard: true },
		];
		const verdict = summary(checks);
		expect(verdict).toEqual({
			level: "error",
			line: `1 required check(s) failed. Fix the above before running \`pl up\`. ${NODE_BELOW_FLOOR}`,
		});
	});

	it("one non-Node hard failure reports the failure count without NODE_BELOW_FLOOR", () => {
		const checks = [
			{ name: "Node version", pass: true, detail: "24.22.1", hard: true },
			{ name: "Git", pass: false, detail: "git missing", hard: true },
		];
		const verdict = summary(checks);
		expect(verdict).toEqual({
			level: "error",
			line: "1 required check(s) failed. Fix the above before running `pl up`.",
		});
	});

	it("a failing non-hard check only returns success line", () => {
		const checks = [
			{ name: "Node version", pass: true, detail: "24.22.1", hard: true },
			{ name: "PATH", pass: false, detail: "empty", hard: false },
		];
		const verdict = summary(checks);
		expect(verdict).toEqual({
			level: "success",
			line: "All required checks passed.",
		});
	});
});

describe("doctor — webhook token", () => {
	let tempDir: string;
	const originalWorkspace = process.env.PRISMALENS_HOME;

	beforeEach(() => {
		tempDir = join(
			os.tmpdir(),
			`pl-doctor-token-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		mkdirSync(tempDir, { recursive: true });
		process.env.PRISMALENS_HOME = tempDir;
	});

	afterEach(() => {
		if (originalWorkspace === undefined) {
			delete process.env.PRISMALENS_HOME;
		} else {
			process.env.PRISMALENS_HOME = originalWorkspace;
		}
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("reports webhook token file path and whether it exists without exposing the secret", () => {
		const expectedFile = secretPath(tempDir, "PRISMALENS_WEBHOOK_SECRET");

		// Before creation: does not exist, hard is false
		const checkBefore = checkWebhookToken();
		expect(checkBefore.name).toBe("Webhook token");
		expect(checkBefore.hard).toBe(false);
		expect(checkBefore.detail).toBe(
			`${expectedFile} (does not exist yet). It is created the first time an alert source is set up.`,
		);

		// After creation: exists, hard is false, does NOT print the secret
		const secretValue = "super_secret_webhook_token_value_42";
		openHome(tempDir);
		mkdirSync(join(tempDir, "secrets"), { recursive: true });
		writeFileSync(expectedFile, secretValue);

		const checkAfter = checkWebhookToken();
		expect(checkAfter.name).toBe("Webhook token");
		expect(checkAfter.hard).toBe(false);
		expect(checkAfter.detail).toBe(`${expectedFile} (exists)`);
		expect(checkAfter.detail).not.toContain(secretValue);
	});
});

describe("doctor — webhook URL", () => {
	it("loopback bind: localhost URL and only this machine", () => {
		const c = checkWebhookUrl("127.0.0.1", "6473", "http");
		expect(c.name).toBe("Webhook URL");
		expect(c.detail).toContain(
			"http://127.0.0.1:6473/api/webhooks/prometheus",
		);
		expect(c.detail).toContain("only this machine can reach it");
		expect(c.detail).toMatch(/LAN or tailnet address/);
	});
	it("wildcard bind: a LAN/tailnet placeholder, reachable", () => {
		const c = checkWebhookUrl("0.0.0.0", "6473", "http");
		expect(c.detail).toContain("<this machine's LAN or tailnet address>:6473");
		expect(c.detail).toContain("other machines can reach it");
	});
	it("named host: that host's URL", () => {
		const c = checkWebhookUrl("192.168.1.5", "6473", "https");
		expect(c.detail).toContain(
			"https://192.168.1.5:6473/api/webhooks/prometheus",
		);
	});
});

describe("doctor — WSL Windows install hint", () => {
	it("lists the generated npm shim on the WSL PATH with the Windows install hint", () => {
		const dir = "/mnt/c/Users/x/AppData/Roaming/npm";
		const shim = `${dir}/pl`;
		shims.set(shim, POSIX_NPM_SHIM);
		const check = checkInstalls(
			dir,
			"linux",
			{ WSL_DISTRO_NAME: "Ubuntu" },
			(p) => p === shim,
		);
		expect(check.detail).toBe(
			"pl on PATH: /mnt/c/Users/x/AppData/Roaming/npm/pl (npm, version unknown). " +
				"/mnt/c/Users/x/AppData/Roaming/npm/pl is the Windows install; it can't run inside WSL. Install PrismaLens inside this distro.",
		);
		expect(check.pass).toBe(false);
	});

	it("reads a Windows PATH by Windows rules whatever the host (#776 review)", () => {
		shims.set("C:\\npm\\pl.cmd", SHIM);
		const check = checkInstalls(
			"C:\\npm;D:\\bin",
			"win32",
			{},
			(p) => p === "C:\\npm\\pl.cmd",
		);
		expect(check.detail).toContain("C:\\npm\\pl.cmd");
	});

	it("omits the hint when not running in WSL", () => {
		shims.set("/mnt/c/Users/sumit/AppData/Roaming/npm/pl", SHIM);
		const check = checkInstalls(
			"/mnt/c/Users/sumit/AppData/Roaming/npm",
			"linux",
			{},
			(p) => p === "/mnt/c/Users/sumit/AppData/Roaming/npm/pl",
		);
		expect(check.detail).not.toContain("is the Windows install");
	});
});

describe("doctor — checkGit (#673, T19, T19b, T19c)", () => {
	it("T19: helper lines and the '(for this shell)' label", () => {
		const mockRun = vi.fn((args: string[]) => {
			if (args.includes("--version")) {
				return { status: 0, stdout: "git version 2.43.0\n" };
			}
			if (args.includes("--get-regexp")) {
				return {
					status: 0,
					stdout: "credential.https://github.com.helper !/usr/bin/gh auth git-credential\ncredential.helper cache\n",
				};
			}
			return { status: 0, stdout: "" };
		});

		const checks = checkGit(mockRun, null);
		expect(checks).toHaveLength(1);
		expect(checks[0].pass).toBe(true);
		expect(checks[0].name).toBe("Git");
		expect(checks[0].detail).toContain("git 2.43.0 (for this shell);");
		expect(checks[0].detail).toContain("credential helpers:");
		expect(checks[0].detail).toContain("github.com: !/usr/bin/gh auth git-credential");
		expect(checks[0].detail).toContain("all hosts: cache");
	});

	it("T19b: git missing fails", () => {
		const mockRun = vi.fn((args: string[]) => {
			if (args.includes("--version")) {
				return { status: 1, stdout: "", error: new Error("ENOENT") };
			}
			return { status: 1, stdout: "" };
		});

		const checks = checkGit(mockRun, null);
		expect(checks).toHaveLength(1);
		expect(checks[0].pass).toBe(false);
		expect(checks[0].hard).toBe(true);
		expect(checks[0].name).toBe("Git");
		expect(checks[0].detail).toMatch(/git missing/);
	});

	it("T19c: service line when installedService() is set", () => {
		const mockRun = vi.fn((args: string[]) => {
			if (args.includes("--version")) {
				return { status: 0, stdout: "git version 2.43.0\n" };
			}
			return { status: 1, stdout: "" };
		});
		const fakeService = { port: 6473, workspace: "/data" } as any;

		const checks = checkGit(mockRun, fakeService);
		expect(checks).toHaveLength(2);
		expect(checks[0].name).toBe("Git");
		expect(checks[0].detail).toContain("git 2.43.0 (for this shell); no credential helper");
		expect(checks[1].name).toBe("Git in the background service");
		expect(checks[1].pass).toBe(true);
		expect(checks[1].detail).toContain(
			"The background service runs with its own environment; helpers that need a desktop keyring or an SSH agent may not work there.",
		);
	});
});


describe("doctor — Node patch floor per line (#998)", () => {
	it.each(["24.22.1", "24.23.0", "26.12.1", "26.13.0", "27.0.0"])("accepts %s", (v) => {
		expect(nodeVersionProblem(v)).toBeNull();
	});

	it.each(["24.22.0", "24.0.0", "26.12.0", "25.9.0", "22.23.4", "20.0.0"])("refuses %s", (v) => {
		expect(nodeVersionProblem(v)).toEqual(expect.any(String));
	});
});

describe("doctor — the same machine checks as About's diagnostics (#936)", () => {
	it("prints what runDiagnostics returns, then only its own bind checks", () => {
		const git = () => ({ status: 0, stdout: "git version 2.43.0" });
		const shared = runDiagnostics({
			workspaceDir: process.env.PRISMALENS_HOME ?? os.tmpdir(),
			version: "0.0.0",
			git,
			runVersion: () => null,
			gitScope: "this shell",
		});
		const names = doctorChecks(git).map((c) => c.name);
		expect(names.slice(0, shared.length).map((n) => n.replace(/^PrismaLens \S+/, "PrismaLens"))).toEqual(
			shared.map((c) => c.label.replace(/^PrismaLens \S+/, "PrismaLens")),
		);
		expect(names.slice(shared.length)).toEqual(["Port/host", "Webhook URL"]);
	});

	it("shows the Home check with the folder as detail when PRISMALENS_HOME is writable, and with the fix appended when it is a file", () => {
		const git = () => ({ status: 0, stdout: "git version 2.43.0" });
		const original = process.env.PRISMALENS_HOME;
		const root = mkdtempSync(join(os.tmpdir(), "pl-doctor-home-"));
		const homeFolder = join(root, "home");
		const homeFile = join(root, "home-file");
		mkdirSync(homeFolder);
		writeFileSync(homeFile, "not a folder");
		try {
			process.env.PRISMALENS_HOME = homeFolder;
			const onFolder = doctorChecks(git).find((c) => c.name === "Home");
			process.env.PRISMALENS_HOME = homeFile;
			const onFile = () => doctorChecks(git);
			expect(onFolder).toEqual({ name: "Home", pass: true, detail: homeFolder, hard: true });
			expect(onFile).toThrow(`${homeFile} is a file, not a folder; choose a folder with --home or PRISMALENS_HOME. Nothing was changed.`);
		} finally {
			if (original === undefined) {
				delete process.env.PRISMALENS_HOME;
			} else {
				process.env.PRISMALENS_HOME = original;
			}
			rmSync(root, { recursive: true, force: true });
		}
	});
});


describe("doctor with competing installs", () => {
 const managerCommands = {
  homebrew: {
   stable: "brew upgrade --cask prismalens-app",
   nightly: "brew install --cask prismalens/tap/prismalens-app@nightly",
  },
  scoop: {
   stable: "scoop update prismalens-app",
   nightly: "if ((scoop list '^prismalens-app-nightly$').Name -contains 'prismalens-app-nightly') { scoop update prismalens-app-nightly } else { scoop install prismalens/prismalens-app-nightly }",
  },
 } as const;

	it.each(([
		["npm", "native-nsis", "npm", "Windows desktop installer"],
		["native-nsis", "npm", "Windows desktop installer", "npm"],
		["npm", "native-dmg", "npm", "macOS disk image"],
		["native-dmg", "npm", "macOS disk image", "npm"],
		["npm", "native-deb", "npm", "Linux Debian package"],
		["native-deb", "npm", "Linux Debian package", "npm"],
		["installer", "portable", "the install script", "portable ZIP"],
		["portable", "installer", "portable ZIP", "the install script"],
		["homebrew", "scoop", "Homebrew", "Scoop"],
		["scoop", "homebrew", "Scoop", "Homebrew"],
	] as const).flatMap(([first, second, active, current]) =>
		(["stable", "nightly"] as const).map((channel) => [first, second, channel, active, current] as const),
	))("names %s holding the workspace when run from %s on %s", (first, second, releaseChannel, active, current) => {
		const workspaceDir = mkdtempSync(join(os.tmpdir(), "pl-doctor-mix-"));
		const npmDir = join(workspaceDir, "npm");
		mkdirSync(npmDir);
		const pl = join(npmDir, process.platform === "win32" ? "pl.cmd" : "pl");
		writeFileSync(pl, "npm shim");
		const release = acquireWorkspaceLock(workspaceDir, { port: 6473, installOwner: first });
		try {
			const env = second === "npm"
				? { PRISMALENS_INSTALL: "npm" }
				: second === "installer"
					? { PRISMALENS_INSTALL: "standalone" }
					: { PRISMALENS_RUN_MODE: "electron", PRISMALENS_APP_OWNER: second };
			const result = runDiagnostics({
				version: "1.0.0",
				workspaceDir,
				gitScope: "this shell",
				git: () => ({ status: 0, stdout: "/git" }),
				runVersion: (path) => path === pl ? "1.0.0" : null,
				service: null,
				env: { ...env, PATH: npmDir, PRISMALENS_UPDATE_CHANNEL: releaseChannel },
			}).find((row) => row.id === "installs");
			expect(result?.label).toBe(`PrismaLens 1.0.0 (${current})`);
			const command = second === "homebrew" || second === "scoop" ? managerCommands[second][releaseChannel] : undefined;
   expect(result?.detail).toBe(`pl on PATH: ${pl} (npm, 1.0.0). Workspace running from ${active}. This copy follows ${releaseChannel}.${command ? ` Update with ${command}.` : ""}`);
		} finally {
			release();
			rmSync(workspaceDir, { recursive: true, force: true });
		}
	});
});

describe("required git (#1486)", () => {
	it("gives the git download address when required git is missing", () => {
		const [git] = checkGit(() => ({ status: null, stdout: "", error: new Error("ENOENT") }), null);
		expect(git).toMatchObject({ name: "Git", pass: false, hard: true });
		expect(git?.detail).toContain("https://git-scm.com/downloads");
	});
});
