// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localDefault } from "../../runtime/dist/src/agents/engine/run/local-default.js";
import { packedEnv, stackEnv, stackFor, workerCount } from "./stacks";

describe("stackFor", () => {
	it("refuses a workspace inside ~/.prismalens", () => {
		const root = join(homedir(), ".prismalens", "e2e-root");
		expect(() => stackFor(root, 0, 3000, 3001)).toThrow(/e2e refuses to run/);
	});

	it("refuses a workspace that IS ~/.prismalens itself", () => {
		const root = join(homedir(), ".prismalens");
		expect(() => stackFor(root, 0, 3000, 3001)).toThrow(/e2e refuses to run/);
	});

	it("allows a workspace outside ~/.prismalens, even one that shares its prefix", () => {
		const root = join(homedir(), ".prismalens-e2e-tmp");
		expect(() => stackFor(root, 0, 3000, 3001)).not.toThrow();
	});

	it("allocates one interleaved port pair per worker index, never colliding", () => {
		const root = "/tmp/prismalens-e2e-test-root";
		const stacks = Array.from({ length: 4 }, (_, i) =>
			stackFor(root, i, 3000, 3001),
		);
		expect(stacks.map((s) => s.frontendPort)).toEqual([
			"3000",
			"3002",
			"3004",
			"3006",
		]);
		expect(stacks.map((s) => s.apiPort)).toEqual([
			"3001",
			"3003",
			"3005",
			"3007",
		]);
		// No port is ever shared between a frontend and an API across workers.
		const allPorts = stacks.flatMap((s) => [s.frontendPort, s.apiPort]);
		expect(new Set(allPorts).size).toBe(allPorts.length);
	});

	it("gives each worker's stack its own workspace directory", () => {
		const root = "/tmp/prismalens-e2e-test-root";
		const stacks = Array.from({ length: 3 }, (_, i) =>
			stackFor(root, i, 3000, 3001),
		);
		expect(new Set(stacks.map((s) => s.workspaceDir)).size).toBe(3);
	});
});

describe("stackEnv", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "stack-env-"));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	function claudeMode(folder: string, defaultMode: string) {
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "settings.json"),
			JSON.stringify({ permissions: { defaultMode } }),
		);
	}
	// No managed folder, so a policy on this machine can't answer either.
	const levelIn = (env: NodeJS.ProcessEnv) =>
		localDefault("claude-code", env, { claudeManagedDir: null }).permission
			?.level;

	it.each([
		["the home folder", (home: string) => ({ HOME: home })],
		[
			"an exported CLAUDE_CONFIG_DIR",
			(home: string) => ({
				HOME: home,
				CLAUDE_CONFIG_DIR: join(home, ".claude"),
			}),
		],
	])(
		"keeps a developer's Claude permission mode from %s out of the server",
		(_, envOf) => {
			const home = join(root, "developer");
			claudeMode(join(home, ".claude"), "auto");
			const inherited = envOf(home);
			expect(levelIn(inherited)).toBe("auto");

			const env = stackEnv(stackFor(root, 0, 3000, 3001), "tools", inherited);
			expect(env.HOME).toBe(home);
			expect(levelIn(env)).toBeUndefined();
		},
	);

	it("gives the server the Claude settings a test puts in its own stack, and no other stack's", () => {
		const [first, second] = [0, 1].map((i) =>
			stackEnv(stackFor(root, i, 3000, 3001), "tools", {}),
		);
		// The folder the fake `claude` signs in to when a test names none.
		expect(first.CLAUDE_CONFIG_DIR).toBe(
			join(root, "stack-0", "fake-agent-state", "external", ".claude"),
		);
		claudeMode(first.CLAUDE_CONFIG_DIR, "acceptEdits");
		expect(levelIn(first)).toBe("auto-edits");
		expect(levelIn(second)).toBeUndefined();
	});
});

describe("packedEnv", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "packed-env-"));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	function write(folder: string, file: string, text: string) {
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, file), text);
	}
	const claude = (mode: string) =>
		JSON.stringify({ permissions: { defaultMode: mode } });
	const levels = (env: NodeJS.ProcessEnv) =>
		(["claude-code", "codex"] as const).map(
			(id) =>
				localDefault(id, env, { claudeManagedDir: null }).permission?.level,
		);

	it.each([
		["the home folder", () => ({})],
		[
			"exported folders",
			(home: string) => ({
				CLAUDE_CONFIG_DIR: join(home, ".claude"),
				CODEX_HOME: join(home, ".codex"),
			}),
		],
	])(
		"keeps a developer's Claude and Codex permissions from %s out of the server",
		(_, exported) => {
			const home = join(root, "developer");
			write(join(home, ".claude"), "settings.json", claude("auto"));
			write(
				join(home, ".codex"),
				"config.toml",
				'sandbox_mode = "workspace-write"\n',
			);
			const inherited = { HOME: home, ...exported(home) };
			expect(levels(inherited)).toEqual(["auto", "auto-edits"]);

			const env = packedEnv(join(root, "prefix"), "3100", inherited);
			expect(env.HOME).toBe(home);
			expect(levels(env)).toEqual([undefined, undefined]);
		},
	);

	it("keeps the server's port, sim and agent folders in the install prefix, where a test's settings reach it", () => {
		const prefix = join(root, "prefix");
		const env = packedEnv(prefix, "3177", {});
		expect(env).toEqual({
			CLAUDE_CONFIG_DIR: join(prefix, "agent-config", "claude"),
			CODEX_HOME: join(prefix, "agent-config", "codex"),
			PL_UP_PORT: "3177",
			PL_UP_PREFIX: prefix,
			PRISMALENS_SIM_DIR: join(prefix, "sim"),
		});
		write(
			join(prefix, "agent-config", "claude"),
			"settings.json",
			claude("acceptEdits"),
		);
		write(
			join(prefix, "agent-config", "codex"),
			"config.toml",
			'sandbox_mode = "read-only"\n',
		);
		expect(levels(env)).toEqual(["auto-edits", "supervised"]);
	});
});

describe("workerCount", () => {
	it("reads an explicit --workers=N off argv", () => {
		expect(workerCount(["--workers=2"], false)).toBe(2);
	});

	it("reads a -j N pair off argv", () => {
		expect(workerCount(["-j", "3"], false)).toBe(3);
	});

	it("reads a percentage and floors it against availableParallelism", () => {
		const n = workerCount(["--workers=50%"], false);
		expect(n).toBeGreaterThanOrEqual(1);
		expect(Number.isInteger(n)).toBe(true);
	});

	it("falls back to the CPU count in CI with no explicit value", () => {
		const n = workerCount([], true);
		expect(n).toBeGreaterThanOrEqual(1);
	});

	it("falls back to at most 2 outside CI with no explicit value", () => {
		const n = workerCount([], false);
		expect(n).toBeLessThanOrEqual(2);
		expect(n).toBeGreaterThanOrEqual(1);
	});

	it("ignores a non-numeric, non-percentage value and falls back", () => {
		const n = workerCount(["--workers=bogus"], false);
		expect(n).toBeGreaterThanOrEqual(1);
	});
});
