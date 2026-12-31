// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "citty";
import { afterEach, expect, it, vi } from "vitest";
import { prepareRunEnv } from "../src/agents/engine/index.js";
import { gitEnv } from "../src/agents/harness/git-env.js";
import { shellEnv } from "../src/transport/terminal/pty.js";
import up from "../src/cli/up.js";

vi.setConfig({ testTimeout: 30_000 });

const log = vi.hoisted(() => ({ info: () => {}, success: () => {}, warn: () => {} }));
vi.mock("consola", () => ({ default: log, consola: log }));

// The repo does not ship the web app beside the CLI as the packed app does.
vi.mock("../src/cli/package-root.js", () => ({
	packageRoot: () =>
		join(process.env.PRISMALENS_HOME ?? "", "..", "packaged-api"),
}));
vi.mock("../src/host/config/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/host/config/index.js")>()),
	listHarnessStatus: () => [],
	serviceOwnsWorkspace: () => false,
	setSecretNotice: () => {},
}));
vi.mock("../src/host/auth/index.js", () => ({
	createStartupLinkInWorkspace: async () => ({ token: "fake-startup-token" }),
	buildPairingUrl: (base: string) => base + "/pair#fake-startup-token",
	onDevicePaired: () => {},
}));
vi.mock("../src/cli/up-console.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/cli/up-console.js")>()),
	portFree: async () => true,
	waitForPort: async () => true,
	watchPairings: () => {},
}));
vi.mock("../src/cli/update-notice.js", () => ({ updateNotice: () => ({ line: null }) }));
vi.mock("../src/cli/version.js", () => ({ cliVersion: () => "0.5.11" }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it.each([
	{ person: undefined, label: "no NODE_ENV when the person set none" },
	{ person: "test", label: "the person's own NODE_ENV" },
])("an agent, a terminal and git get $label after `pl up`", async ({ person }) => {
	const workspace = process.env.PRISMALENS_HOME;
	if (!workspace) throw new Error("Test workspace is missing");
	const api = join(workspace, "..", "packaged-api");
	const publicDir = join(api, "public");
	const boot = join(api, "dist", "src", "bootstrap");
	mkdirSync(publicDir, { recursive: true });
	mkdirSync(boot, { recursive: true });
	writeFileSync(join(api, "package.json"), JSON.stringify({ type: "module" }));
	writeFileSync(join(boot, "main.js"), "export const startup = Promise.resolve();\n");
	writeFileSync(join(publicDir, "index.html"), "<!doctype html>");
	vi.stubEnv("NODE_ENV", person);
	vi.stubEnv("PRISMALENS_ENV_BEFORE", undefined);
	vi.stubEnv("PRISMALENS_PORT", undefined);
	vi.stubEnv("PRISMALENS_HOST", "127.0.0.1");
	vi.stubEnv("PRISMALENS_STATIC_DIR", publicDir);
	vi.stubEnv("PRISMALENS_LOG_CONSOLE", "quiet");
	vi.stubGlobal("fetch", async () => Response.json({ telemetry: "on" }));

	await runCommand(up, { rawArgs: ["--port", "6473", "--no-open"] });
	// The app itself still runs as production.
	expect(process.env.NODE_ENV).toBe("production");

	const agent = prepareRunEnv({
		harness: "claude-code",
		cwd: workspace,
		runDir: join(workspace, "run"),
		launch: {
			command: "agent",
			args: [],
			env: {},
			shipped: false,
			source: "own",
			version: null,
			adapter: null,
		},
	} as unknown as Parameters<typeof prepareRunEnv>[0]).env;
	expect({
		agent: agent.NODE_ENV,
		terminal: shellEnv().NODE_ENV,
		git: gitEnv({ source: "machine" }).NODE_ENV,
	}).toEqual({ agent: person, terminal: person, git: person });
});
