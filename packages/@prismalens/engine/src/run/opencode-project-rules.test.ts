// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Json, type Level, prepare, removeSandboxes, type Setup, verdict } from "./__fixtures__/opencode-rules.js";

afterEach(removeSandboxes);

const GLOBAL = "home/.config/opencode/opencode.json";
const PROJECT = "repo/opencode.json";
const LEVELS: Level[] = ["supervised", "auto-edits", "auto", "full-access"];
const onBuild = (permission: Json): Json => ({ agent: { build: { permission } } });
const SPELLINGS: Array<[string, (bash: Json) => Json]> = [
	["at top level", (bash) => ({ permission: { bash } })],
	["under agent.build", (bash) => onBuild({ bash })],
	["under agent.build after an ask-all", (bash) => onBuild({ "*": "ask", bash })],
	['under agent.build with "*" first', (bash) => onBuild({ bash: { "*": "ask", ...bash } })],
];
const project = (config: Json, level: Level = "supervised", home?: Json): Setup => ({
	level,
	files: { [PROJECT]: config, ...(home ? { [GLOBAL]: home } : {}) },
});

describe("OpenCode with a project rule on a built-in tool", () => {
	it.each(LEVELS.flatMap((level) => SPELLINGS.map(([where, spell]) => [level, where, spell] as const)))(
		"at %s keeps a bash deny %s",
		(level, _where, spell) => {
			const setup = project(spell({ "echo deny*": "deny" }), level);
			expect(verdict(setup, "build", "bash", "echo deny-me")).toBe("deny");
		},
	);

	it.each(
		LEVELS.flatMap((level) =>
			SPELLINGS.map(([where, spell]) => [level, level === "full-access" ? "allow" : "ask", where, spell] as const),
		),
	)("at %s answers %s despite a bash allow %s", (level, expected, _where, spell) => {
		const setup = project(spell({ "echo ok*": "allow" }), level);
		expect(verdict(setup, "build", "bash", "echo ok-1")).toBe(expected);
	});

	it.each<[string, Json]>([
		["bash *", { "bash *": { "*": "allow" } }],
		["bas?", { "bas?": "allow" }],
		["b*", { "b*": "allow" }],
	])("asks for bash although agent.build allows it under the name %s", (_name, permission) => {
		expect(verdict(project(onBuild(permission)), "build", "bash", "ls")).toBe("ask");
	});

	it.each<[string, Level, Json, string, string]>([
		['bash "deny"', "full-access", { permission: { bash: "deny" } }, "bash", "ls"],
		['"*" "deny"', "full-access", { permission: { "*": "deny" } }, "bash", "ls"],
		["the tools map's bash off", "full-access", { tools: { bash: false } }, "bash", "ls"],
		["the tools map's write off", "full-access", { tools: { write: false } }, "edit", "a.ts"],
		['webfetch "deny"', "full-access", { permission: { webfetch: "deny" } }, "webfetch", "https://example.com"],
		["an external_directory deny", "full-access", { permission: { external_directory: { "/secret/*": "deny" } } }, "external_directory", "/secret/a"],
		["an external_directory deny", "supervised", { permission: { external_directory: { "/secret/*": "deny" } } }, "external_directory", "/secret/a"],
	])("denies under %s at %s", (_name, level, config, tool, input) => {
		expect(verdict(project(config, level), "build", tool, input)).toBe("deny");
	});

	it.each([
		["a.lock", "deny"],
		["a.ts", "allow"],
	])("at auto-edits answers an edit of %s with %s under a lock-file deny", (input, expected) => {
		const setup = project({ permission: { edit: { "*.lock": "deny" } } }, "auto-edits");
		expect(verdict(setup, "build", "edit", input)).toBe(expected);
	});

	it.each<[Level, string]>([
		["supervised", "ask"],
		["full-access", "allow"],
	])("at %s answers %s for the exception to the project's own deny and denies the rest", (level, expected) => {
		const setup = project({ permission: { bash: { "*": "deny", "git *": "allow" } } }, level);
		expect([verdict(setup, "build", "bash", "git status"), verdict(setup, "build", "bash", "ls")]).toEqual([
			expected,
			"deny",
		]);
	});
});

describe("OpenCode with the user's own bash rules", () => {
	it.each<[string, Json]>([
		["asks", { permission: { bash: { "git *": "ask" } } }],
		["allows", { permission: { bash: { "git *": "allow" } } }],
		["says nothing", {}],
	])("keeps a home allow at supervised when the project %s", (_name, config) => {
		const setup = project(config, "supervised", { permission: { bash: { "git *": "allow" } } });
		expect(verdict(setup, "build", "bash", "git status")).toBe("allow");
	});

	it.each<[string, Json, string]>([
		["allows it", { "rm *": "allow" }, "rm x"],
		["carves it out of its own deny", { "*": "deny", "* -rf": "allow" }, "rm -rf"],
	])("keeps a home deny when the project %s", (_name, bash, input) => {
		const setup = project({ permission: { bash } }, "supervised", { permission: { bash: { "rm *": "deny" } } });
		expect(verdict(setup, "build", "bash", input)).toBe("deny");
	});

	const deny = { permission: { bash: { "rm *": "deny" } } };
	it.each<[string, Setup]>([
		[
			"OPENCODE_CONFIG",
			{ files: { "extra/custom.json": deny }, env: (r) => ({ OPENCODE_CONFIG: join(r, "extra/custom.json") }) },
		],
		[
			"OPENCODE_CONFIG_DIR",
			{ files: { "dir/opencode.json": deny }, env: (r) => ({ OPENCODE_CONFIG_DIR: join(r, "dir") }) },
		],
		["~/.opencode/opencode.json", { files: { "home/.opencode/opencode.json": deny } }],
	])("denies at full-access what %s denies", (_source, setup) => {
		expect(verdict({ ...setup, level: "full-access" }, "build", "bash", "rm x")).toBe("deny");
	});
});

describe("OpenCode beyond the build agent", () => {
	it.each(["general", "explore", "mdagent"])("carries a project bash deny to %s", (agent) => {
		const setup = project({ permission: { bash: { "echo deny*": "deny" } } }, "full-access");
		expect(verdict(setup, agent, "bash", "echo deny-me")).toBe("deny");
	});

	it("gives build only the built-in permission keys at full-access with no project rule", () => {
		const content = JSON.parse(prepare({ level: "full-access" }).env.OPENCODE_CONFIG_CONTENT ?? "{}");
		expect(Object.keys(content.agent?.build?.permission ?? {}).sort()).toEqual([
			"bash",
			"edit",
			"external_directory",
			"webfetch",
			"websearch",
		]);
	});
});

describe("OpenCode with rules a key spelling could hide", () => {
	it("keeps a home bash deny at full-access when a later user file allows everything", () => {
		const setup: Setup = {
			level: "full-access",
			files: { [GLOBAL]: { permission: { bash: { "rm *": "deny" } } }, "extra/custom.json": { permission: "allow" } },
			env: (r) => ({ OPENCODE_CONFIG: join(r, "extra/custom.json") }),
		};
		expect(verdict(setup, "build", "bash", "rm x")).toBe("deny");
	});

	it("keeps a home agent.build bash deny at full-access when a later user file allows everything for build", () => {
		const setup: Setup = {
			level: "full-access",
			files: { [GLOBAL]: onBuild({ bash: { "rm *": "deny" } }), "extra/custom.json": onBuild("allow") },
			env: (r) => ({ OPENCODE_CONFIG: join(r, "extra/custom.json") }),
		};
		expect([verdict(setup, "build", "bash", "rm x"), verdict(setup, "build", "bash", "ls")]).toEqual(["deny", "allow"]);
	});

	it("keeps a project bash deny that a later project ask's replay of a home allow would cover", () => {
		const setup = project({ permission: { bash: { "rm safe*": "deny", "rm x*": "ask" } } }, "supervised", {
			permission: { bash: { "* -rf": "deny", "rm safe -rf": "allow" } },
		});
		expect([verdict(setup, "build", "bash", "rm safe -rf"), verdict(setup, "build", "bash", "rm x")]).toEqual([
			"deny",
			"ask",
		]);
	});

	it("asks for bash and keeps the edit deny at auto when the project's edit deny has no edit-only key spelling left", () => {
		const setup = project(
			{
				permission: {
					"edit *": "allow",
					"edi? *": "allow",
					"ed?? *": "allow",
					"e??? *": "allow",
					edit: { "secret*": "deny" },
				},
			},
			"auto",
		);
		expect([verdict(setup, "build", "bash", "secretly"), verdict(setup, "build", "edit", "secretly")]).toEqual([
			"ask",
			"deny",
		]);
	});

	it('keeps a project bash deny at supervised when home uses the key "bash *"', () => {
		const setup = project({ permission: { bash: { "echo deny*": "deny" } } }, "supervised", {
			permission: { "bash *": { "git *": "allow" } },
		});
		expect([verdict(setup, "build", "bash", "echo deny-me"), verdict(setup, "mdagent", "bash", "echo deny-me")]).toEqual([
			"deny",
			"deny",
		]);
	});

	it("asks for bash at auto-edits when the project allows edit under every spelling of its name", () => {
		const setup = project(
			{ permission: { "edit *": "allow", "edi? *": "allow", "ed?? *": "allow", "e??? *": "allow" } },
			"auto-edits",
		);
		expect([verdict(setup, "build", "bash", "ls"), verdict(setup, "build", "edit", "a.ts")]).toEqual(["ask", "allow"]);
	});
});
