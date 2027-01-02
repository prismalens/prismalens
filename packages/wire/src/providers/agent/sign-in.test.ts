// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { agents } from "../agents.ts";
import { signInOf } from "./sign-in.ts";

const pathOf = (id: string, env: Record<string, string>, sent?: string) => {
	const a = agents().find((x) => x.id === `agent.${id}`);
	if (!a) throw new Error(`no agent ${id}`);
	return signInOf(a.auth, env, sent)?.id;
};

describe("signInOf", () => {
	it("takes the method the run sends over ACP, whatever key is set", () => {
		expect(pathOf("antigravity", { GEMINI_API_KEY: "AIza-k" }, "gemini-api-key")).toBe("api-key");
		expect(pathOf("antigravity", { GEMINI_API_KEY: "AIza-k" }, "oauth-personal")).toBe("login");
	});

	it("takes Claude Code's env key ahead of its stored sign-in, or the sign-in when none is set", () => {
		expect(pathOf("claude-code", { ANTHROPIC_API_KEY: "sk-ant-x" })).toBe("api-key");
		expect(pathOf("claude-code", { ANTHROPIC_API_KEY: " " })).toBe("login");
		expect(pathOf("claude-code", {})).toBe("login");
	});
});
