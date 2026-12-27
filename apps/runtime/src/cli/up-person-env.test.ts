// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareRunEnv } from "../agents/engine/index.js";
import { runCommand } from "citty";
import { afterEach, expect, it, vi } from "vitest";
import up from "./up.js";

const terminal = vi.hoisted(() => {
	const lines: string[] = [];
	const record = (line: string) => { lines.push(line); };
	return { lines, log: { info: record, success: record, warn: record } };
});

vi.mock("consola", () => ({ default: terminal.log, consola: terminal.log }));

// The repo does not ship the API beside the CLI as the packed app does.
vi.mock("node:module", async (importOriginal) => {
	const original = await importOriginal<typeof import("node:module")>();
	return {
		...original,
		createRequire(url: string | URL) {
			const require = original.createRequire(url);
			if (/[/\\]up\.[jt]s$/.test(String(url))) {
				const resolve = require.resolve;
				require.resolve = Object.assign(
					(id: string) => id === "@prismalens/api/package.json"
						? join(process.env.PRISMALENS_HOME ?? "", "..", "packaged-api", "package.json")
						: resolve(id),
					{ paths: resolve.paths },
				);
			}
			return require;
		},
	};
});
vi.mock("../host/config/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../host/config/index.js")>()),
	listHarnessStatus: () => [],
	serviceOwnsWorkspace: () => false,
	setSecretNotice: () => {},
}));
vi.mock("../host/auth/index.js", () => ({
	createStartupLinkInWorkspace: async () => ({ token: "fake-startup-token" }),
	buildPairingUrl: (base: string) => base + "/pair#fake-startup-token",
	onDevicePaired: () => {},
}));
vi.mock("./up-console.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./up-console.js")>()),
	portFree: async () => true,
	waitForPort: async () => true,
	watchPairings: () => {},
}));
vi.mock("./update-notice.js", () => ({ updateNotice: () => ({ line: null }) }));
vi.mock("./upgrade-trial.js", () => ({ completePendingRestore: () => false }));
vi.mock("../version.js", () => ({ cliVersion: () => "0.5.11" }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it.each([
	{ person: undefined, label: "no NODE_ENV when the person set none" },
	{ person: "test", label: "the person's own NODE_ENV" },
])("an agent's env after `pl up` holds $label", async ({ person }) => {
	const workspace = process.env.PRISMALENS_HOME;
	if (!workspace) throw new Error("Test workspace is missing");
	const api = join(workspace, "..", "packaged-api");
	const publicDir = join(api, "public");
	mkdirSync(publicDir, { recursive: true });
	writeFileSync(join(api, "package.json"), JSON.stringify({ main: "main.mjs" }));
	writeFileSync(join(api, "main.mjs"), "export const startup = Promise.resolve();\n");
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

	const { env } = prepareRunEnv({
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
	} as unknown as Parameters<typeof prepareRunEnv>[0]);
	expect(env.NODE_ENV).toBe(person);
});
