// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { engineEnv, SOCKET_TMPDIR_MAX } from "./browser-engine.js";

const CI_TEMP =
	"/home/runner/work/_temp/hs/temp/prismalens-test-OKqtFS/tmp/pl-scenario-XXXXXX/tmp";

describe("engineEnv (Chrome SingletonSocket path limit)", () => {
	it("Given the CI-shaped nested TMPDIR on linux, When engineEnv runs, Then TMPDIR is /tmp, PATH is kept and the input env is not mutated", () => {
		const env = { PATH: "/usr/bin", TMPDIR: CI_TEMP };
		const out = engineEnv(env, CI_TEMP, "linux");
		expect(out).toEqual({ PATH: "/usr/bin", TMPDIR: "/tmp" });
		expect(out).not.toBe(env);
		expect(env.TMPDIR).toBe(CI_TEMP);
	});

	it("Given the CI-shaped nested TMPDIR on darwin, When engineEnv runs, Then TMPDIR is /tmp and PATH is kept", () => {
		const env = { PATH: "/usr/bin", TMPDIR: CI_TEMP };
		expect(engineEnv(env, CI_TEMP, "darwin")).toEqual({
			PATH: "/usr/bin",
			TMPDIR: "/tmp",
		});
	});

	it("Given SOCKET_TMPDIR_MAX is 56, Then the limit constant is exactly 56", () => {
		expect(SOCKET_TMPDIR_MAX).toBe(56);
	});

	it("Given a temp of exactly 56 characters on linux, When engineEnv runs, Then it returns the very same env object with its TMPDIR untouched", () => {
		const temp = `/${"a".repeat(55)}`;
		const env = { PATH: "/usr/bin", TMPDIR: temp };
		const out = engineEnv(env, temp, "linux");
		expect(temp).toHaveLength(56);
		expect(out).toBe(env);
		expect(out.TMPDIR).toBe(temp);
	});

	it("Given a temp of 57 characters on linux, When engineEnv runs, Then TMPDIR becomes /tmp and PATH is kept", () => {
		const temp = `/${"a".repeat(56)}`;
		const env = { PATH: "/usr/bin", TMPDIR: temp };
		expect(temp).toHaveLength(57);
		expect(engineEnv(env, temp, "linux")).toEqual({
			PATH: "/usr/bin",
			TMPDIR: "/tmp",
		});
	});

	it("Given a long temp on win32, When engineEnv runs, Then it returns the very same env object with TMPDIR untouched", () => {
		const temp = `C:\\${"a".repeat(80)}`;
		const env = { PATH: "C:\\Windows", TMPDIR: temp };
		const out = engineEnv(env, temp, "win32");
		expect(out).toBe(env);
		expect(out.TMPDIR).toBe(temp);
	});
});
