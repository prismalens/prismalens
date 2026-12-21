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

/** Whether `wide` matches every name `narrow` does; any MCP tool's name matches ANY_MCP. */
function covers(wide: string, narrow: string): boolean {
	if (wide === ANY_MCP) return true;
	const source = wide
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, "[^*]");
	return new RegExp(`^${source}$`, "s").test(narrow);
}

/** `pattern` narrowed to MCP names: one of its "*" must span the "_" (`read*` gives `read*_*`). */
function mcpOnly(pattern: string): string[] {
	if (pattern.includes("_")) return [pattern];
	return [...pattern.matchAll(/\*/g)].map(
		({ index }) => `${pattern.slice(0, index)}*_*${pattern.slice(index + 1)}`,
	);
}

/**
 * `base` for every MCP tool, then the user's rules, then the project's; the last match wins.
 * A "*" names no server, so the user's allow there asks, as it does for a built-in tool. A project
 * rule can only tighten: its allow gives back the user's own answer.
 */
function mcpRules(
	user: JsonObject,
	project: JsonObject,
	base: "ask" | "deny",
	gateway: string | undefined,
	externalDirectory: unknown,
): JsonObject {
	const named = (rules: JsonObject) =>
		// An MCP tool's name is "server_tool", so a key without "_" or a wildcard names none.
		Object.entries(rules).filter(
			([key]) =>
				/[_*?]/.test(key) && !OPENCODE_TOOLS.some((tool) => tool === key),
		);
	const listed = named(user);
	const at = listed.findIndex(([key, rule]) => key === "*" && asMap(rule)["*"]);
	const all = at < 0 ? undefined : asMap(listed[at]?.[1])["*"];
	const own: [pattern: string, rule: unknown][] = [
		[ANY_MCP, all === undefined ? base : all === "deny" ? "deny" : "ask"],
	];
	// The other names with "_" keep the answer they had: OpenCode's loop check, ours, and outside folders.
	if (all === "allow") own.push(["doom_loop", "allow"]);
	if (gateway && (all === "allow" || (all === undefined && base === "ask")))
		own.push([`${gateway.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`, "allow"]);
	own.push(...listed.slice(at + 1).filter(([key]) => key !== "*"));

	const out = [...own];
	let tightened = false;
	for (const [key, rule] of named(project)) {
		const action = asMap(rule)["*"];
		const pattern = key === "*" ? ANY_MCP : key;
		if (action === "deny") out.push([pattern, "deny"]);
		else if (action === "ask" || (action === "allow" && tightened))
			for (const [mine, ownRule] of own) {
				const answer = asMap(ownRule)["*"];
				const on = covers(mine, pattern)
					? pattern
					: covers(pattern, mine)
						? mine
						: null;
				if (on && answer)
					for (const spelled of mine === ANY_MCP ? mcpOnly(on) : [on])
						out.push([
							spelled,
							action === "ask" && answer !== "deny" ? "ask" : answer,
						]);
			}
		tightened ||= action === "deny" || action === "ask";
	}
	out.push(["external_directory", externalDirectory]);

	// OpenCode's merge leaves a key a file already has in its old place, so each goes in under a
	// spelling no file uses: "x *" also matches "x", and "**" is "*".
	const taken = new Set([...Object.keys(user), ...Object.keys(project)]);
	const placed: JsonObject = {};
	for (const [pattern, rule] of out) {
		let spelled = pattern;
		while (spelled.includes("*") && taken.has(`${spelled} *`))
			spelled = spelled.replace("*", "**");
		delete placed[`${spelled} *`];
		placed[`${spelled} *`] = rule;
	}
	return placed;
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
		const agent: Record<string, { permission: JsonObject }> =
			Object.fromEntries(
				[...names].map((name) => [name, { permission: forAgent(name) }]),
			);
		if (!opts.mcpAsks || !run || run.unattended) return { permission, agent };
		const layers = [...run.layers, { config: envRules(run) }];
		/** The user's rules and the project's: the top-level ones, then agent `name`'s. */
		const scoped = (name?: string) => {
			const read = (project: boolean) =>
				rulesOf(
					layers
						.filter((layer) => !!layer.project === project)
						.map(({ config }) =>
							name === undefined
								? config
								: isJsonObject(config.agent)
									? config.agent[name]
									: undefined,
						),
				);
			return { user: read(false), project: read(true) };
		};
		const everyone = scoped();
		const block = (
			own: ReturnType<typeof scoped>,
			ours: JsonObject,
			base: "ask" | "deny",
			above: ReturnType<typeof scoped> = { user: {}, project: {} },
		): JsonObject => ({
			...mcpRules(
				inOrder(above.user, own.user),
				inOrder(above.project, own.project),
				base,
				run.gateway,
				mergeConfigPatch(mergeConfigPatch(own.user, own.project), {
					external_directory: ours.external_directory,
				}).external_directory,
			),
			...ours,
		});
		const ruledAgents = run.layers.flatMap(({ config }) =>
			isJsonObject(config.agent) ? Object.keys(config.agent) : [],
		);
		// An agent's rules come after the top-level ones, so one given rules gets the block again.
		// `explore` has no MCP tools of its own, so there the top-level ask goes back to a deny.
		for (const name of new Set(["explore", ...ruledAgents])) {
			const own = scoped(name);
			const ruled =
				Object.keys(own.project).length || Object.keys(own.user).length;
			if (name !== "explore" && !ruled) continue;
			const ours = forAgent(name);
			const base = name === "explore" ? "deny" : "ask";
			agent[name] = { permission: block(own, ours, base, everyone) };
		}
		// OPENCODE_PERMISSION merges last, but a key already present keeps its place: "*" goes first.
		const env = asMap(envRules(run).permission ?? {});
		const first = "*" in env ? { "*": env["*"] } : {};
		return {
			permission: { ...first, ...block(everyone, permission, "ask") },
			agent,
		};
	};
}
