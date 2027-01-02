// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The launch plan: command, env and files for one agent run. Env layers, last wins:
 * the floor, the row's provider keys from the host, the user's stored values, the
 * row's own env, then the caller's overrides; refusals run over the result (#916).
 */
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve, win32 } from "node:path";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import { AgentHostError } from "./errors.js";
import { personEnv } from "./own-env.js";
import {
	type AccessLevel,
	AGENT_REGISTRY,
	type AgentDescriptor,
	type AgentId,
	type AgentRunEnv,
	isJsonObject,
	isSafeGatewayUrl,
	type JsonObject,
	loginEnvKeys,
	mergeConfigPatch,
	type ResolvedLevel,
	resolveLevel,
	type SessionRule,
	type SubagentLimitKey,
	type SubagentStopChoice,
	type UserSetup,
} from "./registry/index.js";
import {
	type IsolatablePlan,
	type Isolation,
	type IsolationContext,
	mergeIsolation,
	resolveIsolation,
} from "./registry/isolation.js";
import { programWithArgs } from "./registry/launch-args.js";
import { GATEWAY_RUN_FILE } from "./registry/row.js";

export interface SubagentLimits {
	depth?: number;
	concurrency?: number;
	/** What a stopped turn does with running sub-agents; each agent honours what it can (`subagentsOnStop`). */
	onStop?: SubagentStopChoice;
}

/** `value` set at `path` inside `obj`, the objects on the way created or copied. */
function setPath(
	obj: JsonObject,
	path: readonly string[],
	value: unknown,
): JsonObject {
	const [head, ...rest] = path;
	if (!head) return obj;
	const next = isJsonObject(obj[head]) ? (obj[head] as JsonObject) : {};
	return { ...obj, [head]: rest.length ? setPath(next, rest, value) : value };
}

/** The row's sub-agent keys for the limits set: env values, and patches to its config files. */
export function subagentLimitLayers(
	row: AgentDescriptor,
	limits: SubagentLimits | undefined,
	env: Readonly<Record<string, string>>,
): { env: Record<string, string>; files: Record<string, JsonObject> } {
	const out = {
		env: {} as Record<string, string>,
		files: {} as Record<string, JsonObject>,
	};
	const keys: [SubagentLimitKey | undefined, number | undefined][] = [
		[row.subagentLimits?.depth, limits?.depth],
		[row.subagentLimits?.concurrency, limits?.concurrency],
	];
	for (const [key, value] of keys) {
		if (!key || value === undefined) continue;
		if ("env" in key) out.env[key.env] = String(value);
		else if ("jsonEnv" in key) {
			const base = out.env[key.jsonEnv] ?? env[key.jsonEnv];
			out.env[key.jsonEnv] = JSON.stringify(
				setPath(userConfigEnv(key.jsonEnv, base), key.path, value),
			);
		} else
			out.files[key.configFile] = setPath(
				out.files[key.configFile] ?? {},
				key.path,
				value,
			);
	}
	return out;
}

/**
 * The `.exe` an npm `.cmd` shim runs, else `path`. The companion is handed to an adapter that
 * spawns it without a shell, and Node refuses a `.cmd` that way (CVE-2024-27980, #1013).
 */
export function shimTarget(
	path: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(path)) return path;
	let shim: string;
	try {
		shim = readFileSync(path, "utf8");
	} catch {
		return path;
	}
	const exe = [...shim.matchAll(/"%dp0%\\([^"]+\.exe)"/gi)]
		.map((m) => m[1] as string)
		.filter((rel) => !/^node\.exe$/i.test(rel))
		.at(-1);
	const target = exe && win32.join(win32.dirname(path), exe);
	return target && existsSync(target) ? target : path;
}

/**
 * Own-secret isolation: the child gets a bare-minimum shell env, never
 * the host's verbatim. Each agent's home and login variables come from its registry row.
 */
export const SAFE_ENV_ALLOWLIST: readonly string[] = [
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"TERM",
	"TMPDIR",
	"TZ",
	"PWD",
	// Behind a corporate proxy or private CA the agent cannot reach its provider without these (#633).
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"no_proxy",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"NODE_EXTRA_CA_CERTS",
	"REQUESTS_CA_BUNDLE",
	"XDG_CONFIG_HOME",
	...loginEnvKeys(),
];

export const GITHUB_TOKEN_VARS = [
	"GH_TOKEN",
	"GITHUB_TOKEN",
	"GH_ENTERPRISE_TOKEN",
	"GITHUB_ENTERPRISE_TOKEN",
] as const;

/** Which host variables reach the child before the row's keys. Products default to the denylist (#817); `allowlist` is the strict mode. */
export type EnvFloor =
	| { mode: "allowlist"; extraAllow?: readonly string[] }
	| {
			mode: "inherit-minus-own-secrets";
			/** The product's own secrets, by name and prefix; dropped from every layer, after overrides. */
			ownSecrets: { names?: readonly string[]; prefixes?: readonly string[] };
	  };

export interface LaunchPolicy {
	userSetup: UserSetup;
	floor?: EnvFloor;
	/** Names with these prefixes never reach the child, from any layer. */
	refuseEnvPrefixes?: readonly string[];
	/** These exact names never reach the child, from any layer, whatever the floor. */
	refuseEnvNames?: readonly string[];
}

/** What starts the agent: its binary on PATH, a shipped adapter, or a user-set command. */
export interface LaunchCommand {
	pathDirs?: readonly string[];
	command: string;
	args?: readonly string[];
	env?: Readonly<Record<string, string>>;
	shipped?: boolean;
	companionPath?: string;
	/** The user's own arguments for the agent's program; its row says how they reach one behind an adapter. */
	userArgs?: readonly string[];
}

export interface PlanLaunchInput {
	agent: AgentId;
	/** Absent: no level's overlay, as for a probe or a follow-up that keeps its session's mode. */
	level?: AccessLevel;
	policy: LaunchPolicy;
	launch: LaunchCommand;
	cwd: string;
	/** Per-run folder; the plan's config, data and gh folders live under it. */
	runDir: string;
	hostEnv: Readonly<Record<string, string | undefined>>;
	/** The user's stored values for this agent, decrypted by the product; they win over the host's. */
	stored?: Readonly<Record<string, string>>;
	/** The caller's last word, e.g. a custom model key. Still subject to every refusal. */
	overrides?: Readonly<Record<string, string>>;
	/** The loopback port and password for a row's `permissionServer`; without them it gets no session rules. */
	permissionServer?: { port: number; password: string };
	/** The product's MCP gateway; reaches the run only on a row with `gatewayDelivery` (#848). */
	gateway?: AgentRunEnv["gateway"];
	/**
	 * Shared servers for a row whose servers go in its run file, and the env their
	 * `${PL_SV_...}` references read; the file never holds a value (#1180 §3.3).
	 */
	runFile?: {
		servers: Record<string, Record<string, unknown>>;
		env: Record<string, string>;
	};
	/** Sub-agent limits the user set; each reaches only a row with a key for it (#1024 spec B). */
	subagents?: SubagentLimits;
	/** Swap the row's facts, as tests and a `local` command do. */
	descriptor?: AgentDescriptor;
	/** Applied last, in order (probe or clean, then project); throws `isolation-unavailable` when one cannot hold (#1180). */
	isolation?: readonly LaunchIsolation[];
	/** The agent CLI's version, for an isolation that holds only on some versions. */
	agentVersion?: string | null;
	isolationHost?: IsolationHost;
	/** An isolated agent instance's home (#1398): the host's credentials never reach it. */
	instanceHome?: string;
}

/** The machine an isolation reads policy files from; tests swap it. */
export type IsolationHost = Partial<
	Pick<IsolationContext, "read" | "platform" | "home">
>;

export interface LaunchIsolation {
	use: Isolation;
	/** MCP server names found in the agent's config files; each is turned off by name. */
	mcp: readonly string[];
}

/** A file's text, null when it does not exist; any other read error throws. */
function readIfThere(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
}

/** The context an isolation reads, on this machine unless `IsolationHost` swaps it. */
export function isolationContext(
	o: {
		runDir: string;
		env: Readonly<Record<string, string>>;
		mcp?: readonly string[];
		ours?: readonly string[];
		version?: string | null;
		cwd?: string;
	} & IsolationHost,
): IsolationContext {
	const read = o.read ?? readIfThere;
	const platform = o.platform ?? process.platform;
	return {
		mcp: o.mcp ?? [],
		ours: o.ours ?? [],
		env: o.env,
		runPath: (rel) => join(o.runDir, rel),
		platform,
		home: o.home ?? homedir(),
		read,
		version: o.version ?? null,
		...(o.cwd
			? {
					repoKeys: (files, key) =>
						repoKeys(o.cwd as string, platform, files, key, read),
				}
			: {}),
	};
}

/** The keys under `key` in each JSON file; a file that is missing or does not parse adds none. */
function repoKeys(
	cwd: string,
	platform: string,
	files: readonly string[],
	key: string,
	read: (path: string) => string | null,
): string[] {
	const sep = platform === "win32" ? "\\" : "/";
	return files.flatMap((f) => {
		try {
			const path = [cwd, ...f.split("/")].join(sep);
			const parsed: unknown = JSON.parse(read(path) ?? "{}");
			const at = isJsonObject(parsed) ? parsed[key] : null;
			return isJsonObject(at) ? Object.keys(at) : [];
		} catch {
			return [];
		}
	});
}

/**
 * `plan` with each isolation applied in order; its files land under `runDir`. Exported for a
 * caller that isolates a plan it already holds.
 */
export function isolateLaunch<
	P extends IsolatablePlan & { files: Record<string, string> },
>(
	plan: P,
	isolation: readonly LaunchIsolation[],
	o: {
		runDir: string;
		version?: string | null;
		ours?: readonly string[];
		cwd?: string;
	} & IsolationHost,
): P {
	let out = plan;
	for (const { use, mcp } of isolation) {
		const layer = resolveIsolation(
			[use],
			isolationContext({ ...o, mcp, env: out.env }),
		);
		if ("unavailable" in layer)
			throw new AgentHostError("isolation-unavailable", layer.unavailable);
		const files = Object.fromEntries(
			Object.entries(layer.files).map(([rel, content]) => [
				join(o.runDir, rel),
				content,
			]),
		);
		out = { ...mergeIsolation(out, layer), files: { ...out.files, ...files } };
	}
	return out;
}

export type EnvVarState = "not-set" | "key-set" | "from-environment";

export interface LaunchPlan {
	agent: AgentId;
	command: string;
	args: string[];
	cwd: string;
	env: Record<string, string>;
	/** Each variable the row reads or the user stored: Not set, Key set, or From environment. */
	envState: Record<string, EnvVarState>;
	level: ResolvedLevel | null;
	/** The level's rules and where to set them on each session, for a row with a `permissionServer`. */
	sessionRules?: {
		url: string;
		username: string;
		password: string;
		rules: SessionRule[];
		/** The row's names for an account's own limit. */
		limitReasons: readonly string[];
	};
	/** A refused ask ends the agent's turn as `cancelled`. */
	refusalEndsTurn?: true;
	/** What proves, before the first prompt, that `file` holds the level (engine `start-check.ts`). */
	startCheck?: {
		args: readonly string[];
		file: string;
		policies: readonly JsonObject[];
		action: string;
	};
	sessionMeta?: Record<string, unknown>;
	runEnv: AgentRunEnv;
	/** Absolute path → content; `writeLaunchFiles` writes them. */
	files: Record<string, string>;
	/** As `files`, for what the agent's adapter runs. */
	programs?: Record<string, string>;
	/** Empty folders the run needs. */
	dirs: string[];
}

/** Case-insensitive: Windows env names are, so `prismalens_x` reaches a child as `PRISMALENS_X`. */
function refusal(
	names: readonly string[] = [],
	prefixes: readonly string[] = [],
): (key: string) => boolean {
	const upNames = new Set(names.map((n) => n.toUpperCase()));
	const upPrefixes = prefixes.map((p) => p.toUpperCase());
	return (key) => {
		const up = key.toUpperCase();
		return upNames.has(up) || upPrefixes.some((p) => up.startsWith(p));
	};
}

function userConfigEnv(key: string, value: string | undefined): JsonObject {
	if (!value?.trim()) return {};
	try {
		const parsed: unknown = JSON.parse(value);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
			return parsed as JsonObject;
	} catch {}
	throw new AgentHostError(
		"bad-config-env",
		`${key} must hold a JSON object for the run's config to merge into it`,
	);
}

const majorOf = (version: string | null | undefined): number =>
	Number(/^v?(\d+)\.\d+\.\d+/.exec(version ?? "")?.[1] ?? 0);

/**
 * The config file the person's own variable names, to be written elsewhere: what the agent reads
 * against that file's folder, `{file:x}` and a plugin's `./x`, is made absolute.
 */
function userConfigFile(key: string, named: string, cwd: string): JsonObject {
	const path = resolve(cwd, named);
	const bad = (why: string) =>
		new AgentHostError(
			"bad-config-env",
			`${path}, the config file ${key} names, ${why}`,
		);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw bad("can't be read");
	}
	const errors: ParseError[] = [];
	const parsed: unknown = parseJsonc(text, errors, {
		allowTrailingComma: true,
	});
	if (errors.length || !isJsonObject(parsed))
		throw bad("must hold a JSON object");
	const from = dirname(path);
	// Forward slashes: a reference is read before the JSON is, so an escaped backslash would stay doubled.
	const absolute = (ref: string) => resolve(from, ref).replaceAll("\\", "/");
	const moved = (value: unknown, plugin: boolean): unknown => {
		if (typeof value === "string") {
			if (plugin && /^\.\.?[\\/]/.test(value)) return absolute(value);
			return value.replace(/\{file:([^}]+)\}/g, (all, ref: string) =>
				/^~/.test(ref.trim()) ? all : `{file:${absolute(ref.trim())}}`,
			);
		}
		if (Array.isArray(value)) return value.map((v) => moved(v, plugin));
		if (!isJsonObject(value)) return value;
		return Object.fromEntries(
			Object.entries(value).map(([key, v]) => [
				key,
				moved(v, plugin || key === "plugin" || key === "plugins"),
			]),
		);
	};
	return moved(parsed, false) as JsonObject;
}

/** A later layer wins. On Windows a name differing only in case is the same variable, and a child gets just one of them. */
function overlay(
	env: Record<string, string>,
	layer: Readonly<Record<string, string>>,
): void {
	for (const [key, value] of Object.entries(layer)) {
		if (process.platform === "win32") {
			const up = key.toUpperCase();
			for (const k of Object.keys(env))
				if (k !== key && k.toUpperCase() === up) delete env[k];
		}
		env[key] = value;
	}
}

/** `env[name]`; on Windows env names are case-insensitive, so `anthropic_base_url` is the same key. */
function envValue(
	env: Readonly<Record<string, string>>,
	name: string,
): string | undefined {
	if (env[name] !== undefined) return env[name];
	if (process.platform !== "win32") return undefined;
	const up = name.toUpperCase();
	for (const [key, value] of Object.entries(env))
		if (key.toUpperCase() === up) return value;
	return undefined;
}

function floorEnv(
	floor: EnvFloor,
	host: PlanLaunchInput["hostEnv"],
): Record<string, string> {
	const env: Record<string, string> = {};
	if (floor.mode === "inherit-minus-own-secrets") {
		const own = refusal(floor.ownSecrets.names, floor.ownSecrets.prefixes);
		for (const [key, value] of Object.entries(host))
			if (value !== undefined && !own(key)) env[key] = value;
		return env;
	}
	const allow = [...SAFE_ENV_ALLOWLIST, ...(floor.extraAllow ?? [])];
	for (const key of allow) {
		const value = host[key];
		if (value !== undefined) env[key] = value;
	}
	return env;
}

/** Whether a host variable gets past the policy's floor and refusals, before the row's own keys (#1398). */
export function hostNameReaches(policy: LaunchPolicy, name: string): boolean {
	const floor = policy.floor ?? { mode: "allowlist" };
	const own =
		floor.mode === "inherit-minus-own-secrets" ? floor.ownSecrets : {};
	const refused = refusal(
		[...(policy.refuseEnvNames ?? []), ...(own.names ?? [])],
		[...(policy.refuseEnvPrefixes ?? []), ...(own.prefixes ?? [])],
	);
	if (refused(name)) return false;
	if (floor.mode === "inherit-minus-own-secrets") return true;
	return [...SAFE_ENV_ALLOWLIST, ...(floor.extraAllow ?? [])].includes(name);
}

/** The env an isolated instance's side process, such as `--version`, gets: what the policy lets through, no `unset` name, its `dirs` set (#1398). */
export function instanceSideEnv(
	row: Pick<AgentDescriptor, "instanceCredentials">,
	home: string,
	policy: LaunchPolicy,
	hostEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const foreign = refusal(row.instanceCredentials?.unset ?? []);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(personEnv(hostEnv)))
		if (value !== undefined && !foreign(key) && hostNameReaches(policy, key))
			env[key] = value;
	for (const [key, rel] of Object.entries(row.instanceCredentials?.dirs ?? {}))
		env[key] = join(home, rel);
	return env;
}

export function planLaunch(input: PlanLaunchInput): LaunchPlan {
	const { policy } = input;
	if (policy.userSetup !== "inherit")
		throw new AgentHostError(
			"user-setup-unsupported",
			`userSetup "${policy.userSetup}" has no rows yet; it is decided with cloud work (#916)`,
		);
	const row = input.descriptor ?? AGENT_REGISTRY[input.agent];
	const host = personEnv(input.hostEnv);
	const stored = input.stored ?? {};
	const runFile =
		row.gatewayDelivery === "mcp-config-file" &&
		Object.keys(input.runFile?.servers ?? {}).length
			? input.runFile
			: undefined;
	const userArgs = input.launch.userArgs ?? [];
	const argsVia = row.launchArgsVia ?? "argv";
	const companion = input.launch.companionPath
		? shimTarget(input.launch.companionPath)
		: undefined;
	if (userArgs.length && argsVia === "program" && !companion)
		throw new AgentHostError(
			"launch-args-need-program",
			`${row.label} takes launch arguments only for a ${row.companionBinary} on this computer, and none was found.`,
		);
	const program =
		userArgs.length && argsVia === "program" && companion
			? programWithArgs(companion, userArgs)
			: null;
	const configDir = join(input.runDir, "config");
	const programPath = program ? join(configDir, program.name) : companion;
	const runEnv: AgentRunEnv = {
		configDir,
		dataDir: join(input.runDir, "home"),
		cwd: input.cwd,
		...(programPath ? { companionPath: programPath } : {}),
		...(program ? { userProgram: true } : {}),
		...(input.launch.shipped ? { shipped: true } : {}),
		...(input.gateway && row.gatewayDelivery ? { gateway: input.gateway } : {}),
		...(runFile ? { runFileServers: runFile.servers } : {}),
	};
	if (row.gatewayDelivery === "mcp-config-file" && (runEnv.gateway || runFile))
		runEnv.runFile = true;

	const own =
		policy.floor?.mode === "inherit-minus-own-secrets"
			? policy.floor.ownSecrets
			: {};
	const refused = refusal(
		[...(policy.refuseEnvNames ?? []), ...(own.names ?? [])],
		[...(policy.refuseEnvPrefixes ?? []), ...(own.prefixes ?? [])],
	);

	const instance = input.instanceHome ? row.instanceCredentials : undefined;
	// Unset, never blank: an empty credential still takes its place in the vendor's order.
	const foreign = refusal(instance?.unset ?? []);
	const env = floorEnv(policy.floor ?? { mode: "allowlist" }, host);
	for (const key of row.providerKeys) {
		const value = host[key];
		if (value !== undefined) env[key] = value;
	}
	for (const key of Object.keys(env)) if (foreign(key)) delete env[key];
	// The card says requests go to the host endpoint, so an allowlist floor keeps it too (#1398).
	const endpointName = instance?.endpoint;
	const hostEndpoint = endpointName
		? envValue(host as Readonly<Record<string, string>>, endpointName)
		: undefined;
	if (endpointName && hostEndpoint !== undefined)
		env[endpointName] = hostEndpoint;
	for (const layer of [stored, input.launch.env ?? {}]) overlay(env, layer);
	if (input.launch.pathDirs?.length)
		overlay(env, {
			PATH: [...input.launch.pathDirs, envValue(env, "PATH")]
				.filter(Boolean)
				.join(delimiter),
		});
	// The endpoint the child ends up with: overrides win, and a refused name is dropped.
	const endpoint = { ...env };
	overlay(endpoint, input.overrides ?? {});
	const endpointUrl = envValue(endpoint, "ANTHROPIC_BASE_URL");
	if (endpointUrl && !refused("ANTHROPIC_BASE_URL"))
		runEnv.anthropicBaseUrl = endpointUrl;
	overlay(env, row.acpEnv(runEnv));
	if (runFile) overlay(env, runFile.env);
	// After the user's own values, so a JSON env such as CODEX_CONFIG keeps what they set in it.
	const limits = subagentLimitLayers(row, input.subagents, env);
	for (const layer of [limits.env, input.overrides ?? {}]) overlay(env, layer);
	for (const [key, value] of Object.entries(row.envDefaults ?? {}))
		if (envValue(env, key) === undefined) env[key] = value;

	// A credential stored for this launch is its own; only the host's are foreign.
	const given = refusal([
		...Object.keys(stored),
		...(instance?.keyRequest &&
		row.providerKeys.some((key) => envValue(stored, key))
			? [instance.keyRequest]
			: []),
	]);
	for (const key of Object.keys(env))
		if (refused(key) || (foreign(key) && !given(key))) delete env[key];
	if (instance?.dirs && input.instanceHome)
		for (const [key, rel] of Object.entries(instance.dirs))
			env[key] = join(input.instanceHome, rel);
	Object.assign(env, program?.env);

	const dirs = [runEnv.configDir, runEnv.dataDir];
	// Only a row that reads the variable, or a user who stored it, is held to it; the host's value is inherited by every row.
	const gateway = envValue(env, "ANTHROPIC_BASE_URL");
	const readsGateway =
		row.providerKeys.includes("ANTHROPIC_BASE_URL") ||
		stored.ANTHROPIC_BASE_URL !== undefined;
	if (gateway && readsGateway && !isSafeGatewayUrl(gateway))
		throw new AgentHostError(
			"unsafe-gateway-url",
			`ANTHROPIC_BASE_URL must be https unless it points at this machine: ${gateway}`,
		);

	const envState: Record<string, EnvVarState> = {};
	const named = new Set([
		...row.providerKeys,
		...Object.keys(stored),
		...(row.configDir ? [row.configDir.envKey] : []),
	]);
	for (const key of named)
		envState[key] =
			stored[key] !== undefined && env[key] !== undefined
				? "key-set"
				: env[key] !== undefined && host[key] !== undefined
					? "from-environment"
					: "not-set";

	const level = input.level ? resolveLevel(input.agent, input.level) : null;
	let inline = row.configEnv
		? userConfigEnv(row.configEnv.key, env[row.configEnv.key])
		: {};
	const asks =
		row.policyFile &&
		level &&
		majorOf(input.agentVersion) >= row.policyFile.fromMajor
			? row.policyFile
			: null;
	const levelFile: Record<string, string> = {};
	let startCheck: LaunchPlan["startCheck"];
	if (asks && level?.level === "full-access") {
		inline = mergeConfigPatch(inline, asks.fullAccess);
		if (row.configEnv) env[row.configEnv.key] = JSON.stringify(inline);
	} else if (asks) {
		const file = join(runEnv.configDir, asks.file);
		const policies = asks.policies(
			input.gateway ? { gateway: input.gateway.name } : {},
		);
		const theirs = envValue(env, asks.pathEnv);
		const own = theirs ? userConfigFile(asks.pathEnv, theirs, input.cwd) : {};
		levelFile[file] = JSON.stringify(
			{
				...own,
				policies: [
					...(Array.isArray(own.policies) ? own.policies : []),
					...policies,
				],
			},
			null,
			2,
		);
		overlay(env, { [asks.pathEnv]: file, ...asks.env });
		startCheck = { ...asks.check, file, policies };
	}
	const server =
		!asks &&
		row.permissionServer &&
		level?.sessionRules &&
		input.permissionServer
			? { row: row.permissionServer, ...input.permissionServer }
			: null;
	if (server) env[server.row.passwordEnv] = server.password;
	const planned = Object.fromEntries(
		Object.entries(row.configFiles?.(runEnv) ?? {}).map(([rel, content]) => {
			const limit = limits.files[rel];
			return [
				rel,
				limit
					? JSON.stringify(
							mergeConfigPatch(JSON.parse(content) as JsonObject, limit),
							null,
							2,
						)
					: content,
			];
		}),
	);
	// The run file holds each shared server as env references; dcode expands them (#1180 §3.3).
	if (runFile) {
		const own = planned[GATEWAY_RUN_FILE];
		const servers = own
			? (JSON.parse(own) as { mcpServers: JsonObject }).mcpServers
			: {};
		planned[GATEWAY_RUN_FILE] = JSON.stringify({
			mcpServers: { ...runFile.servers, ...servers },
		});
	}
	if (row.configEnv && planned[row.configEnv.file] !== undefined) {
		const { file, key } = row.configEnv;
		const run = JSON.parse(planned[file] as string) as JsonObject;
		env[key] = JSON.stringify(mergeConfigPatch(inline, run));
		delete planned[file];
	}
	const files = {
		...levelFile,
		...Object.fromEntries(
			Object.entries(planned).map(([rel, content]) => [
				join(runEnv.configDir, rel),
				content,
			]),
		),
	};
	const sessionMeta = row.sessionMeta?.({
		...(input.subagents?.onStop
			? { subagentsOnStop: input.subagents.onStop }
			: {}),
		...(userArgs.length && argsVia === "sessionMeta"
			? { launchArgs: userArgs }
			: {}),
	});
	const built: LaunchPlan = {
		agent: input.agent,
		command: input.launch.command,
		args: [
			...(input.launch.args ?? []),
			...(argsVia === "argv" ? userArgs : []),
			...row.acpArgs(runEnv),
			...(server ? server.row.args(server.port) : []),
		],
		cwd: input.cwd,
		env,
		envState,
		level,
		...(server && level?.sessionRules
			? {
					sessionRules: {
						url: `http://127.0.0.1:${server.port}`,
						username: server.row.username,
						password: server.password,
						rules: level.sessionRules(
							input.gateway ? { gateway: input.gateway.name } : {},
						),
						limitReasons: server.row.limitReasons,
					},
				}
			: {}),
		...(asks ? { refusalEndsTurn: true as const } : {}),
		...(startCheck ? { startCheck } : {}),
		...(sessionMeta ? { sessionMeta } : {}),
		runEnv,
		files,
		...(program && programPath
			? { programs: { [programPath]: program.content } }
			: {}),
		dirs,
	};
	if (!input.isolation?.length) return built;
	return isolateLaunch(built, input.isolation, {
		runDir: input.runDir,
		cwd: input.cwd,
		version: input.agentVersion ?? null,
		ours: runEnv.gateway ? [runEnv.gateway.name] : [],
		...input.isolationHost,
	});
}

/** Creates the plan's folders and writes its files. */
export function writeLaunchFiles(
	plan: Pick<LaunchPlan, "files" | "programs" | "dirs" | "runEnv">,
): void {
	for (const dir of plan.dirs) mkdirSync(dir, { recursive: true });
	// A run file can hold the gateway bearer: owner-only whatever the umask (#848).
	mkdirSync(plan.runEnv.configDir, { recursive: true, mode: 0o700 });
	chmodSync(plan.runEnv.configDir, 0o700);
	for (const [path, content] of Object.entries(plan.files)) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content, { mode: 0o600 });
		chmodSync(path, 0o600);
	}
	for (const [path, content] of Object.entries(plan.programs ?? {})) {
		writeFileSync(path, content, { mode: 0o700 });
		chmodSync(path, 0o700);
	}
}
