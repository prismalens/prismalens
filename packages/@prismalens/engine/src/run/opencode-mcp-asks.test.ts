// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type Json,
	load,
	prepare,
	removeSandboxes,
	rules,
	type Setup,
	verdict,
} from "./__fixtures__/opencode-rules.js";

afterEach(removeSandboxes);

const GLOBAL = "home/.config/opencode/opencode.json";
const SERVERS = "home/.config/opencode/config.json";
const server = (...names: string[]): Json => ({
	mcp: Object.fromEntries(names.map((n) => [n, { type: "local", command: ["mcp-server"] }])),
});
const jira = (extra: Json = {}): Record<string, Json> => ({ [GLOBAL]: { ...server("jira", "other"), ...extra } });

describe("OpenCode at supervised asks before the user's own MCP tools", () => {
	it.each(["build", "general", "reviewer"])("asks for a home-config server's tool on agent %s", (agent) => {
		const files = jira({ agent: { reviewer: { description: "reviews" } } });
		expect(verdict({ files }, agent, "jira_search")).toBe("ask");
	});

	it("asks for a server declared only in the project's opencode.json, from a subfolder", () => {
		const setup = { files: { "repo/opencode.json": server("projsrv") }, cwd: "repo/pkg/sub" };
		expect(verdict(setup, "build", "projsrv_search")).toBe("ask");
	});

	it("asks for a server with an odd name", () => {
		const files = { [GLOBAL]: server("my server.v2/é") };
		expect(verdict({ files }, "build", "my_server_v2___lookup")).toBe("ask");
	});

	it("keeps a home allow rule for one server and asks for another", () => {
		const setup = { files: jira({ permission: { "jira_*": "allow" } }) };
		expect([verdict(setup, "build", "jira_search"), verdict(setup, "build", "other_x")]).toEqual(["allow", "ask"]);
	});

	it.each(["allow", { "*": "allow" }])(
		"under permission %j asks for an MCP tool and leaves our gateway tool and doom_loop allowed",
		(permission) => {
			const setup = { files: jira({ permission }) };
			expect([
				verdict(setup, "build", "jira_search"),
				verdict(setup, "build", "prismalens-run1_anything"),
				verdict(setup, "build", "doom_loop"),
			]).toEqual(["ask", "allow", "allow"]);
		},
	);

	it("asks under an OPENCODE_PERMISSION allow-all and leaves our gateway tool allowed", () => {
		const env = () => ({ OPENCODE_PERMISSION: JSON.stringify({ "*": "allow" }) });
		const setup = { files: jira(), env };
		expect([verdict(setup, "build", "jira_search"), verdict(setup, "build", "prismalens-run1_anything")]).toEqual([
			"ask",
			"allow",
		]);
	});

	it("asks under a home agent.build allow-all", () => {
		const files = jira({ agent: { build: { permission: { "*": "allow" } } } });
		expect(verdict({ files }, "build", "jira_search")).toBe("ask");
	});

	it("keeps the user's rule order and asks for the unruled server", () => {
		const setup = { files: jira({ permission: { "jira_*": "allow", jira_delete: "deny" } }) };
		expect([
			verdict(setup, "build", "jira_search"),
			verdict(setup, "build", "jira_delete"),
			verdict(setup, "build", "other_x"),
		]).toEqual(["allow", "deny", "ask"]);
	});

	it("keeps a home allow for a tool outside both project patterns", () => {
		const files = {
			...jira({ permission: { "*_delete": "deny", "other_*": "allow" } }),
			"repo/opencode.json": { permission: { "*remove*": "deny", "jira_*": "ask" } },
		};
		expect([
			verdict({ files }, "build", "other_delete"),
			verdict({ files }, "build", "other_remove"),
			verdict({ files }, "build", "jira_delete"),
		]).toEqual(["allow", "deny", "deny"]);
	});

	it("keeps a project deny on a server that the replay of a home exception would cover", () => {
		const setup = {
			files: {
				...jira({ permission: { "*_delete": "deny", other_delete: "allow" } }),
				"repo/opencode.json": { permission: { "other_*": "deny", "jira_*": "ask" } },
			},
		};
		expect([
			verdict(setup, "build", "other_delete"),
			verdict(setup, "build", "jira_delete"),
			verdict(setup, "build", "jira_search"),
		]).toEqual(["deny", "deny", "ask"]);
	});
});

describe("OpenCode at supervised keeps what the user and OpenCode already decided", () => {
	const deny = { permission: { "jira_*": "deny" } };
	const denies: Array<[string, Setup]> = [
		["home permission", { files: { [GLOBAL]: deny } }],
		["the older tools map", { files: { [GLOBAL]: { tools: { "jira_*": false } } } }],
		["a project file", { files: { "repo/opencode.json": deny } }],
		["a project .opencode file", { files: { "repo/.opencode/opencode.json": deny } }],
		[
			"OPENCODE_CONFIG",
			{ files: { "extra/custom.json": deny }, env: (r) => ({ OPENCODE_CONFIG: join(r, "extra/custom.json") }) },
		],
		[
			"OPENCODE_CONFIG_DIR",
			{ files: { "dir/opencode.json": deny }, env: (r) => ({ OPENCODE_CONFIG_DIR: join(r, "dir") }) },
		],
		["OPENCODE_PERMISSION", { env: () => ({ OPENCODE_PERMISSION: JSON.stringify(deny.permission) }) }],
		["an inline OPENCODE_CONFIG_CONTENT", { env: () => ({ OPENCODE_CONFIG_CONTENT: JSON.stringify(deny) }) }],
		["a home deny-everything rule", { files: { [GLOBAL]: { permission: { "*": "deny" } } } }],
	];
	it.each(denies)("denies an MCP tool denied by %s", (_source, setup) => {
		const files = { [SERVERS]: server("jira"), ...setup.files };
		expect(verdict({ ...setup, files }, "build", "jira_search")).toBe("deny");
	});

	it("lets an agent's own deny beat a top-level allow", () => {
		const files = jira({
			permission: { "jira_*": "allow" },
			agent: { build: { permission: { "jira_*": "deny" } } },
		});
		expect(verdict({ files }, "build", "jira_search")).toBe("deny");
	});

	it("lets a home deny on a wildcard name beat a project ask for the server", () => {
		const files = {
			...jira({ permission: { "*_delete": "deny" } }),
			"repo/opencode.json": { permission: { "jira_*": "ask" } },
		};
		expect(verdict({ files }, "build", "jira_delete")).toBe("deny");
	});

	it("allows our gateway tool", () => {
		expect(verdict({ files: jira() }, "build", "prismalens-run1_anything")).toBe("allow");
	});

	it.each([
		["read", "*", "allow"],
		["glob", "*", "allow"],
		["grep", "*", "allow"],
		["task", "*", "allow"],
		["bash", "ls", "ask"],
		["edit", "src/a.ts", "ask"],
		["webfetch", "https://example.com", "ask"],
		["external_directory", "/elsewhere/a", "ask"],
		["external_directory", "/data/a", "allow"],
	])("gives built-in %s on %s the verdict %s", (tool, input, expected) => {
		const files = jira({ permission: { external_directory: { "/data/*": "allow" } } });
		expect(verdict({ files }, "build", tool, input)).toBe(expected);
	});

	it.each([
		["denies an MCP tool with no user rule", {}, "deny"],
		["allows one the user allowed at top level", { permission: { "jira_*": "allow" } }, "allow"],
	])("on explore %s", (_name, extra, expected) => {
		expect(verdict({ files: jira(extra) }, "explore", "jira_search")).toBe(expected);
	});
});

describe("OpenCode outside an attended supervised run", () => {
	const OURS = ["edit", "bash", "webfetch", "websearch", "external_directory"];

	it.each<[string, Setup]>([
		["auto-edits", { level: "auto-edits" }],
		["auto", { level: "auto" }],
		["full-access", { level: "full-access" }],
		["unattended supervised", { unattended: true }],
	])("%s allows an MCP tool and adds no permission key beyond the built-in ones", (_name, setup) => {
		const withServer = { ...setup, files: jira() };
		const content = load(JSON.parse(prepare(withServer).env.OPENCODE_CONFIG_CONTENT ?? "{}"));
		const agents = Object.values((content.agent ?? {}) as Record<string, Json>);
		const extra = [content, ...agents]
			.flatMap((c) => Object.keys(rules(c.permission)))
			.filter((key) => !OURS.includes(key));
		expect({ jira: verdict(withServer, "build", "jira_search"), extra }).toEqual({ jira: "allow", extra: [] });
	});
});

describe("OpenCode at supervised ignores a project's allow for an MCP tool", () => {
	const PROJECT = "repo/opencode.json";
	const allow = { "jira_*": "allow" };
	const onBuild = (permission: unknown): Json => ({ agent: { build: { permission } } });
	const spelled = { "*_*": "allow", "*_* *": "allow", ...allow };
	const inProject = (project: Json, home: Json = {}, path = PROJECT) => ({
		files: { ...jira(home), [path]: project },
	});

	it.each<[string, Json, string?]>([
		["a top-level allow", { permission: allow }],
		["the older tools map", { tools: { "jira_*": true } }],
		["an .opencode file", { permission: allow }, "repo/.opencode/opencode.json"],
		["an agent.build allow", onBuild(allow)],
		["an agent.build allow after its own ask-all", onBuild({ "*": "ask", ...allow })],
		["an agent.build allow-all", onBuild({ "*": "allow" })],
		["our spelling at top level", { permission: spelled }],
		["our spelling under agent.build", onBuild(spelled)],
	])("asks despite %s", (_name, project, path) => {
		expect(verdict(inProject(project, {}, path), "build", "jira_search")).toBe("ask");
	});

	it("asks on a custom agent the project defines with an allow", () => {
		const setup = inProject({ agent: { reviewer: { description: "reviews", permission: allow } } });
		expect(verdict(setup, "reviewer", "jira_search")).toBe("ask");
	});

	it.each<[string, Json]>([
		["top level", { permission: allow }],
		["agent.build", onBuild({ jira_search: "allow" })],
	])("keeps the user's own allow when the project also allows at %s", (_name, project) => {
		expect(verdict(inProject(project, { permission: allow }), "build", "jira_search")).toBe("allow");
	});

	it.each<[string, Json]>([
		["at top level", { permission: { "jira_*": "deny" } }],
		["under agent.build", onBuild({ "jira_*": "deny" })],
		["for everything", { permission: { "*": "deny" } }],
	])("lets a project deny %s beat a home allow", (_name, project) => {
		expect(verdict(inProject(project, { permission: allow }), "build", "jira_search")).toBe("deny");
	});

	it.each<[string, string, Json]>([
		["no home rule", "ask", {}],
		["a home allow", "allow", { permission: allow }],
	])("under a project allowlist with %s gives the listed server %s and denies the rest", (_name, listed, home) => {
		const setup = inProject({ permission: { "*": "deny", ...allow } }, home);
		expect([verdict(setup, "build", "jira_search"), verdict(setup, "build", "other_x")]).toEqual([listed, "deny"]);
	});

	it.each(["allow", "ask"])("keeps a home deny over a project %s", (action) => {
		const setup = inProject({ permission: { "jira_*": action } }, { permission: { "jira_*": "deny" } });
		expect(verdict(setup, "build", "jira_search")).toBe("deny");
	});

	it.each<[string, Json]>([
		["allows everything", { permission: { "*": "allow" } }],
		["allows a server under agent.build", onBuild(allow)],
	])("keeps our gateway tool allowed when the project %s", (_name, project) => {
		expect(verdict(inProject(project), "build", "prismalens-run1_anything")).toBe("allow");
	});

	it("leaves an MCP tool denied on explore despite a project allow", () => {
		expect(verdict(inProject({ permission: allow }), "explore", "jira_search")).toBe("deny");
	});
});

describe("OpenCode at supervised leaves a project's non-MCP rules alone", () => {
	it.each(["read", "glob", "grep", "task"])("keeps a project allowlist's allow for %s", (tool) => {
		const files = { ...jira(), "repo/opencode.json": { permission: { "*": "ask", [tool]: "allow" } } };
		expect(verdict({ files }, "build", tool)).toBe("allow");
	});

	it("keeps a project allowlist's allow for read under the wildcard read*", () => {
		const files = { ...jira(), "repo/opencode.json": { permission: { "*": "ask", "read*": "allow" } } };
		expect([verdict({ files }, "build", "read"), verdict({ files }, "build", "jira_search")]).toEqual(["allow", "ask"]);
	});

	it("merges OPENCODE_CONFIG again at its place in the project walk", () => {
		const files = {
			...jira(),
			"repo/opencode.json": { permission: { "jira_*": "ask" } },
			"repo/pkg/opencode.json": { permission: { "jira_*": "deny" } },
		};
		const env = (r: string) => ({ OPENCODE_CONFIG: join(r, "repo/pkg/opencode.json") });
		expect(verdict({ files, cwd: "repo/pkg", env }, "build", "jira_search")).toBe("deny");
	});
});

describe("OpenCode at supervised with a project ask that overlaps a home deny", () => {
	it("keeps the home exception the project's pattern doesn't reach", () => {
		const setup = {
			files: {
				...jira({ permission: { "*_delete": "deny", other_delete: "allow" } }),
				"repo/opencode.json": { permission: { "jira_*": "ask" } },
			},
		};
		expect([
			verdict(setup, "build", "other_delete"),
			verdict(setup, "build", "jira_delete"),
			verdict(setup, "build", "jira_search"),
		]).toEqual(["allow", "deny", "ask"]);
	});
});
