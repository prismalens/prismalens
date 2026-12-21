// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mergeConfigPatch } from "@prismalens/config/harness";
import { afterEach, describe, expect, it } from "vitest";
import { prepareRunEnv } from "./investigate.js";

type Json = Record<string, unknown>;

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Level = "supervised" | "auto-edits" | "auto" | "full-access";

interface Setup {
	level?: Level;
	unattended?: boolean;
	/** Paths relative to the sandbox root, which holds `home/` and the git repo `repo/`. */
	files?: Record<string, Json>;
	cwd?: string;
	env?: (root: string) => Record<string, string>;
}

const GLOBAL = "home/.config/opencode/opencode.json";
const SERVERS = "home/.config/opencode/config.json";
const server = (...names: string[]): Json => ({
	mcp: Object.fromEntries(names.map((n) => [n, { type: "local", command: ["mcp-server"] }])),
});
const jira = (extra: Json = {}): Record<string, Json> => ({ [GLOBAL]: { ...server("jira", "other"), ...extra } });

const gateway = {
	url: "http://127.0.0.1:4100/mcp",
	token: "run-token",
	serverName: "prismalens-run1",
	promptLine: "",
	tools: [],
	connected: () => true,
	waitConnected: async () => true,
	onCall: () => () => {},
	calls: () => [],
};

function prepare({ level = "supervised", unattended, files = {}, cwd = "repo", env }: Setup) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pl-oc-asks-")));
	roots.push(root);
	for (const dir of ["home/.config", "repo/.git", "run", cwd]) mkdirSync(join(root, dir), { recursive: true });
	for (const [path, config] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), JSON.stringify(config), "utf8");
	}
	const home = join(root, "home");
	const hostEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), ...env?.(root) };
	const prepared = prepareRunEnv({
		harness: "opencode",
		accessLevel: level,
		cwd: join(root, cwd),
		runDir: join(root, "run"),
		hostEnv,
		gateway,
		...(unattended ? { unattended } : {}),
	});
	return { env: prepared.env, root, cwd: join(root, cwd), home };
}

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
/** A string permission is `{"*": action}`, applied to each layer as it loads. */
const rules = (permission: unknown): Json =>
	typeof permission === "string" ? { "*": permission } : isObject(permission) ? permission : {};

function load(config: Json): Json {
	const agents = isObject(config.agent) ? config.agent : null;
	return {
		...config,
		...(config.permission === undefined ? {} : { permission: rules(config.permission) }),
		...(agents
			? {
					agent: Object.fromEntries(
						Object.entries(agents as Record<string, Json>).map(([name, a]) => [
							name,
							a.permission === undefined ? a : { ...a, permission: rules(a.permission) },
						]),
					),
				}
			: {}),
	};
}

/** OpenCode 1.19.6's config layers, lowest first, read from the env the child gets. */
function mergedConfig({ env, root, cwd, home }: ReturnType<typeof prepare>): Json {
	const both = (dir: string) => [join(dir, "opencode.json"), join(dir, "opencode.jsonc")];
	const xdg = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
	const up = [cwd];
	while (!existsSync(join(up[0] as string, ".git")) && up[0] !== root) up.unshift(dirname(up[0] as string));
	const paths = [
		join(xdg, "config.json"),
		...both(xdg),
		...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
		...up.flatMap(both),
		...[...up].reverse().flatMap((d) => both(join(d, ".opencode"))),
		...both(join(home, ".opencode")),
		...(env.OPENCODE_CONFIG_DIR ? both(env.OPENCODE_CONFIG_DIR) : []),
	];
	const layers = paths.filter((p) => existsSync(p)).map((p) => readFileSync(p, "utf8"));
	if (env.OPENCODE_CONFIG_CONTENT) layers.push(env.OPENCODE_CONFIG_CONTENT);
	const merged = layers.reduce<Json>((acc, text) => mergeConfigPatch(acc, load(JSON.parse(text))), {});
	const permission = env.OPENCODE_PERMISSION
		? mergeConfigPatch(rules(merged.permission), rules(JSON.parse(env.OPENCODE_PERMISSION)))
		: rules(merged.permission);
	const legacy = Object.fromEntries(
		Object.entries((merged.tools ?? {}) as Record<string, boolean>).map(([k, on]) => [k, on ? "allow" : "deny"]),
	);
	return { ...merged, permission: mergeConfigPatch(legacy, permission) };
}

function wildcard(input: string, pattern: string): boolean {
	let source = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
	return new RegExp(`^${source}$`, "s").test(input);
}

const DEFAULTS: Json = { "*": "allow", doom_loop: "ask", external_directory: { "*": "ask" } };
const EXPLORE: Json = {
	"*": "deny",
	grep: "allow",
	glob: "allow",
	list: "allow",
	bash: "allow",
	webfetch: "allow",
	websearch: "allow",
	read: "allow",
	external_directory: { "*": "ask" },
};

function verdict(setup: Setup, agent: string, permissionName: string, input = "*"): unknown {
	const config = mergedConfig(prepare(setup));
	const own = (config.agent as Record<string, Json> | undefined)?.[agent]?.permission;
	const lists = [DEFAULTS, ...(agent === "explore" ? [EXPLORE] : []), rules(config.permission), rules(own)];
	const matching = lists
		.flatMap((list) => Object.entries(list))
		.flatMap(([name, value]) =>
			Object.entries(isObject(value) ? value : { "*": value }).map(([pattern, action]) => ({ name, pattern, action })),
		)
		.filter((r) => wildcard(permissionName, r.name) && wildcard(input, r.pattern));
	return matching.at(-1)?.action;
}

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
