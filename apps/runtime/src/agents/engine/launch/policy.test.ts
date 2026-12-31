// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { tmpdir } from "node:os";
import { planLaunch } from "@prismalens/agent-host";
import { describe, expect, it } from "vitest";
import { prismalensLaunchPolicy } from "./policy.js";

/** The agent's env as the launch plan builds it, from the user's own variables. */
const envOf = (strict: boolean) =>
	planLaunch({
		agent: "claude-code",
		level: "auto",
		policy: prismalensLaunchPolicy({ strict }),
		launch: { command: "claude-agent-acp" },
		cwd: tmpdir(),
		runDir: tmpdir(),
		hostEnv: {
			PATH: "/bin",
			AWS_SECRET_ACCESS_KEY: "host-secret",
			GH_TOKEN: "ghp_user",
			GITLAB_TOKEN: "glpat_user",
			SSH_AUTH_SOCK: "/tmp/agent.sock",
			GH_CONFIG_DIR: "/home/u/.config/gh",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.helper",
			GIT_CONFIG_VALUE_0: "store",
			PRISMALENS_AUTH_SECRET: "own",
			LOKI_TOKEN: "own",
		},
	}).env;

describe("the environment every thread's agent gets", () => {
	it("is the user's own, with their tokens, sign-ins and git setup", () => {
		expect(envOf(false)).toMatchObject({
			PATH: "/bin",
			AWS_SECRET_ACCESS_KEY: "host-secret",
			GH_TOKEN: "ghp_user",
			GITLAB_TOKEN: "glpat_user",
			SSH_AUTH_SOCK: "/tmp/agent.sock",
			GH_CONFIG_DIR: "/home/u/.config/gh",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.helper",
			GIT_CONFIG_VALUE_0: "store",
		});
	});

	it("is named variables only once the user turns that on (#817)", () => {
		const env = envOf(true);
		expect(env.PATH).toBe("/bin");
		expect([env.AWS_SECRET_ACCESS_KEY, env.GH_TOKEN, env.GITLAB_TOKEN]).toEqual([undefined, undefined, undefined]);
	});

	it.each([false, true])("never holds PrismaLens's own secrets (named variables only: %s)", (strict) => {
		const env = envOf(strict);
		expect([env.PRISMALENS_AUTH_SECRET, env.LOKI_TOKEN]).toEqual([undefined, undefined]);
	});
});
