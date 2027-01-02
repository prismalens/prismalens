// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { antigravity } from "./agents/antigravity.js";
import { claudeCode } from "./agents/claude-code.js";
import { codex } from "./agents/codex.js";
import { copilot } from "./agents/copilot.js";
import { cursor } from "./agents/cursor.js";
import { grok } from "./agents/grok.js";
import { local } from "./agents/local.js";
import { opencode } from "./agents/opencode.js";
import type { AgentFacts } from "./facts.js";
import type { HistorySpec } from "./history.js";
import type { Isolation, OutsideEntry } from "./isolation.js";
import type {
	AccessLevel,
	JsonObject,
	LevelFacts,
	ModeMechanism,
} from "./levels.js";

export const AGENT_IDS = [
	"opencode",
	"claude-code",
	"codex",
	"cursor",
	"antigravity",
	"copilot",
	"grok",
	"local",
] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** Per-run paths and facts a row's launch functions read. */
export interface AgentRunEnv {
	configDir: string;
	/** Empty per-run dir an agent can be pointed at for config it would otherwise read from the user's home. */
	dataDir: string;
	cwd: string;
	/** Absolute path of the row's `companionBinary` on PATH, when found. */
	companionPath?: string;
	/** The run starts the adapter the product ships, not one on PATH (#818). */
	shipped?: boolean;
	/** `companionPath` is a program written for this run that adds the user's launch arguments. */
	userProgram?: boolean;
	/** The product's MCP gateway and its per-run server name, set for a row with `gatewayDelivery` (#848). */
	gateway?: { url: string; token: string; name: string };
	/** Shared servers for a row's run file, each value an env reference (#1180 §3.3). */
	runFileServers?: Record<string, Record<string, unknown>>;
	/** Set by launch when a `mcp-config-file` row's run file holds the gateway or shared servers. */
	runFile?: true;
	/** The ANTHROPIC_BASE_URL the child gets from the host, stored and launch layers; unset when none. */
	anthropicBaseUrl?: string;
}

/**
 * Where an agent reads one sub-agent limit (#1024 spec B): an env var, a key inside a
 * JSON env var, or a key in one of the row's config files. Data, applied like `acpEnv`.
 */
export type SubagentLimitKey =
	| { env: string }
	| { jsonEnv: string; path: readonly string[] }
	| { configFile: string; path: readonly string[] };

/**
 * What happens to a turn's running in-session sub-agents when the user stops the turn
 * (#1101 cat 10, amendment 2026-11-13). Sub-agents are the agent's own helpers, never threads.
 */
export type SubagentStopChoice = "stop" | "finish";
export {
	GATEWAY_RUN_FILE,
	SUBAGENTS_ON_STOP_DEFAULT,
} from "./row.js";

/** One ACP `authenticate` method a row sends before `session/new`, when `env` names a set key or is absent. */
export interface AuthenticateMethod {
	methodId: string;
	env?: string;
	/** Sent though `initialize` does not list it: the agent takes a method it never advertises. */
	unlisted?: boolean;
}

/** The first of the row's methods that applies under `env`; null when it has none. */
export function authenticateMethod(
	row: Pick<AgentDescriptor, "authenticate">,
	env: Readonly<Record<string, string | undefined>>,
): AuthenticateMethod | null {
	return row.authenticate?.find((m) => !m.env || !!env[m.env]?.trim()) ?? null;
}

/** Whether `method` goes out: the agent listed it in `initialize`, or the row marks it unlisted. */
export function sendsAuthenticate(
	method: Pick<AuthenticateMethod, "methodId" | "unlisted">,
	listed: readonly { id: string }[] | null | undefined,
): boolean {
	return (
		method.unlisted === true || !!listed?.some((m) => m.id === method.methodId)
	);
}

/** The models an agent's endpoint serves; `note` says why the list could not be narrowed. */
export interface ServedModels {
	models: { id: string; name: string; description?: string }[];
	note?: string;
}

export interface ServedModelsContext {
	env: Readonly<Record<string, string | undefined>>;
	/** The model the agent reported as current. */
	current: string | null;
	/** A file's text under the agent's `configDir`, null when missing. */
	readConfig: (file: string) => Promise<string | null>;
}

export interface AgentDescriptor {
	id: AgentId;
	label: string;
	/** Binary looked up on PATH; empty for `local`, whose command the user sets. */
	binary: string;
	/** The vendor's own CLI the adapter drives, when it is a separate install. */
	companionBinary?: string;
	/** The npm package of the ACP adapter a product may ship for this agent (#818). */
	adapterPackage?: string;
	/** argv for `binary` that starts an ACP server on stdio in `cwd`. */
	acpArgs: (env: AgentRunEnv) => string[];
	/** Env vars the host sets on the child; Settings refuses them as stored values. */
	acpEnv: (env: AgentRunEnv) => Record<string, string>;
	/** Env vars set only where the host, the user and the overrides left them unset. */
	envDefaults?: Readonly<Record<string, string>>;
	/** How long the agent may take to list an endpoint's models after its first `session/new`; null, no wait. */
	modelDiscoveryWaitMs?: (
		env: Readonly<Record<string, string | undefined>>,
	) => number | null;
	/** Files written under configDir before the run. */
	configFiles?: (env: AgentRunEnv) => Record<string, string>;
	/** This config file goes inline in the env key instead, merged over a value the user set there. */
	configEnv?: { file: string; key: string };
	/** The agent's own HTTP server, started beside ACP on loopback, that takes a level's session rules. */
	permissionServer?: {
		args: (port: number) => string[];
		/** The env var holding the server's password; the user name is `username`. */
		passwordEnv: string;
		username: string;
		/** Its names, in a retry it waits out, for an account's own limit rather than a passing refusal. */
		limitReasons: readonly string[];
	};
	/**
	 * From `fromMajor` a level is held by asks instead: below Full access every tool asks, by a config
	 * file whose path goes in `pathEnv`, and a check proves it before the first prompt.
	 */
	policyFile?: {
		fromMajor: number;
		file: string;
		pathEnv: string;
		policies: (run: { gateway?: string }) => JsonObject[];
		/** Set with the file. */
		env: Readonly<Record<string, string>>;
		/** Merged into `configEnv` at Full access, which gets no file. */
		fullAccess: JsonObject;
		/** argv of the agent's own server the check asks, and the policy action it reads. */
		check: { args: readonly string[]; action: string };
	};
	/** The agent ignores ACP `mcpServers`; the gateway goes in a run file instead (#848). */
	gatewayDelivery?: "mcp-config-file";
	/** `_meta` on ACP `session/new`; it may follow the user's sub-agent stop choice. */
	sessionMeta?: (o?: {
		subagentsOnStop?: SubagentStopChoice;
		launchArgs?: readonly string[];
	}) => Record<string, unknown>;
	/**
	 * How the user's launch arguments reach the agent's own program: on its command line (the
	 * default), through its adapter's `sessionMeta`, or by a program that adds them.
	 */
	launchArgsVia?: "argv" | "sessionMeta" | "program";
	/** Why these launch arguments can't be passed on; absent, any can. */
	refuseLaunchArgs?: (args: readonly string[]) => string | null;
	/** Merged over `sessionMeta` when the CLI is new enough for its `serversOverStdin` fact. */
	serversOverStdinMeta?: Record<string, unknown>;
	/** What PrismaLens relies on this agent to do, each with the versions it was checked on; absent, nothing. */
	facts?: AgentFacts;
	/** Each permission level on this agent (#673 w21 ruling 2026-10-10). */
	levels: Record<AccessLevel, LevelFacts>;
	/** The agent's own mode that reviews its actions at Auto; null when PrismaLens can select none, so the agent doesn't offer Auto. */
	autoReviewer: { mode: string } | null;
	/** The agent's own display name for each mode id a level uses, so no product shows a made-up label (#907). */
	modeNames: Readonly<Record<string, string>>;
	modeMechanism: ModeMechanism;
	/** Modes the agent runs under its OS sandbox with no network, per its source; a probe still decides `enforced`. */
	sandboxedModes?: readonly string[];
	/** `acp`: the session's own `model` config option; `unsupported`: a set model refuses the run. */
	modelVia: "acp" | "unsupported";
	/** Narrows the agent's offered models to what its configured endpoint serves; null when it uses the vendor's. */
	servedModels?: (
		offered: readonly { id: string; name: string }[],
		ctx: ServedModelsContext,
	) => Promise<ServedModels | null>;
	/** ACP `authenticate` methods, first match wins; absent, the agent signs itself in (#1235). */
	authenticate?: readonly AuthenticateMethod[];
	/** Its handshake answers signed out: credentials are checked at the first prompt turn. */
	signInAtFirstTurn?: boolean;
	/** The host env var naming the model the agent runs when the host sets none. */
	envModelKey?: string;
	/** The env var that adds one model id to the agent's own list (#673 w57). */
	customModelEnvKey?: string;
	/** Provider env vars this agent reads from the host (an allowlist, never a wildcard). */
	providerKeys: readonly string[];
	/** The env var naming the agent's own config folder (#907). */
	configDir?: { envKey: string; shownDefault: string };
	/**
	 * Env vars that move its home or saved login. Every launch floor passes them, and a stored
	 * one leaves Sign in to the copied hint (#1171).
	 */
	loginEnvKeys?: readonly string[];
	/**
	 * The agent's own files that change which models it offers; an edit drops the kept list.
	 * `{configDir}` is the folder above (or its default), `{xdgConfig}` XDG_CONFIG_HOME or ~/.config.
	 */
	modelConfigFiles?: readonly string[];
	/**
	 * How an isolated instance gets its own home (#1398): `configDir` points the env var above at it;
	 * `dataDir` leaves config alone and only `instanceCredentials.dirs` point into it.
	 * Absent, only the user's own external login runs.
	 */
	instanceHome?: "configDir" | "dataDir";
	/**
	 * An isolated instance signs in on its own (#1398): `unset` never reaches it from the host, in
	 * any letter case, and each `dirs` key is set to that folder under its home. `endpoint` is the
	 * host variable that routes its requests elsewhere: inherited, and shown on its card.
	 */
	instanceCredentials?: {
		unset: readonly string[];
		/** A name in `unset` the agent needs to use a provider key, kept when the launch stores one. */
		keyRequest?: string;
		dirs?: Readonly<Record<string, string>>;
		endpoint?: string;
		/** The card's line on what the instance keeps of the user's setup. */
		note?: string;
		/** Host names that still reach it after `unset`, listed on the card. */
		reaching?: RegExp;
		/** The versions the isolation is known to hold for; outside `range` the card shows `refusal` with `<v>` filled in, and a run is refused. */
		versions?: { range: string; refusal: string };
		/** How the agent names an instance's token outside its home: the start of the name, which a per-home suffix may follow. Named on removal, never deleted. */
		keychain?: { platform: NodeJS.Platform; entry: string };
	};
	/** The agent's documented keys for in-session sub-agent limits; absent, the agent sets its own. */
	subagentLimits?: {
		depth?: SubagentLimitKey;
		concurrency?: SubagentLimitKey;
	};
	/** How a health check turns off the user's and repo's hooks and MCP servers; absent, no background pass launches it (#1180 R1). */
	probeIsolation?: Isolation;
	/** The `Clean profile` switches: skip the user's hooks and plugins, keep the sign-in (#1180 §3.4). */
	cleanProfile?: Isolation;
	/** Leaves the person's own entries for PrismaLens's outside address out of a thread; absent, they load. */
	leaveOut?: (entries: readonly OutsideEntry[]) => Isolation;
	/** Reads the folders the user worked in from the agent's local history, with `history/<id>.ts` (#1239); absent, it is not scanned. */
	history?: HistorySpec;
}

/** A finished run can be reopened with session/load or session/resume (#747). */
export const reopens = (row: Pick<AgentDescriptor, "facts">): boolean =>
	row.facts?.loadSession.value === true;

/** Every agent row, one file each under `agents/`; `registry.test.ts` holds this list to that folder. */
export const AGENT_ROWS = [
	opencode,
	claudeCode,
	codex,
	cursor,
	antigravity,
	copilot,
	grok,
	local,
] as const satisfies readonly AgentDescriptor[];

export const AGENT_REGISTRY: Readonly<Record<AgentId, AgentDescriptor>> =
	Object.fromEntries(
		AGENT_ROWS.map((r): [AgentId, AgentDescriptor] => [r.id, r]),
	) as Record<AgentId, AgentDescriptor>;

/** Every row's `loginEnvKeys`, once each. */
export const loginEnvKeys = (): string[] => [
	...new Set(
		Object.values(AGENT_REGISTRY).flatMap((r) => r.loginEnvKeys ?? []),
	),
];

// Functions, not constants: a browser bundle that never calls them carries none of it (#1239).
/** The rows with a history reader: the agents a project import scans (#1239). */
export const historyRows = (): (AgentDescriptor & { history: HistorySpec })[] =>
	AGENT_ROWS.filter(
		(r): r is (typeof AGENT_ROWS)[number] & { history: HistorySpec } =>
			"history" in r && r.history !== undefined,
	);

/** Every env var that moves a history root: a GUI-launched app reads them from the login shell. */
export const historyEnvKeys = (): string[] => [
	...new Set(historyRows().flatMap((r) => r.history.env)),
];
