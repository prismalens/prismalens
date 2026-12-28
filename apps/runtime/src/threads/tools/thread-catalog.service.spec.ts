// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccountStop } from "@prismalens/config/harness";
import type { HarnessStatus } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import type { ThreadCaller } from "./caller.js";
import { ThreadCatalog } from "./thread-catalog.service.js";

/** The state the catalog gives an agent: its line up to its models. */
async function stateOf(
	agent: Partial<HarnessStatus> & { accountStops?: AccountStop[] },
): Promise<string | undefined> {
	const status = {
		harnesses: [
			{
				id: "opencode",
				label: "OpenCode",
				installed: true,
				runnable: true,
				models: { entries: [{ id: "opencode/free" }] },
				...agent,
			},
		],
		selection: { runnable: false },
	};
	const catalog = new ThreadCatalog(
		{} as never,
		{ getStatus: async () => status } as never,
	);
	const out = await catalog.show(
		{ check: async () => null } as unknown as ThreadCaller,
		{ agent: "opencode" },
	);
	return /^- opencode \(OpenCode\): (.+)$/m.exec(JSON.parse(JSON.stringify(out)).value)?.[1];
}

const credit = (provider: string | null) => ({ provider, mode: "out_of_credit" }) as const;

describe("pl_catalog: an agent whose account stopped a run", () => {
	it.each<[string, AccountStop[], string]>([
		["one of its providers", [credit("ollama-cloud")], "ready, except models from ollama-cloud (out of credit)"],
		["two providers, each for its own reason", [credit("anthropic"), { provider: "openai", mode: "key_rejected" }], "ready, except models from anthropic (out of credit), openai (API key rejected)"],
		["a provider at its spend cap", [{ provider: "google", mode: "spend_cap" }], "ready, except models from google (spend cap reached)"],
		["its only account", [credit(null)], "its account stopped the last run; the user has to act"],
	])("Given a stop on %s, Then it says what that stop covers and no more", async (_what, accountStops, words) => {
		expect(await stateOf({ accountStops })).toBe(words);
	});

	it("Given the model it starts with is one of the stopped provider's, Then it asks for a model", async () => {
		expect(
			await stateOf({
				accountStops: [credit("ollama-cloud")],
				readiness: { state: "account-stopped" } as HarnessStatus["readiness"],
			}),
		).toBe("ready, except models from ollama-cloud (out of credit); its default model is one of these, so name another");
	});

	it("Given an agent that can't run, Then a provider's stop doesn't make it read as ready", async () => {
		expect(await stateOf({ runnable: false, accountStops: [credit("anthropic")] })).toBe(
			"not ready; the user can check it in Settings",
		);
	});

	it("Given a provider name with a line break, Then it stays on the agent's line", async () => {
		expect(await stateOf({ accountStops: [credit("mine\n- codex (Codex): ready")] })).toMatch(
			/^ready, except models from mine.*\(out of credit\)$/,
		);
	});
});
