// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it("prints the choice line once after ready only for a terminal on HTTP with an unset choice", async () => {
	const workspace = process.env.PRISMALENS_HOME;
	if (!workspace) throw new Error("Test workspace is missing");
	const api = join(workspace, "..", "packaged-api");
	const publicDir = join(api, "public");
	mkdirSync(publicDir, { recursive: true });
	writeFileSync(join(api, "package.json"), JSON.stringify({ main: "main.mjs" }));
	writeFileSync(join(api, "main.mjs"), "export const startup = Promise.resolve();\n");
	writeFileSync(join(publicDir, "index.html"), "<!doctype html>");

	vi.stubEnv("NODE_ENV", process.env.NODE_ENV);
	vi.stubEnv("PRISMALENS_PORT", process.env.PRISMALENS_PORT);
	vi.stubEnv("PRISMALENS_HOST", "127.0.0.1");
	vi.stubEnv("PRISMALENS_STATIC_DIR", publicDir);
	vi.stubEnv("PRISMALENS_LOG_CONSOLE", "quiet");
	vi.stubEnv("PRISMALENS_NOTICE_TTY", undefined);
	const stdout = vi.spyOn(process, "stdout", "get");
	const terminalOutput = process.stdout;
	const cases = [
		{ tty: true, protocol: "http", telemetry: "unset" },
		{ tty: false, protocol: "http", telemetry: "unset" },
		{ tty: true, protocol: "https", telemetry: "unset" },
		{ tty: true, protocol: "http", telemetry: "on" },
		{ tty: true, protocol: "http", telemetry: "off" },
		{ tty: true, protocol: "http", telemetry: null },
		{ tty: false, protocol: "http", telemetry: "notice" },
	];
	const output: string[][] = [];
	for (const { tty, protocol, telemetry } of cases) {
		stdout.mockReturnValue(Object.create(terminalOutput, { isTTY: { value: tty } }));
		vi.stubEnv("PRISMALENS_PROTOCOL", protocol);
		vi.stubGlobal("fetch", async () => Response.json({ telemetry }));
		terminal.lines.length = 0;
		await runCommand(up, { rawArgs: ["--port", "6473", "--no-open"] });
		output.push(
			terminal.lines.filter((line) => line.includes("is ready at") || line.includes("https://docs.prismalens.io/trust#usage-telemetry")),
		);
	}
	const readyHttp = "PrismaLens is ready at http://127.0.0.1:6473";
	expect.soft(output).toEqual([
		[readyHttp, "Usage counts are off until you choose: the row on the Inbox, or Settings \u2192 Usage data. https://docs.prismalens.io/trust#usage-telemetry"],
		[readyHttp],
		["PrismaLens is ready at https://127.0.0.1:6473"],
		[readyHttp],
		[readyHttp],
		[readyHttp],
		[readyHttp],
	]);
	expect(process.env.PRISMALENS_NOTICE_TTY).toBeUndefined();
});
