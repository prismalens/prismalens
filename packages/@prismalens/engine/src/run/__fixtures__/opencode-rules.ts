// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Evaluates the config a run hands OpenCode the way OpenCode 1.19.6 does. */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mergeConfigPatch } from "@prismalens/config/harness";
import { prepareRunEnv } from "../investigate.js";

export type Json = Record<string, unknown>;

const roots: string[] = [];
/** Each spec runs this in its own `afterEach`. */
export function removeSandboxes(): void {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
}

export type Level = "supervised" | "auto-edits" | "auto" | "full-access";

export interface Setup {
	level?: Level;
	unattended?: boolean;
	/** Paths relative to the sandbox root, which holds `home/` and the git repo `repo/`. */
	files?: Record<string, Json>;
	cwd?: string;
	env?: (root: string) => Record<string, string>;
}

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

export function prepare({
	level = "supervised",
	unattended,
	files = {},
	cwd = "repo",
	env,
}: Setup) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pl-oc-asks-")));
	roots.push(root);
	for (const dir of ["home/.config", "repo/.git", "run", cwd])
		mkdirSync(join(root, dir), { recursive: true });
	for (const [path, config] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), JSON.stringify(config), "utf8");
	}
	const home = join(root, "home");
	const hostEnv = {
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		...env?.(root),
	};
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

const isObject = (v: unknown): v is Json =>
	!!v && typeof v === "object" && !Array.isArray(v);
/** A string permission is `{"*": action}`, applied to each layer as it loads. */
export const rules = (permission: unknown): Json =>
	typeof permission === "string"
		? { "*": permission }
		: isObject(permission)
			? permission
			: {};

/** The older `tools` map as rules; write, edit and patch are one `edit` permission. */
const legacy = (tools: unknown): Json =>
	Object.fromEntries(
		Object.entries(isObject(tools) ? tools : {}).map(([name, on]) => [
			["write", "edit", "patch"].includes(name) ? "edit" : name,
			on ? "allow" : "deny",
		]),
	);

function loadAgent(agent: Json): Json {
	if (agent.permission === undefined && agent.tools === undefined) return agent;
	return {
		...agent,
		permission: mergeConfigPatch(legacy(agent.tools), rules(agent.permission)),
	};
}

export function load(config: Json): Json {
	const agents = isObject(config.agent) ? config.agent : null;
	return {
		...config,
		...(config.permission === undefined
			? {}
			: { permission: rules(config.permission) }),
		...(agents
			? {
					agent: Object.fromEntries(
						Object.entries(agents as Record<string, Json>).map(([name, a]) => [
							name,
							loadAgent(a),
						]),
					),
				}
			: {}),
	};
}

/** OpenCode 1.19.6's config layers, lowest first, read from the env the child gets. */
function mergedConfig({
	env,
	root,
	cwd,
	home,
}: ReturnType<typeof prepare>): Json {
	const both = (dir: string) => [
		join(dir, "opencode.json"),
		join(dir, "opencode.jsonc"),
	];
	const xdg = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
	const up = [cwd];
	while (!existsSync(join(up[0] as string, ".git")) && up[0] !== root)
		up.unshift(dirname(up[0] as string));
	const paths = [
		join(xdg, "config.json"),
		...both(xdg),
		...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
		...up.flatMap(both),
		...[...up].reverse().flatMap((d) => both(join(d, ".opencode"))),
		...both(join(home, ".opencode")),
		...(env.OPENCODE_CONFIG_DIR ? both(env.OPENCODE_CONFIG_DIR) : []),
	];
	const layers = paths
		.filter((p) => existsSync(p))
		.map((p) => readFileSync(p, "utf8"));
	if (env.OPENCODE_CONFIG_CONTENT) layers.push(env.OPENCODE_CONFIG_CONTENT);
	const merged = layers.reduce<Json>(
		(acc, text) => mergeConfigPatch(acc, load(JSON.parse(text))),
		{},
	);
	const permission = env.OPENCODE_PERMISSION
		? mergeConfigPatch(
				rules(merged.permission),
				rules(JSON.parse(env.OPENCODE_PERMISSION)),
			)
		: rules(merged.permission);
	return {
		...merged,
		permission: mergeConfigPatch(legacy(merged.tools), permission),
	};
}

function wildcard(input: string, pattern: string): boolean {
	let source = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
	return new RegExp(`^${source}$`, "s").test(input);
}

const DEFAULTS: Json = {
	"*": "allow",
	doom_loop: "ask",
	external_directory: { "*": "ask" },
};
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

export function verdict(
	setup: Setup,
	agent: string,
	permissionName: string,
	input = "*",
): unknown {
	const config = mergedConfig(prepare(setup));
	const own = (config.agent as Record<string, Json> | undefined)?.[agent]
		?.permission;
	const lists = [
		DEFAULTS,
		...(agent === "explore" ? [EXPLORE] : []),
		rules(config.permission),
		rules(own),
	];
	const matching = lists
		.flatMap((list) => Object.entries(list))
		.flatMap(([name, value]) =>
			Object.entries(isObject(value) ? value : { "*": value }).map(
				([pattern, action]) => ({ name, pattern, action }),
			),
		)
		.filter(
			(r) => wildcard(permissionName, r.name) && wildcard(input, r.pattern),
		);
	return matching.at(-1)?.action;
}
