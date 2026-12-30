// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { personEnv, setOwnEnv } from "./own-env.js";

it("keeps the person's value across our own restart", async () => {
	const env: Record<string, string> = { NODE_ENV: "test" };
	setOwnEnv("NODE_ENV", "production", env);
	vi.resetModules();
	const restarted = await import("./own-env.js");
	expect(restarted.setOwnEnv).not.toBe(setOwnEnv);
	restarted.setOwnEnv("NODE_ENV", "production", env);
	expect(restarted.personEnv(env)).toEqual({ NODE_ENV: "test" });
});

it("leaves a variable changed since we set it", () => {
	const env: Record<string, string> = {};
	setOwnEnv("NODE_ENV", "production", env);
	env.NODE_ENV = "development";
	expect(personEnv(env)).toEqual({ NODE_ENV: "development" });
	// Set again, the newer value is the one to give back.
	setOwnEnv("NODE_ENV", "production", env);
	expect(personEnv(env)).toEqual({ NODE_ENV: "development" });
});

it.runIf(process.platform === "win32")(
	"restores a name the person spelled in another case",
	() => {
		const env: Record<string, string> = { node_env: "test" };
		setOwnEnv("NODE_ENV", "production", env);
		expect(env.node_env).toBe("production");
		expect(personEnv(env)).toEqual({ node_env: "test" });
	},
);
