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
/** Every permission name OpenCode 1.19.6 checks for its built-in tools and agents (core permission/). */
const OPENCODE_PERMISSIONS = [
	...OPENCODE_TOOLS,
	"read",
	"glob",
	"grep",
	"list",
	"task",
	"todowrite",
	"todoread",
	"lsp",
	"skill",
	"question",
	"codesearch",
	"doom_loop",
];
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

/** The names an older `tools` switch may use for the one `edit` permission. */
const EDIT_NAMES = new Set(["write", "patch"]);

/** A config's `permission`, after its older `tools` switches, as OpenCode reads the two together. */
function rulesOf(scopes: readonly unknown[]): JsonObject {
	const tools: JsonObject = {};
	let permission: JsonObject = {};
	for (const scope of scopes) {
		if (!isJsonObject(scope)) continue;
		if (isJsonObject(scope.tools))
			for (const [tool, on] of Object.entries(scope.tools))
				tools[EDIT_NAMES.has(tool) ? "edit" : tool] = on ? "allow" : "deny";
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

type Rule = [pattern: string, rule: unknown];

/** Whether `wide` matches all that `narrow` does. OpenCode lets "x *" match "x" alone. */
function covers(wide: string, narrow: string): boolean {
	const source = wide
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, "[^*]")
		.replace(/ \.\*$/, "( .*)?");
	return new RegExp(`^${source}$`, "s").test(narrow);
}

/** Whether some text matches both patterns. */
function meets(a: string, b: string): boolean {
	const [x, y] = [a, b].map((p) => p.replace(/ \*$/, "*")) as [string, string];
	// reach[j]: the part of x read so far and y's first j characters can match one text.
	let reach = Array.from({ length: y.length + 1 }, (_, j) =>
		/^\**$/.test(y.slice(0, j)),
	);
	for (const c of x) {
		const next = [c === "*" && !!reach[0]];
		for (let j = 1; j <= y.length; j++) {
			const d = y[j - 1];
			next[j] =
				c === "*" || d === "*"
					? !!reach[j] || !!next[j - 1]
					: !!reach[j - 1] && (c === d || c === "?" || d === "?");
		}
		reach = next;
	}
	return !!reach[y.length];
}

/**
 * `own`, whose first rule is the catch-all, then `project`'s rules, the last match winning. A project
 * can only tighten: its allow gives back our own answer, where an earlier rule of its had changed it.
 */
function tightened(
	own: readonly Rule[],
	project: readonly Rule[],
	/** The patterns a given-back catch-all rule goes in under. */
	narrow: (pattern: string) => string[] = (p) => [p],
): Rule[] {
	const out = [...own];
	let changed = false;
	const denies: string[] = [];
	for (const [pattern, rule] of project) {
		const action = asMap(rule)["*"];
		if (action === "deny") {
			out.push([pattern, "deny"]);
			denies.push(pattern);
		} else if (action === "ask" || (action === "allow" && changed)) {
			// A project deny the replay reaches past `pattern` to undo goes in again after it.
			const again = new Set<string>();
			// A deny given back whole reaches past `pattern`, so the user's later rules it meets follow it.
			const whole: string[] = [];
			own.forEach(([mine, ownRule], i) => {
				const answer = asMap(ownRule)["*"];
				const on =
					i === 0 || covers(mine, pattern)
						? pattern
						: covers(pattern, mine) ||
								(answer === "deny" && meets(mine, pattern)) ||
								whole.some((wide) => meets(wide, mine))
							? mine
							: null;
				if (!on || !answer) return;
				if (on === mine && !covers(pattern, mine)) whole.push(mine);
				const asks = action === "ask" && answer !== "deny";
				if (on === mine && !covers(pattern, mine) && answer !== "deny") {
					const undone = denies.filter((d) => meets(d, mine));
					for (const d of undone) again.add(d);
				}
				const given = asks && meets(on, pattern) ? "ask" : answer;
				for (const spelled of i === 0 ? narrow(on) : [on])
					out.push([spelled, given]);
			});
			for (const d of again) out.push([d, "deny"]);
		}
		changed ||= action === "deny" || action === "ask";
	}
	return out;
}

/** `pattern` narrowed to MCP names: one of its "*" must span the "_" (`read*` gives `read*_*`). */
function mcpOnly(pattern: string): string[] {
	if (pattern.includes("_")) return [pattern];
	return [...pattern.matchAll(/\*/g)].map(
		({ index }) => `${pattern.slice(0, index)}*_*${pattern.slice(index + 1)}`,
	);
}

/** Sets `key` after every other key of `map`. */
function putLast(map: JsonObject, key: string, value: unknown): void {
	delete map[key];
	map[key] = value;
}

/**
 * `base` for every MCP tool, then the user's rules, then the project's; the last match wins.
 * A "*" names no server, so the user's allow there asks, as it does for a built-in tool.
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
	const own: Rule[] = [
		["*", all === undefined ? base : all === "deny" ? "deny" : "ask"],
	];
	// The other names with "_" keep the answer they had: OpenCode's loop check, ours, and outside folders.
	if (all === "allow") own.push(["doom_loop", "allow"]);
	if (gateway && (all === "allow" || (all === undefined && base === "ask")))
		own.push([`${gateway.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`, "allow"]);
	own.push(...listed.slice(at + 1).filter(([key]) => key !== "*"));

	const out = tightened(own, named(project), mcpOnly);
	out.push(["external_directory", externalDirectory]);

	// OpenCode's merge leaves a key a file already has in its old place, so each goes in under a
	// spelling no file uses: "x *" also matches "x", and "**" is "*".
	const taken = new Set([...Object.keys(user), ...Object.keys(project)]);
	const placed: JsonObject = {};
	for (const [pattern, rule] of out) {
		let spelled = pattern === "*" ? ANY_MCP : pattern;
		while (spelled.includes("*") && taken.has(`${spelled} *`))
			spelled = spelled.replace("*", "**");
		putLast(placed, `${spelled} *`, rule);
	}
	return placed;
}

/**
 * `ours` for each built-in tool the project has a deny for, or an allow our merge would leave last,
 * with the project's denies after it. Only a deny counts: the level answers the rest.
 */
function builtInRules(
	ours: JsonObject,
	level: JsonObject,
	project: JsonObject,
	user: JsonObject,
): JsonObject {
	const placed: JsonObject = {};
	for (const tool of OPENCODE_TOOLS) {
		const theirs = Object.entries(project)
			.filter(([key]) => covers(key, tool))
			.flatMap(([, rule]) => Object.entries(asMap(rule)))
			.map(([on, action]): Rule => [on, action === "ask" ? "allow" : action]);
		if (!theirs.length) continue;
		// A spelling of the tool's name no file uses, so OpenCode's merge leaves this map last.
		const taken = (k: string) => k in project || k in user;
		// A "?" spelling that also names another permission would carry this tool's rules to it.
		const alone = (k: string) =>
			!OPENCODE_PERMISSIONS.some((name) => name !== tool && covers(k, name));
		let key = `${tool} *`;
		for (let at = tool.length - 1; taken(key) && at >= 0; at--)
			key = `${tool.slice(0, at).padEnd(tool.length, "?")} *`;
		// With no safe spelling left, the tool's own key: an agent's map comes after every top-level rule.
		if (taken(key) || !alone(key)) key = tool;
		// A "?" spelling matches other names too, so there it may only tighten.
		const exact = key === `${tool} *` || key === tool;
		const map: JsonObject = {};
		const own = { "*": level[tool], ...asMap(ours[tool]) };
		for (const [pattern, action] of tightened(Object.entries(own), theirs))
			if (exact || action !== "allow") putLast(map, pattern, action);
		placed[key] = map;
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
		const layers = run ? [...run.layers, { config: envRules(run) }] : [];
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
		// Each layer's scalar `permission` reads as a catch-all before the merge, as OpenCode does.
		const top = run
			? scoped().user
			: isJsonObject(user.permission)
				? user.permission
				: {};
		const agents = isJsonObject(user.agent) ? user.agent : {};
		const forAgent = (name: string) => {
			const own = agents[name];
			const rules = run
				? scoped(name).user
				: isJsonObject(own) && isJsonObject(own.permission)
					? own.permission
					: {};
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
		if (!run) return { permission, agent };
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
		const asks = opts.mcpAsks && !run.unattended;
		// OPENCODE_PERMISSION merges last, but a key already present keeps its place: "*" goes first.
		const env = asMap(envRules(run).permission ?? {});
		const first = "*" in env ? { "*": env["*"] } : {};
		const result = {
			permission: asks
				? { ...first, ...block(everyone, permission, "ask") }
				: permission,
			agent,
		};
		for (const name of asks ? new Set(["explore", ...ruledAgents]) : []) {
			const own = scoped(name);
			const ruled =
				Object.keys(own.project).length || Object.keys(own.user).length;
			if (name !== "explore" && !ruled) continue;
			const base = name === "explore" ? "deny" : "ask";
			agent[name] = { permission: block(own, forAgent(name), base, everyone) };
		}
		const guard = (
			map: JsonObject,
			ours: JsonObject,
			{ user, project }: ReturnType<typeof scoped>,
		) => {
			const rules = builtInRules(ours, level, project, user);
			for (const [key, rule] of Object.entries(rules)) putLast(map, key, rule);
			return Object.keys(rules);
		};
		// At the top for an agent this config can't name, such as one from a Markdown file.
		guard(result.permission, forAgent(""), everyone);
		for (const name of new Set([...names, ...ruledAgents])) {
			const ours = forAgent(name);
			agent[name] ??= { permission: ours };
			const own = scoped(name);
			const user = inOrder(everyone.user, own.user);
			const project = inOrder(everyone.project, own.project);
			const placed = guard(agent[name].permission, ours, { user, project });
			// The agent's own key that also names a tool, such as "*", sits after the tool's key under the merge.
			for (const tool of OPENCODE_TOOLS) {
				const key = `${tool} *`;
				const hidden = Object.keys(own.user).some(
					(k) => k !== tool && covers(k, tool),
				);
				if (!hidden || placed.some((k) => covers(k, tool))) continue;
				if (!(key in user || key in project))
					putLast(agent[name].permission, key, ours[tool]);
			}
		}
		return result;
	};
}
