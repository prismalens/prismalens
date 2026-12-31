// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { SignInMethod } from "../descriptor.ts";
import { agents } from "../agents.ts";
import { authPathOf, runsUnder, termsGate } from "./terms.ts";

const agent = (id: string) => {
	const a = agents().find((x) => x.id === `agent.${id}`);
	if (!a) throw new Error(`no agent ${id}`);
	return a;
};
const pathOf = (id: string, env: Record<string, string>, sent?: string) =>
	authPathOf(agent(id).auth, env, sent)?.method.id;

const CODING_PLAN =
	'its terms say "Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited." (https://www.alibabacloud.com/help/en/model-studio/coding-plan).';

describe("runsUnder", () => {
	it("lets every starter use an allowed or unknown path, only a person an interactive-only one, and nobody a never one", () => {
		const table = (["allowed", "unknown", "interactive-only", "never"] as const).map(
			(runs) => [runs, runsUnder(runs, "person"), runsUnder(runs, "schedule")],
		);
		expect(table).toEqual([
			["allowed", true, true],
			["unknown", true, true],
			["interactive-only", true, false],
			["never", false, false],
		]);
	});
});

describe("authPathOf", () => {
	it("takes the method the run sends over ACP: Antigravity with GEMINI_API_KEY set and a Google sign-in cached runs on the key", () => {
		expect(pathOf("antigravity", { GEMINI_API_KEY: "AIza-k" }, "gemini-api-key")).toBe("api-key");
		expect(pathOf("antigravity", {}, "oauth-personal")).toBe("login");
	});

	it("reads Claude Code's Coding Plan key by its sk-sp- prefix or base URL", () => {
		expect(pathOf("claude-code", { ANTHROPIC_API_KEY: "sk-sp-abc" })).toBe("coding-plan");
		expect(
			pathOf("claude-code", {
				ANTHROPIC_AUTH_TOKEN: "t",
				ANTHROPIC_BASE_URL: "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic",
			}),
		).toBe("coding-plan");
		expect(pathOf("claude-code", { ANTHROPIC_API_KEY: "sk-abc" })).toBe("api-key");
	});

	it("takes Claude Code's env key ahead of its stored sign-in, or the sign-in when none is set", () => {
		expect(pathOf("claude-code", { ANTHROPIC_API_KEY: "sk-ant-x" })).toBe("api-key");
		expect(pathOf("claude-code", {})).toBe("login");
	});

	it("holds a run to the stricter verdict when both may apply and the CLI does not document env as winning", () => {
		const methods: SignInMethod[] = [
			{ id: "login", label: "Acme account", steps: ["browser"], terms: { runs: "interactive-only", source: { url: "https://acme.test/terms", clause: "No bots.", readOn: "2026-11-26" } } },
			{ id: "api-key", label: "ACME_KEY", steps: ["credentials"], env: [{ name: "ACME_KEY" }], terms: { runs: "allowed", source: { url: "https://acme.test/api", clause: "Keys are for programs.", readOn: "2026-11-26" } } },
		];
		const path = authPathOf({ methods }, { ACME_KEY: "k" });
		expect({ method: path?.method.id, other: path?.other?.id }).toEqual({ method: "login", other: "api-key" });
		expect(termsGate({ name: "Acme", auth: { methods } }, { ACME_KEY: "k" }, "schedule")).toEqual({
			refuse:
				'Scheduled runs can\'t use Acme on Acme account: its terms say "No bots." (https://acme.test/terms). Acme may use Acme account even with ACME_KEY set, and its docs don\'t say which wins, so the stricter terms hold. Start it yourself, or sign out of Acme\'s own sign-in and use ACME_KEY.',
		});
	});

	it("lets a key with an ACP method win over a stricter stored sign-in only when the run sends that method", () => {
		const methods: SignInMethod[] = [
			{ id: "login", label: "Acme account", steps: ["browser"], terms: { runs: "interactive-only", source: { url: "https://acme.test/terms", clause: "No bots.", readOn: "2026-11-26" } } },
			{ id: "api-key", label: "ACME_KEY", steps: ["credentials"], env: [{ name: "ACME_KEY" }], acp: "acme-key", terms: { runs: "allowed", source: { url: "https://acme.test/api", clause: "Keys are for programs.", readOn: "2026-11-26" } } },
		];
		const path = (sent?: string) => {
			const p = authPathOf({ methods }, { ACME_KEY: "k" }, sent);
			return [p?.method.id, p?.other?.id];
		};
		expect([path(), path("oauth"), path("acme-key")]).toEqual([
			["login", "api-key"],
			["login", "api-key"],
			["api-key", undefined],
		]);
	});

});

describe("termsGate", () => {
	it("refuses a scheduled Claude Code run on a Coding Plan key and names each plan setting to replace or clear", () => {
		const lead = `Scheduled runs can't use Claude Code on Alibaba Coding Plan key (sk-sp-): ${CODING_PLAN} Start it yourself, or`;
		expect([
			termsGate(agent("claude-code"), { ANTHROPIC_AUTH_TOKEN: "sk-sp-1" }, "schedule"),
			termsGate(
				agent("claude-code"),
				{ ANTHROPIC_API_KEY: "sk-sp-2", ANTHROPIC_BASE_URL: "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic" },
				"schedule",
			),
		]).toEqual([
			{ refuse: `${lead} replace the plan key in ANTHROPIC_AUTH_TOKEN with a key from outside the plan.` },
			{ refuse: `${lead} replace the plan key in ANTHROPIC_API_KEY with a key from outside the plan, and clear ANTHROPIC_BASE_URL.` },
		]);
	});

	it("names who may not use the sign-in: connected apps for an app's turn, scheduled runs for a schedule's", () => {
		const lead = (starter: "app" | "schedule") =>
			termsGate(agent("claude-code"), { ANTHROPIC_API_KEY: "sk-sp-1" }, starter)?.refuse.split(" on ")[0];
		expect([lead("app"), lead("schedule")]).toEqual([
			"Connected apps can't use Claude Code",
			"Scheduled runs can't use Claude Code",
		]);
	});

	it("passes scheduled runs on every allowed path: Grok's own sign-in, Antigravity's Google sign-in, a Claude subscription", () => {
		expect([
			termsGate(agent("grok"), {}, "schedule", "grok.com"),
			termsGate(agent("antigravity"), {}, "schedule", "oauth-personal"),
			termsGate(agent("claude-code"), {}, "schedule"),
		]).toEqual([null, null, null]);
	});

	const AUP = "https://cursor.com/acceptable-use-policy";
	const AUP_CLAUSE = "Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise";

	it("holds every Cursor sign-in, its login and each env credential, to interactive-only on the acceptable-use clause", () => {
		const methods = agent("cursor").auth?.methods;
		expect(methods?.map((m) => [m.id, m.terms.runs, m.terms.source.url, m.terms.source.clause, (m.env ?? []).map((e) => e.name)])).toEqual([
			["login", "interactive-only", AUP, AUP_CLAUSE, []],
			["api-key", "interactive-only", AUP, AUP_CLAUSE, ["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"]],
		]);
	});

	const cursorEnvs: [string, Record<string, string>][] = [
		["its login", {}],
		["CURSOR_API_KEY", { CURSOR_API_KEY: "cred-1" }],
		["CURSOR_AUTH_TOKEN", { CURSOR_AUTH_TOKEN: "cred-1" }],
	];

	it.each(cursorEnvs)("lets a person start Cursor on %s", (_name, env) => {
		expect(termsGate(agent("cursor"), env, "person")).toBeNull();
	});

	it.each(cursorEnvs.flatMap(([name, env]) => (["schedule"] as const).map((starter) => [name, starter, env] as const)))(
		"refuses a Cursor run on %s started by %s, with the acceptable-use clause",
		(_name, starter, env) => {
			expect(termsGate(agent("cursor"), env, starter)).toEqual({
				refuse: expect.stringMatching(
					new RegExp(`^Scheduled runs can't use Cursor \\(legacy\\) on .+: its terms say "${AUP_CLAUSE}" \\(${AUP.replace(/\./g, "\\.")}\\)\\. Start it yourself`),
				),
			});
		},
	);

	it.each(["person", "schedule"] as const)("lets a %s-started run use Grok's own sign-in and XAI_API_KEY", (starter) => {
		expect([
			termsGate(agent("grok"), {}, starter, "grok.com"),
			termsGate(agent("grok"), { XAI_API_KEY: "xai-1" }, starter),
		]).toEqual([null, null]);
	});

	it("refuses every run on a never path and lets every run use an unknown one", () => {
		const never: SignInMethod = { id: "login", label: "Acme account", steps: ["browser"], terms: { runs: "never", source: { url: "https://acme.test/terms", clause: "You must not run it in other apps.", readOn: "2026-11-26" } } };
		const unknown: SignInMethod = { ...never, terms: { runs: "unknown", source: never.terms.source, gaps: ["acme.test/aup: needs JavaScript"] } };
		const starters = ["person", "schedule"] as const;
		const refused = {
			refuse: 'PrismaLens doesn\'t run Acme on Acme account: its terms say "You must not run it in other apps." (https://acme.test/terms).',
		};
		expect(starters.map((s) => termsGate({ name: "Acme", auth: { methods: [never] } }, {}, s))).toEqual([refused, refused]);
		expect(starters.map((s) => termsGate({ name: "Acme", auth: { methods: [unknown] } }, {}, s))).toEqual([null, null]);
	});
});
