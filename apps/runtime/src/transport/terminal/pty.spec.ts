// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setOwnEnv } from "@prismalens/agent-host";
import { describe, expect, it } from "vitest";
import { scriptArgs, shellEnv, unpackedPath } from "./pty.js";

const win = (...parts: string[]) => parts.join("\\");

describe("unpackedPath", () => {
	it("points into the desktop archive's unpacked copy, on either separator", () => {
		expect(unpackedPath(win("C:", "app", "prismalens.asar", "prismalens", "x.js"))).toBe(
			win("C:", "app", "prismalens.asar.unpacked", "prismalens", "x.js"),
		);
		expect(unpackedPath("/app/prismalens.asar/prismalens/x.js")).toBe(
			"/app/prismalens.asar.unpacked/prismalens/x.js",
		);
		expect(unpackedPath("/usr/lib/node_modules/prismalens/x.js")).toBeNull();
	});
});

describe("scriptArgs", () => {
	it.each([
		["win32", "pwsh.exe", ["-NoLogo"], "pnpm dev", ["-NoLogo", "-Command", "pnpm dev\nexit $LASTEXITCODE"]],
		["win32", "pwsh.exe", ["-NoLogo"], "pnpm dev # shop", ["-NoLogo", "-Command", "pnpm dev # shop\nexit $LASTEXITCODE"]],
		["linux", "/bin/bash", ["-l"], "pnpm dev", ["-l", "-i", "-c", "pnpm dev"]],
		["linux", "/bin/sh", ["-l"], "pnpm dev", ["-l", "-c", "pnpm dev"]],
	] as const)("on %s gives %s %j the script %j as all it does", (platform, file, args, command, all) => {
		expect(scriptArgs({ file, args: [...args] }, command, platform)).toEqual(all);
	});
});

describe("shellEnv", () => {
	it("passes the user's environment minus PrismaLens's own secrets", () => {
		const env = shellEnv({
			PATH: "/bin",
			HOME: "/home/u",
			GITHUB_TOKEN: "gh",
			PRISMALENS_AUTH_SECRET: "s",
			PRISMALENS_ENCRYPTION_KEY: "k",
			PROMETHEUS_TOKEN: "p",
		});
		expect(env).toMatchObject({ PATH: "/bin", HOME: "/home/u", GITHUB_TOKEN: "gh", TERM: "xterm-256color" });
		for (const key of ["PRISMALENS_AUTH_SECRET", "PRISMALENS_ENCRYPTION_KEY", "PROMETHEUS_TOKEN"])
			expect(env).not.toHaveProperty(key);
	});

	it("leaves out the agent mark in any letter case", () => {
		expect(shellEnv({ PL_AGENT: "1", pl_agent: "1", Pl_Agent: "1", PL_AGENTX: "kept", TERM: "dumb" })).toEqual({
			PL_AGENTX: "kept",
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
		});
	});

	it("gives back what the person had before PrismaLens set its own", () => {
		const own = { NODE_ENV: "test", npm_config_x: "y" };
		setOwnEnv("NODE_ENV", "production", own);
		setOwnEnv("ELECTRON_RUN_AS_NODE", "1", own);
		const env = shellEnv(own);
		expect(env).toEqual({
			NODE_ENV: "test",
			npm_config_x: "y",
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
		});
	});
});
