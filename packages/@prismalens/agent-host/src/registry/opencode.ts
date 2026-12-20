// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isJsonObject,
	type JsonObject,
	type LevelRun,
	mergeConfigPatch,
} from "./levels.js";

const OPENCODE_TOOLS = [
	"edit",
	"bash",
	"webfetch",
	"websearch",
	"external_directory",
] as const;
/** Tools OpenCode 1.18.30 types as one action, never a pattern map (core v1/config/permission.ts). */
const OPENCODE_ACTION_ONLY = new Set<string>(["webfetch", "websearch"]);
/** The built-in agents that run tools: the run's own, and the subagents it can start. */
const OPENCODE_AGENTS = ["build", "plan", "general", "explore"];

/** A user's rule for one tool: its patterns, and its catch-all only when it denies. */
function userPatterns(rule: unknown): JsonObject {
	if (rule === "deny") return { "*": "deny" };
	if (!isJsonObject(rule)) return {};
	const { "*": all, ...patterns } = rule;
	return all === "deny" ? { "*": "deny", ...patterns } : patterns;
}

/** Every MCP tool's permission name: OpenCode 1.19.6 joins server and tool with "_" (mcp/catalog.ts toolName). */
const ANY_MCP = "*_*";
/** A second spelling of one pattern. OpenCode's merge leaves a key the user already has in its old place; a new key goes last. */
const again = (pattern: string) => `${pattern} *`;
const asMap = (rule: unknown): JsonObject =>
	isJsonObject(rule) ? rule : { "*": rule };

/** A config's `permission`, after its older `tools` switches, as OpenCode reads the two together. */
function rulesOf(scopes: readonly unknown[]): JsonObject {
	let tools: JsonObject = {};
	let permission: JsonObject = {};
	for (const scope of scopes) {
		if (!isJsonObject(scope)) continue;
		if (isJsonObject(scope.tools))
			for (const [tool, on] of Object.entries(scope.tools))
				tools = { ...tools, [tool]: on ? "allow" : "deny" };
		if (scope.permission !== undefined)
			permission = mergeConfigPatch(permission, asMap(scope.permission));
	}
	return mergeConfigPatch(tools, permission);
}

/** `first` then `second` as one list of rules, the later one winning. */
function inOrder(first: JsonObject, second: JsonObject): JsonObject {
	const out = { ...first };
	for (const [key, rule] of Object.entries(second)) {
		const before = key in out ? asMap(out[key]) : {};
		delete out[key];
		out[key] = { ...before, ...asMap(rule) };
	}
	return out;
}

/**
 * `base` for every MCP tool, then the user's `rules` again so the last match is still theirs.
 * Their "*" names no server, so an allow there asks, as it does for a built-in tool.
 */
function mcpRules(
	rules: JsonObject,
	base: "ask" | "deny",
	gateway: string | undefined,
	externalDirectory: unknown,
): JsonObject {
	const listed = Object.entries(rules).filter(
		([key]) => !OPENCODE_TOOLS.some((tool) => tool === key),
	);
	const at = listed.findIndex(([key, rule]) => key === "*" && asMap(rule)["*"]);
	const all = at < 0 ? undefined : asMap(listed[at]?.[1])["*"];
	const out: JsonObject = {
		[ANY_MCP]: all === undefined ? base : all === "deny" ? "deny" : "ask",
	};
	// The other names with "_" keep the answer they had: OpenCode's loop check, ours, and outside folders.
	if (all === "allow") out[again("doom_loop")] = "allow";
	if (gateway && (all === "allow" || (all === undefined && base === "ask")))
		out[again(`${gateway.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`)] = "allow";
	for (const [key, rule] of listed.slice(at + 1))
		if (key !== "*") out[again(key)] = rule;
	out[again("external_directory")] = externalDirectory;
	return out;
}

/** OPENCODE_PERMISSION, which OpenCode merges after every file and skips when it isn't JSON. */
function envRules(run: LevelRun): JsonObject {
	try {
		return { permission: JSON.parse(run.env.OPENCODE_PERMISSION ?? "{}") };
	} catch {
		return {};
	}
}

/**
 * A level's catch-all per tool, with the user's own patterns listed again after it on every agent:
 * OpenCode uses the last matching rule and merges this file after theirs in their key order (#809).
 */
export function opencodePermission(
	edit: "ask" | "allow",
	rest: "ask" | "allow",
	/** `mcpAsks`: in a watched run, the MCP tools the user added ask too. */
	opts: { mcpAsks?: boolean } = {},
): (user: JsonObject, run?: LevelRun) => JsonObject {
	const level: Record<(typeof OPENCODE_TOOLS)[number], string> = {
		edit,
		bash: rest,
		webfetch: rest,
		websearch: rest,
		external_directory: rest,
	};
	return (user, run) => {
		const top = isJsonObject(user.permission) ? user.permission : {};
		const agents = isJsonObject(user.agent) ? user.agent : {};
		const forAgent = (name: string) => {
			const own = agents[name];
			const rules =
				isJsonObject(own) && isJsonObject(own.permission) ? own.permission : {};
			return Object.fromEntries(
				OPENCODE_TOOLS.map((tool) => {
					const mine = rules[tool];
					if (OPENCODE_ACTION_ONLY.has(tool))
						return [
							tool,
							top[tool] === "deny" || mine === "deny" ? "deny" : level[tool],
						];
					// Their own map without "*" keeps its order, so the top-level catch-all stands in.
					const all =
						isJsonObject(mine) && !("*" in mine) ? {} : { "*": level[tool] };
					return [
						tool,
						{ ...all, ...userPatterns(top[tool]), ...userPatterns(mine) },
					];
				}),
			);
		};
		const names = new Set([...OPENCODE_AGENTS, ...Object.keys(agents)]);
		const permission: JsonObject = Object.fromEntries(
			OPENCODE_TOOLS.map((tool) => [
				tool,
				OPENCODE_ACTION_ONLY.has(tool) ? level[tool] : { "*": level[tool] },
			]),
		);
		const agent = Object.fromEntries(
			[...names].map((name) => [name, { permission: forAgent(name) }]),
		);
		if (!opts.mcpAsks || !run || run.unattended) return { permission, agent };
		const layers = [...run.layers, envRules(run)];
		const mine = rulesOf(layers);
		const outside = (rules: JsonObject, ours: JsonObject) =>
			mergeConfigPatch(rules, {
				external_directory: ours.external_directory,
			}).external_directory;
		// `explore` has no MCP tools of its own, so there the top-level ask goes back to a deny.
		const explore = rulesOf(
			layers.map((l) => (isJsonObject(l.agent) ? l.agent.explore : undefined)),
		);
		const exploreOurs = forAgent("explore");
		return {
			permission: {
				...mcpRules(mine, "ask", run.gateway, outside(mine, permission)),
				...permission,
			},
			agent: {
				...agent,
				explore: {
					permission: {
						...mcpRules(
							inOrder(mine, explore),
							"deny",
							run.gateway,
							outside(explore, exploreOurs),
						),
						...exploreOurs,
					},
				},
			},
		};
	};
}
