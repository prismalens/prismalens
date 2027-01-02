// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import {
	hostNameReaches,
	instanceSideEnv,
	isolationContext,
	type LaunchPolicy,
	personEnv,
	versionOf,
} from "@prismalens/agent-host";
import {
	type AgentCompat,
	bundledAgentCompat,
} from "@prismalens/wire/config/agent-compat";
import {
	ACCESS_LEVELS,
	type AccessLevel,
	type AccountStop,
	accountProvider,
	accountStopFor,
	agentCommand,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	harnessEnvModel,
	instanceNote,
	instanceVersionRefusal,
	isSafeGatewayUrl,
	levelInForce,
	providerSignedOutLine,
	providerSignIn,
	refuseModel,
	reservedEnvNames,
	signInCommand,
	supportedLevels,
	UNREAD_ACCESS_LEVEL,
	versionVsTested,
} from "@prismalens/wire/config/harness";
import {
	type AgentEnvVar,
	type AgentInstance,
	COLD_RESUME_TOKENS,
	type CustomModel,
	type DispatchConcurrency,
	DispatchConcurrencySchema,
	effectiveAccess,
	type FavouriteModel,
	type HarnessesResponse,
	type HarnessProbeOutcome,
	type HarnessProbeResult,
	type HarnessStatus,
	type LocalAgent,
	type LocalDefault,
	MODEL_LABELS,
	MODEL_USES,
	type ModelUse,
	RUNTIME_HOST_ONLY,
	type RunChoice,
	type RunRuntimeNote,
	type ThreadTitleSettings,
	ThreadTitleSettingsSchema,
	type UpdateAgentInstanceInput,
	type UseDefault,
} from "@prismalens/wire/schemas";
import * as clock from "../../host/clock.js";
import {
	type AgentSource,
	type AutoReadiness,
	type HarnessLaunch,
	type HarnessSelectionInput,
	harnessLaunch,
	installHint,
	isExecutableFile,
	type LaunchCopies,
	type LaunchProbe,
	launchProbeOf,
	resolveOnPath,
	selectedCopy,
} from "../../host/config/harness-selection.js";
import {
	type HarnessSelection,
	homePaths,
	homeTree,
	isWindowsMountPath,
	isWsl,
	listHarnessStatus,
	resolveHarnessSelection,
} from "../../host/config/index.js";
import { atStop, between } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import type { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import { redactAddress } from "../../integrations/api/source-query.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	CheckNotIsolatedError,
	localDefault,
	prismalensLaunchPolicy,
} from "../engine/index.js";
import { accountStopsOf, hostKeyOf, sharedStop } from "./account-stops.js";
import { modelConfigPaths } from "./agent-config.js";
import type { AgentInstallService } from "./agent-install.service.js";
import {
	type AgentInstanceRow,
	AgentInstanceService,
	externalInstance,
	type InstanceSetup,
	type ResolvedInstance,
} from "./agent-instance.service.js";
import {
	accountKey,
	agentPair,
	agentReadiness,
	checkInputs,
	checkRuntimeKey,
	launchVerdict,
	replacementNotice,
	settingsFor,
} from "./agent-readiness.js";
import type { AgentUpdatesService } from "./agent-updates.service.js";
import { useAgentProgram } from "./agent-use.js";
import {
	ChecksSnapshotSchema,
	HarnessModelsService,
} from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import {
	checksInBackground,
	REFRESH_DEFAULT_MINUTES,
	REFRESH_MINUTES,
	type RefreshMinutes,
} from "./harness-refresh.service.js";
import { cleanUseDefaults } from "./use-defaults.js";

/** How long a remembered "ready" stands before a run checks again; "not ready" is never reused (#673 w9). */
export const READY_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export type Readiness =
	{ ready: true; warning?: string } | { ready: false; reason: string };

type Check = NonNullable<HarnessStatus["checked"]>;

/** A failed check in the words the box, the picker and the Timeline share: "<agent>: <detail>". */
function notReadyReason(id: HarnessId, check: Pick<Check, "detail">): string {
	return `${HARNESS_REGISTRY[id].label}: ${check.detail}`;
}

const SETTING_KEY = "HARNESS";
/** Each agent's last check, so a restart keeps what Settings showed (#1171). */
const CHECKS_KEY = "HARNESS_CHECKS";
/** `{ [harnessId]: { [NAME]: base64 ciphertext } }`; values never go back to a client (#907). */
const ENV_KEY = "HARNESS_ENV";
const MAX_ENV_NAMES = 50;

import { oneAtATime, oneAtATimePerKey } from "../../host/turns.js";
import { HarnessSettingsError } from "./harness-settings-error.js";

export { HarnessSettingsError };

class MissingOwnAdapter extends HarnessSettingsError {}

/** What a spawn of one agent uses from Settings (#907): the floor's host env < config dir < Environment rows. */
export interface AgentRuntime {
	launch?: HarnessLaunch;
	/** The stored layer: the config dir and the Environment rows; the launch plan adds the host's. */
	env: Record<string, string>;
	/** Which host variables reach the agent: Settings' strict mode or not (#817); the default floor when absent. */
	policy?: LaunchPolicy;
	binaryPath?: string;
	/** `local` only. */
	launchArgs?: string[];
	/** Recorded as `fidelity.runtime`; null when Settings set nothing for this agent. */
	note: RunRuntimeNote | null;
	/** Settings → Agent → Advanced; absent is the agent's own default (#1024 spec B). */
	subagentLimits?: {
		depth?: number;
		concurrency?: number;
		onStop?: "stop" | "finish";
	};
	/** Settings → Agent → Clean profile: runs skip the user's hooks and plugins (#1180 §3.4). */
	cleanProfile?: { version: string | null };
	/** The isolated instance it launches (#1398); absent is the harness's external login. */
	agentInstance?: string;
	/** That instance's home: the host's credentials never reach it (#1398). */
	instanceHome?: string;
}

export interface HarnessSettings {
	agentSource?: Partial<Record<HarnessId, AgentSource>>;
	ownAdapter?: Partial<Record<HarnessId, boolean>>;
	/** "auto" or a registry id. PRISMALENS_HARNESS always wins over this. */
	harness: "auto" | HarnessId;
	/** Model id per harness, in that harness's own format; absent means its default. */
	models?: Partial<Record<HarnessId, string>>;
	/** Starred models across agents (R4.2), shown first in the picker. */
	favourites?: FavouriteModel[];
	/** Effort per harness, a value of its `thought_level` option (R4.2). */
	efforts?: Partial<Record<HarnessId, string>>;
	/** Permission level per harness for the next run (#673 w21); absent follows the agent's own default. */
	accessLevels?: Partial<Record<HarnessId, AccessLevel>>;
	/** Model ids the operator added per harness (#673 w57). */
	customModels?: Partial<Record<HarnessId, (string | CustomModel)[]>>;
	/** Models left out of the picker per agent (#907). */
	hiddenModels?: Partial<Record<HarnessId, string[]>>;
	/** The operator's model order per agent. */
	modelOrder?: Partial<Record<HarnessId, string[]>>;
	/** The agent's own program, absolute (#907). */
	binaryPaths?: Partial<Record<HarnessId, string>>;
	/** The folder its config-dir env var points at, absolute. */
	configDirs?: Partial<Record<HarnessId, string>>;
	/** Passed to the agent's own program on every start. */
	launchArgs?: Partial<Record<HarnessId, string[]>>;
	/** What the person calls an agent. */
	names?: Partial<Record<HarnessId, string>>;
	localAgent?: LocalAgent;
	/** Only pass named variables to the agent (#817); off by default. */
	strictEnv?: boolean;
	/** Stored only when off: runs a restart cut off resume by default (#981). */
	resumeAfterRestart?: boolean;
	/** A long-idle thread with a large context (#1024); absent asks. */
	coldResume?: "ask" | "compact" | "send";
	/** Only ask above this many context tokens; absent is COLD_RESUME_TOKENS. */
	coldResumeTokens?: number;
	/** Stored only when off: a usage limit schedules a resume (#1024). */
	resumeAfterLimit?: boolean;
	/** Stored only when on: idle threads are compacted (#1024). */
	compactIdle?: boolean;
	/** In-session sub-agent limits (#1024 spec B); unset is the agent's own default. */
	subagentDepth?: number;
	subagentConcurrency?: number;
	/** Stored only when "finish": a stopped turn's sub-agents stop with it otherwise. */
	subagentsOnStop?: "stop" | "finish";
	/** Runs at once (#1334 L10); stored only where set. */
	concurrency?: DispatchConcurrency;
	/** Stored only when "replay": an edited message keeps the agent's session up to it otherwise (#1193). */
	rewindSession?: "fork" | "replay";
	/** Per-use agent and model (#1101 cat 18). */
	useDefaults?: Partial<Record<ModelUse, UseDefault>>;
	/** Settings → Models → Thread titles (#1101). */
	threadTitles?: ThreadTitleSettings;
	/** Read from HARNESS_ENV: names only. */
	envNames?: Partial<Record<HarnessId, string[]>>;
	/** Turned off: auto and new runs skip them (#1171). */
	off?: HarnessId[];
	/** Put through Add agent without passing; listed anyway (#1171). */
	added?: HarnessId[];
	/** Runs skip the user's hooks and plugins on these agents (#1180 §3.4). */
	cleanProfile?: HarnessId[];
	/** Minutes between background checks; absent is 15, 0 is off (#1180 §1.4). */
	refreshMinutes?: RefreshMinutes;
}

/** Whether the Clean profile switch is offered for `id` here, and why not (#1180 §3.4). */
function cleanProfileStatus(
	id: HarnessId,
	s: HarnessSettings,
	env: NodeJS.ProcessEnv,
	version: string | null,
): { cleanProfile?: { offered: boolean; on: boolean; reason?: string } } {
	const use = HARNESS_REGISTRY[id].cleanProfile;
	if (!use) return {};
	const defined = Object.fromEntries(
		Object.entries(env).filter(
			(e): e is [string, string] => e[1] !== undefined,
		),
	);
	const reason =
		use.unavailable?.(
			isolationContext({ runDir: homeTree.tmp(false), env: defined, version }),
		) ?? null;
	return {
		cleanProfile: {
			offered: !reason,
			on: s.cleanProfile?.includes(id) ?? false,
			...(reason ? { reason } : {}),
		},
	};
}

/** Only valid caps are kept; an empty block is not stored. */
function concurrencyField(raw: unknown): { concurrency?: DispatchConcurrency } {
	const read = DispatchConcurrencySchema.safeParse(raw).data;
	if (!read) return {};
	const perAgent = Object.fromEntries(
		Object.entries(read.perAgent ?? {}).filter(([id]) =>
			HARNESS_IDS.includes(id as HarnessId),
		),
	);
	const out: DispatchConcurrency = {
		...(read.total !== undefined ? { total: read.total } : {}),
		...(Object.keys(perAgent).length ? { perAgent } : {}),
	};
	return Object.keys(out).length ? { concurrency: out } : {};
}

function mergeConcurrency(
	current: DispatchConcurrency | undefined,
	patch: HarnessSettingsPatch["concurrency"],
): DispatchConcurrency | undefined {
	if (!patch) return current;
	const total = patch.total === undefined ? current?.total : patch.total;
	const perAgent: Partial<Record<HarnessId, number>> = { ...current?.perAgent };
	for (const [id, cap] of Object.entries(patch.perAgent ?? {}) as [
		HarnessId,
		number | null,
	][])
		if (cap === null) delete perAgent[id];
		else perAgent[id] = cap;
	return { ...(total != null ? { total } : {}), perAgent };
}

function refreshMinutesField(raw: unknown): {
	refreshMinutes?: RefreshMinutes;
} {
	return (REFRESH_MINUTES as readonly unknown[]).includes(raw) &&
		raw !== REFRESH_DEFAULT_MINUTES
		? { refreshMinutes: raw as RefreshMinutes }
		: {};
}

const AXES = ["accessLevels"] as const;
type Axis = (typeof AXES)[number];
const AXIS_VALUES: Record<Axis, readonly string[]> = {
	accessLevels: ACCESS_LEVELS,
};

export interface HarnessSettingsPatch {
	agentSource?: Partial<Record<HarnessId, AgentSource | null>>;
	ownAdapter?: Partial<Record<HarnessId, boolean | null>>;
	harness?: "auto" | HarnessId;
	/** Merged per harness; `null` clears that harness's model. */
	models?: Partial<Record<HarnessId, string | null>>;
	/** Replaces the whole list. */
	favourites?: FavouriteModel[];
	/** Merged per harness; `null` goes back to the harness's own default. */
	efforts?: Partial<Record<HarnessId, string | null>>;
	/** Each merged per harness; `null` goes back to the default. */
	accessLevels?: Partial<Record<HarnessId, AccessLevel | null>>;
	/** Replaces that harness's list; `null` clears it. */
	customModels?: Partial<Record<HarnessId, (string | CustomModel)[] | null>>;
	hiddenModels?: Partial<Record<HarnessId, string[] | null>>;
	modelOrder?: Partial<Record<HarnessId, string[] | null>>;
	/** Runtime fields (#907): host only, each merged per agent; `null` clears. */
	binaryPaths?: Partial<Record<HarnessId, string | null>>;
	configDirs?: Partial<Record<HarnessId, string | null>>;
	launchArgs?: Partial<Record<HarnessId, string[] | null>>;
	names?: Partial<Record<HarnessId, string | null>>;
	env?: Partial<Record<HarnessId, Record<string, string | null>>>;
	localAgent?: LocalAgent | null;
	strictEnv?: boolean;
	resumeAfterRestart?: boolean;
	/** A long-idle thread with a large context (#1024); absent asks. */
	coldResume?: "ask" | "compact" | "send";
	/** Only ask above this many context tokens; absent is COLD_RESUME_TOKENS. */
	coldResumeTokens?: number;
	/** Stored only when off: a usage limit schedules a resume (#1024). */
	resumeAfterLimit?: boolean;
	/** Stored only when on: idle threads are compacted (#1024). */
	compactIdle?: boolean;
	/** `null` goes back to the agent's own default. */
	subagentDepth?: number | null;
	subagentConcurrency?: number | null;
	subagentsOnStop?: "stop" | "finish";
	/** `total: null` clears it; `perAgent` merges per agent and `null` removes that cap. */
	concurrency?: {
		total?: number | null;
		perAgent?: Partial<Record<HarnessId, number | null>>;
	};
	rewindSession?: "fork" | "replay";
	/** Merged per use; `null` clears that use. */
	useDefaults?: Partial<Record<ModelUse, UseDefault | null>>;
	/** Replaces the block; `null` clears it. */
	threadTitles?: ThreadTitleSettings | null;
	/** Each merged per agent; `false` takes it out. */
	off?: Partial<Record<HarnessId, boolean>>;
	added?: Partial<Record<HarnessId, boolean>>;
	cleanProfile?: Partial<Record<HarnessId, boolean>>;
	refreshMinutes?: RefreshMinutes;
}

const RUNTIME_FIELDS = [
	"agentSource",
	"ownAdapter",
	"binaryPaths",
	"configDirs",
	"launchArgs",
	"env",
	"localAgent",
	"strictEnv",
	"resumeAfterRestart",
	"subagentDepth",
	"subagentConcurrency",
	"subagentsOnStop",
	"concurrency",
	"useDefaults",
	"threadTitles",
	"cleanProfile",
	"refreshMinutes",
] as const satisfies readonly (keyof HarnessSettingsPatch)[];

/** The stored thread-title block; junk reads as the defaults. */
function cleanThreadTitles(raw: unknown): ThreadTitleSettings {
	const parsed = ThreadTitleSettingsSchema.safeParse(raw);
	return parsed.success ? parsed.data : {};
}

/** One use's stored default, for a service that reads it without the harness service (thread tree). */
export async function storedUseDefault(
	prisma: Pick<PrismaService, "setting">,
	use: ModelUse,
): Promise<UseDefault | undefined> {
	const row = await prisma.setting.findUnique({ where: { key: SETTING_KEY } });
	try {
		return cleanUseDefaults(JSON.parse(row?.value ?? "{}").useDefaults)[use];
	} catch {
		return undefined;
	}
}

/** A stored sub-agent limit, 1 to 8; anything else reads as unset. */
function subagentLimit(raw: unknown): number | undefined {
	return typeof raw === "number" &&
		Number.isInteger(raw) &&
		raw >= 1 &&
		raw <= 8
		? raw
		: undefined;
}

/** The two limits as fields, each only when set. */
function subagentLimitFields(depth: unknown, concurrency: unknown) {
	const d = subagentLimit(depth);
	const c = subagentLimit(concurrency);
	return {
		...(d !== undefined ? { subagentDepth: d } : {}),
		...(c !== undefined ? { subagentConcurrency: c } : {}),
	};
}

/** Keeps only registry ids with a non-empty string; anything else in the stored JSON is dropped (models and efforts alike). */
function cleanModels(raw: unknown): Partial<Record<HarnessId, string>> {
	const out: Partial<Record<HarnessId, string>> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [id, model] of Object.entries(raw)) {
		if (
			HARNESS_IDS.includes(id as HarnessId) &&
			typeof model === "string" &&
			model.trim()
		)
			out[id as HarnessId] = model.trim();
	}
	return out;
}

/** Every agent at Ask always: the stored levels are lost, and the default could be wider than them. */
const lostLevels = () =>
	Object.fromEntries(HARNESS_IDS.map((id) => [id, UNREAD_ACCESS_LEVEL]));

/** One axis per harness: a value this build knows survives, null is none, anything else reads as Ask always (#673 w21). */
function cleanAxis(
	axis: Axis,
	raw: unknown,
): Partial<Record<HarnessId, string>> {
	const out: Partial<Record<HarnessId, string>> = {};
	if (raw === undefined || raw === null) return out;
	if (typeof raw !== "object" || Array.isArray(raw)) return lostLevels();
	for (const [id, stored] of Object.entries(raw)) {
		if (!HARNESS_IDS.includes(id as HarnessId)) continue;
		if (stored === undefined || stored === null) continue;
		const value = typeof stored === "string" ? stored.trim() : "";
		out[id as HarnessId] = AXIS_VALUES[axis].includes(value)
			? value
			: UNREAD_ACCESS_LEVEL;
	}
	return out;
}

/** Whether the row holds a level for `id` this build can't read; `cleanAxis` answers Ask always for it, which nobody chose. */
function levelLost(value: string | undefined, id: HarnessId): boolean {
	if (value === undefined) return false;
	try {
		const levels = (JSON.parse(value) as { accessLevels?: unknown })
			.accessLevels;
		if (levels === undefined || levels === null) return false;
		if (typeof levels !== "object" || Array.isArray(levels)) return true;
		const stored = (levels as Record<string, unknown>)[id];
		if (stored === undefined || stored === null) return false;
		return !(
			typeof stored === "string" &&
			AXIS_VALUES.accessLevels.includes(stored.trim())
		);
	} catch {
		return true;
	}
}

/** The axis maps of `raw`, each cleaned, with empty maps left out. */
function cleanAxes(
	raw: Partial<Record<Axis, unknown>>,
): Pick<HarnessSettings, Axis> {
	const out: Record<string, unknown> = {};
	for (const axis of AXES) {
		const values = cleanAxis(axis, raw[axis]);
		if (Object.keys(values).length) out[axis] = values;
	}
	return out as Pick<HarnessSettings, Axis>;
}

/**
 * Custom models per harness (#673 w57): a bare id stays a string; one with a name or
 * labels stays an object (#1180). Ids trimmed and deduplicated, empty lists dropped.
 */
function cleanCustomModels(
	raw: unknown,
): Partial<Record<HarnessId, (string | CustomModel)[]>> {
	const out: Partial<Record<HarnessId, (string | CustomModel)[]>> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [id, list] of Object.entries(raw)) {
		if (!HARNESS_IDS.includes(id as HarnessId) || !Array.isArray(list))
			continue;
		const seen = new Set<string>();
		const models: (string | CustomModel)[] = [];
		for (const m of list as unknown[]) {
			const model = customModelOf(m);
			if (!model) continue;
			const key = typeof model === "string" ? model : model.id;
			if (seen.has(key)) continue;
			seen.add(key);
			models.push(model);
		}
		if (models.length) out[id as HarnessId] = models;
	}
	return out;
}

/** One stored custom model, or null when it holds no id. */
function customModelOf(raw: unknown): string | CustomModel | null {
	if (typeof raw === "string") return raw.trim() || null;
	if (!raw || typeof raw !== "object") return null;
	const r = raw as { id?: unknown; name?: unknown; labels?: unknown };
	const id = typeof r.id === "string" ? r.id.trim() : "";
	if (!id) return null;
	const name = typeof r.name === "string" ? r.name.trim().slice(0, 80) : "";
	const labels = Array.isArray(r.labels)
		? MODEL_LABELS.filter((l) => (r.labels as unknown[]).includes(l))
		: [];
	if (!name && !labels.length) return id;
	return {
		id,
		...(name ? { name } : {}),
		...(labels.length ? { labels } : {}),
	};
}

/** Model ids per harness: trimmed, deduplicated, empty lists dropped. */
function cleanIdLists(raw: unknown): Partial<Record<HarnessId, string[]>> {
	const out: Partial<Record<HarnessId, string[]>> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [id, list] of Object.entries(raw)) {
		if (!HARNESS_IDS.includes(id as HarnessId) || !Array.isArray(list))
			continue;
		const ids = [
			...new Set(
				list
					.filter((m): m is string => typeof m === "string")
					.map((m) => m.trim())
					.filter(Boolean),
			),
		];
		if (ids.length) out[id as HarnessId] = ids;
	}
	return out;
}

/** A list per agent, capped like the contract (#907). */
function cleanLists(raw: unknown): Partial<Record<HarnessId, string[]>> {
	const out = cleanIdLists(raw);
	for (const id of Object.keys(out) as HarnessId[])
		out[id] = out[id]?.slice(0, 500);
	return out;
}

/** Arguments per agent as written: an order and a repeat both mean something. */
function cleanArgs(raw: unknown): Partial<Record<HarnessId, string[]>> {
	if (!raw || typeof raw !== "object") return {};
	return Object.fromEntries(
		Object.entries(raw).filter(
			([id, args]) =>
				HARNESS_IDS.includes(id as HarnessId) &&
				Array.isArray(args) &&
				args.length > 0 &&
				args.every((a) => typeof a === "string"),
		),
	);
}

/** Registry ids, deduplicated, in registry order. */
function cleanIds(raw: unknown): HarnessId[] {
	if (!Array.isArray(raw)) return [];
	return HARNESS_IDS.filter((id) => raw.includes(id));
}

/** `current` with each patched id put in (true) or taken out (false). */
function mergeIds(
	current: HarnessId[] | undefined,
	patch: Partial<Record<HarnessId, boolean>> | undefined,
): HarnessId[] {
	const out = new Set(current ?? []);
	for (const [id, on] of Object.entries(patch ?? {}) as [HarnessId, boolean][])
		if (on) out.add(id);
		else out.delete(id);
	return cleanIds([...out]);
}

function cleanLocalAgent(raw: unknown): LocalAgent | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const { command, args } = raw as Partial<LocalAgent>;
	if (typeof command !== "string" || !command.trim()) return undefined;
	return {
		command,
		args: Array.isArray(args)
			? args.filter((a): a is string => typeof a === "string").slice(0, 32)
			: [],
	};
}

/** `{ [key]: value }` when it holds anything, else nothing. */
/** The variables an agent reads and those stored for it, each by state; a stored value wins over the host's (#907). */
export function envVarStates(
	id: HarnessId,
	stored: readonly string[],
	host: NodeJS.ProcessEnv = process.env,
): AgentEnvVar[] {
	const keys = (HARNESS_REGISTRY[id].providerKeys ?? []).filter(
		(k) => !k.startsWith("PRISMALENS_"),
	);
	const saved = new Set(stored);
	const names = Array.from(new Set([...keys, ...[...stored].sort()]));
	return names.map((name) => {
		const inHost = keys.includes(name) && host[name] !== undefined;
		return {
			name,
			state: saved.has(name) ? "set" : inHost ? "env" : "unset",
			inEnv: saved.has(name) && inHost,
		};
	});
}

function nonEmpty<K extends string, V extends object>(
	key: K,
	value: V,
): Partial<Record<K, V>> {
	return Object.keys(value).length
		? ({ [key]: value } as Partial<Record<K, V>>)
		: {};
}

/** `~/` expanded; null when the result is not absolute. */
function expandHome(raw: string): string | null {
	const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
	return isAbsolute(path) ? path : null;
}

/** A program path as stored: absolute, or a bare name found on PATH. */
function programPath(raw: string): string {
	const trimmed = raw.trim();
	const path =
		expandHome(trimmed) ??
		(/[\\/]/.test(trimmed) ? null : resolveOnPath(trimmed));
	if (!path)
		throw new HarnessSettingsError(
			"Use a full path, like /usr/local/bin/claude.",
		);
	if (isWsl() && isWindowsMountPath(path))
		throw new HarnessSettingsError(
			`${path} is a Windows install; it can't run in WSL.`,
		);
	if (!isExecutableFile(path))
		throw new HarnessSettingsError(`No program at ${path}.`);
	return path;
}

/** Arguments the agent's program can be given, or a refusal. */
function userArgs(id: HarnessId, args: string[]): string[] {
	const row = HARNESS_REGISTRY[id];
	const refused =
		id === "local"
			? `${row.label} takes its arguments with its command.`
			: row.refuseLaunchArgs?.(args);
	if (refused) throw new HarnessSettingsError(refused);
	return args;
}

function folderPath(raw: string): string {
	const path = expandHome(raw.trim());
	let isDir = false;
	try {
		isDir = !!path && statSync(path).isDirectory();
	} catch {
		isDir = false;
	}
	if (!path || !isDir)
		throw new HarnessSettingsError(`No folder at ${path ?? raw.trim()}.`);
	return path;
}

/** Why `name` can't be set for this agent in Settings, or null. */
function refuseEnvName(id: HarnessId, name: string): string | null {
	const row = HARNESS_REGISTRY[id];
	if (row.configDir?.envKey.toUpperCase() === name.toUpperCase())
		return `Set ${name} with Config directory above.`;
	if (name.startsWith("PRISMALENS_") || reservedEnvNames(id).includes(name))
		return `${row.label} runs get ${name} from PrismaLens; it can't be set here.`;
	return null;
}

/** Why `name` can't be set for one instance: also what its own folder decides. */
function refuseInstanceEnvName(id: HarnessId, name: string): string | null {
	const { dirs } = HARNESS_REGISTRY[id].instanceCredentials ?? {};
	return Object.keys(dirs ?? {}).includes(name.toUpperCase())
		? `${name} follows this instance's own folder.`
		: refuseEnvName(id, name);
}

/** Where `path` leads through links; itself when it doesn't exist. */
function realFolder(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

/** A folder for one instance; another instance's own is refused, even through a link, since removing that one deletes it. */
function instanceFolder(raw: string): string {
	const path = folderPath(raw);
	const inside = relative(
		realFolder(homePaths().agentInstance("")),
		realFolder(path),
	);
	if (!isAbsolute(inside) && inside.split(/[\\/]/)[0] !== "..")
		throw new HarnessSettingsError(
			`${path} is where PrismaLens keeps its own instances. Pick another folder.`,
		);
	return path;
}

/** Starred models, deduplicated, each naming a harness this build knows. */
function cleanFavourites(raw: unknown): FavouriteModel[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: FavouriteModel[] = [];
	for (const f of raw as Array<Partial<FavouriteModel>>) {
		const model = typeof f?.model === "string" ? f.model.trim() : "";
		if (!model || !HARNESS_IDS.includes(f?.harness as HarnessId)) continue;
		const key = `${f.harness}\u0000${model}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ harness: f.harness as HarnessId, model });
	}
	return out;
}

/** Merges per agent; null clears; each set value goes through `clean`, which may refuse. */
function mergeRuntime<T extends string | boolean | string[]>(
	current: Partial<Record<HarnessId, T>> | undefined,
	patch: Partial<Record<HarnessId, T | null>> | undefined,
	clean: (id: HarnessId, raw: T) => T = (_, raw) => raw,
): Partial<Record<HarnessId, T>> {
	const out = { ...current };
	for (const [id, raw] of Object.entries(patch ?? {}) as [
		HarnessId,
		T | null | undefined,
	][]) {
		if (raw === undefined) continue;
		if (raw === null) delete out[id];
		else out[id] = clean(id, raw);
	}
	return out;
}

type SettingsWriteOptions = {
	host: boolean;
	selection?: { current: () => boolean; committed: boolean };
};

type LaunchSettings = HarnessSettings & {
	copies?: LaunchCopies;
	compat?: AgentCompat;
	unavailable?: HarnessSelectionInput["unavailable"];
};

export class HarnessService {
	private readonly logger = new Logger(HarnessService.name);
	/** A sweep must not join an unrestricted check, so both can be active at once. */
	/** Model checks, by login: each restores the model it found, so two never overlap. */
	private readonly afterModelChecks = oneAtATimePerKey();
	private readonly inFlight = new Map<
		string,
		{
			/** The login's instance key; a check that names a model has its own slot. */
			login: string;
			runtimeKey: string;
			isolated?: Promise<HarnessProbeResult>;
			normal?: Promise<HarnessProbeResult>;
		}
	>();
	/** Keys whose config edit started a check that may not be in `inFlight` yet. */
	private readonly refreshing = new Set<string>();

	/** The last settings read, so the sync follow-up gate sees binary paths (#907). */
	private lastSettings: LaunchSettings = { harness: "auto" };
	/** The last HARNESS_ENV read, ciphertext only, for the runtime key. */
	private lastStored: Partial<Record<HarnessId, Record<string, string>>> = {};
	/** By instance key, when Settings last changed which account the login bills. */
	private readonly accountSince = new Map<string, Date>();
	/** Moves on each committed settings write: a read begun before it must not overwrite the cache after it. */
	private cacheEpoch = 0;
	/** Per instance key, the last probe start number handed out (#1171). */
	private readonly started = new Map<string, number>();
	/** Removed logins: a check already running for one never publishes. Ids are never reused. */
	private readonly removed = new Set<string>();
	/** An instance as its last edit left it, so a check begun before the edit is read as the old setup's. */
	private readonly edited = new Map<string, ResolvedInstance>();
	/** HARNESS_CHECKS writes, one at a time; each writes the maps as they are then. */
	private readonly persisting = oneAtATime();
	private readonly settingsWrites = oneAtATime();
	private readonly sourceChoices = new Map<HarnessId, symbol>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly models: HarnessModelsService = new HarnessModelsService(),
		private readonly probe: HarnessProbeService = new HarnessProbeService(
			models,
		),
		private readonly credentials?: CredentialsService,
		private readonly updates?: AgentUpdatesService,
		private readonly instances: AgentInstanceService = new AgentInstanceService(
			prisma,
		),
		private readonly installs?: AgentInstallService,
	) {}

	private readonly quitting = new AbortController();
	private booting: Promise<void> | undefined;

	/** Check each installed agent once, in the background, so the picker is right on first open. A stop starts no other. */
	readonly lifetime = between(
		() => {
			if (process.env.NODE_ENV === "test") return;
			this.booting = this.restoreChecks()
				.then(() => this.sweep(this.quitting.signal))
				.catch((e) =>
					this.logger.warn(`The checks at the start failed: ${String(e)}`),
				);
		},
		() => this.quitting.abort(),
	);

	/** Closed after dispatch, whose stop ends the agent a check still runs. */
	readonly checksEnd = atStop(() => this.booting);

	/** At boot: each installed agent that is on and whose check runs isolated (#1180 R1). */
	async sweep(quitting?: AbortSignal): Promise<void> {
		const settings = await this.launchSettings();
		const off = new Set(settings.off);
		for (const h of listHarnessStatus(this.selectionInput(settings))) {
			if (quitting?.aborted) return;
			if (h.installed && !off.has(h.id) && checksInBackground(h.id))
				await this.checkOnce(h.id, { requireIsolation: true });
		}
	}

	/** Every agent this machine can start, off or not. */
	async installedIds(): Promise<HarnessId[]> {
		const settings = await this.launchSettings();
		return listHarnessStatus(this.selectionInput(settings))
			.filter((h) => h.installed)
			.map((h) => h.id);
	}

	/**
	 * What the launch probe needs from Settings, and auto's skip of an off agent or a failed check (#907, #1171).
	 * `personStarted`: Auto ranks by readiness, so a never-checked agent waits behind a ready one (#1239).
	 */
	private selectionInput(
		s: LaunchSettings,
		personStarted = false,
	): HarnessSelectionInput {
		const off = new Set(s.off);
		return {
			unavailable: s.unavailable,
			copies: s.copies,
			agentSource: s.agentSource,
			ownAdapter: s.ownAdapter,
			...(s.binaryPaths ? { binaryPaths: s.binaryPaths } : {}),
			...(s.launchArgs ? { launchArgs: s.launchArgs } : {}),
			localAgent: s.localAgent ?? null,
			isRunnable: (id) => !off.has(id) && this.checkPasses(id),
			isSignedIn: (id) =>
				this.providerKnown(id, s.models?.[id]) &&
				!this.isStopped(id, s.models?.[id]),
			...(personStarted
				? { readiness: (id: HarnessId) => this.readinessOf(id, s.models?.[id]) }
				: {}),
		};
	}

	/** Where a person-started Auto run ranks `id`, read against the model it would run. */
	private readinessOf(id: HarnessId, model: string | undefined): AutoReadiness {
		const c = this.models.checked(id);
		if (this.isStopped(id, model)) return "account-stopped";
		if (c?.outcome !== "answers-acp") return "unchecked";
		const state = providerSignIn(id, c, model ?? this.runModelOf(id));
		if (state === "signed-out") return "signed-out";
		return state === "unchecked" ? "login-unread" : "ready";
	}

	/**
	 * What a check of `id` runs under, as a hash: a check is shown only while this matches (#1171).
	 * A stored variable's ciphertext changes on each write, so it stands in for a revision counter.
	 */
	runtimeKey(
		target: HarnessId | ResolvedInstance,
		s: HarnessSettings = this.lastSettings,
		stored: Partial<Record<HarnessId, Record<string, string>>> = this
			.lastStored,
	): string {
		const inst = typeof target === "string" ? externalInstance(target) : target;
		return checkRuntimeKey(this.edited.get(inst.key) ?? inst, s, stored);
	}

	/** Loads HARNESS_CHECKS; an unreadable row is logged once and the checks start empty. */
	private async restoreChecks(): Promise<void> {
		await this.launchSettings();
		const row = await this.prisma.setting.findUnique({
			where: { key: CHECKS_KEY },
		});
		if (!row) return;
		try {
			const snapshot = ChecksSnapshotSchema.parse(JSON.parse(row.value));
			const isolated = [
				...Object.keys(snapshot.agents),
				...Object.keys(snapshot.modelOptions ?? {}),
				...Object.keys(snapshot.accountStops ?? {}),
			].some((key) => !HARNESS_IDS.includes(key as HarnessId));
			const live = new Map(
				(isolated ? await this.instances.list() : []).map((i) => [i.id, i]),
			);
			const instOf = (key: string) =>
				HARNESS_IDS.includes(key as HarnessId)
					? externalInstance(key as HarnessId)
					: live.get(key);
			this.models.restore(
				snapshot,
				(key) => {
					const inst = instOf(key);
					return inst ? this.runtimeKey(inst) : null;
				},
				(key) => {
					const inst = instOf(key);
					return inst
						? accountKey(inst, this.lastSettings, this.lastStored)
						: null;
				},
			);
		} catch (err) {
			this.logger.warn(
				`${CHECKS_KEY} unreadable, checks start empty: ${(err as Error).message}`,
			);
		}
	}

	/** Writes the kept checks; queued, so the last write holds the current maps. */
	private persistChecks(): Promise<void> {
		return this.persisting(async () => {
			const value = JSON.stringify(this.models.snapshot());
			await this.prisma.setting
				.upsert({
					where: { key: CHECKS_KEY },
					update: { value, type: "json" },
					create: { key: CHECKS_KEY, value, type: "json", category: "ai" },
				})
				.catch((err: unknown) =>
					this.logger.warn(
						`${CHECKS_KEY} not saved: ${(err as Error).message}`,
					),
				);
		});
	}

	/** Auto prefers an agent whose provider login for its model is known; one it could not read waits behind. */
	private providerKnown(id: HarnessId, model: string | undefined): boolean {
		const c = this.models.checked(id);
		const chosen = model ?? this.runModelOf(id);
		// No model to read a login for: auto keeps its order; the status says Sign-in not checked.
		if (!chosen) return true;
		const state = providerSignIn(id, c, chosen);
		return state === "na" || state === "signed-in";
	}

	/** The model a run on `id` takes when none is starred or asked: one whose provider is signed in. */
	runModelOf(id: HarnessId): string | null {
		return this.models.runModel(id, id, this.accountStops(id));
	}

	/**
	 * The provider accounts that stopped `id`'s last run on them: its own, and on the person's own
	 * login those of an agent billing the same host env key.
	 */
	accountStops(id: HarnessId, key: string = id): AccountStop[] {
		return accountStopsOf(this.models.accountStops(), id, key, this.savedNames);
	}

	private get savedNames() {
		return this.lastSettings.envNames ?? {};
	}

	private isStopped(id: HarnessId, model: string | undefined): boolean {
		return !!accountStopFor(
			id,
			this.accountStops(id),
			model ?? this.runModelOf(id),
		);
	}

	/** A run ended: a stop on its provider account is kept, and a success clears one. */
	async noteAccount(
		run: {
			harness: HarnessId;
			instance?: string | null;
			model: string | null;
			/** When its session opened: one older than the login's account says nothing about it. */
			openedAt?: Date | null;
		},
		mode: AccountStop["mode"] | null,
	): Promise<void> {
		const settings = await this.launchSettings();
		const inst = await this.instances.resolve(run);
		const { key } = inst;
		const since = this.accountSince.get(key);
		if (since && run.openedAt && run.openedAt < since) return;
		const model = run.model ?? this.models.checked(key)?.servedModel;
		const provider = accountProvider(run.harness, model);
		const hostKey = inst.id
			? null
			: hostKeyOf(run.harness, provider, this.savedNames);
		if (mode)
			this.models.rememberStop(key, {
				provider,
				mode,
				hostKey,
				account: accountKey(inst, settings, await this.readEnv()),
			});
		else if (
			!this.models.dropStops(
				(owner, s) =>
					(owner === key && s.provider === provider) ||
					(!!hostKey && s.hostKey === hostKey),
			)
		)
			return;
		await this.persistChecks();
	}

	/** A model to send when none is starred: only one that replaces the agent's own default, else null. */
	runModelOverride(id: HarnessId, instance?: string | null): string | null {
		const key = instance ?? id;
		const model = this.models.runModel(id, key, this.accountStops(id, key));
		return model && model !== this.models.checked(key)?.servedModel
			? model
			: null;
	}

	private checkPasses(id: HarnessId): boolean {
		const c = this.models.checked(id);
		return !c || c.outcome === "answers-acp";
	}

	/** The launch probe for one agent from the last settings read; sync, for the follow-up gate. */
	launchProbe(id: HarnessId): LaunchProbe {
		return launchProbeOf(this.selectionInput(this.lastSettings), id);
	}

	/** The versions of what the person chose to run in place of PrismaLens's copies; null when unread. */
	async ownVersions(id: HarnessId) {
		const settings = await this.launchSettings();
		const launch = harnessLaunch(
			HARNESS_REGISTRY[id],
			launchProbeOf(settings, id),
		);
		if (!launch) return {};
		const inst = await this.instances.resolve({ harness: id });
		const checked = this.models.checked(
			inst.key,
			checkRuntimeKey(inst, settings, await this.readEnv()),
		);
		const policy = prismalensLaunchPolicy({
			strict: settings.strictEnv === true,
		});
		const read = (path?: string) =>
			path
				? versionOf(
						path,
						5_000,
						Object.fromEntries(
							Object.entries(personEnv()).filter(([name]) =>
								hostNameReaches(policy, name),
							),
						),
					)
				: null;
		const cli = launch.adapter ? launch.companionPath : launch.command;
		return {
			// A missing copy falls back to the person's, but an update brings ours back.
			...(launch.source === "own" && !launch.fellBack
				? {
						cli:
							(launch.adapter ? checked?.companionVersion : checked?.version) ??
							(await read(cli)),
					}
				: {}),
			...(launch.adapter?.source === "own"
				? { adapter: checked?.version ?? (await read(launch.command)) }
				: {}),
		};
	}

	/** Settings and loadout reads need the configured environment even when a turn would be refused. */
	async configurationFor(id: HarnessId): Promise<AgentRuntime> {
		return this.runtimeOf(
			id,
			await this.launchSettings(),
			await this.readEnv(),
		);
	}

	/**
	 * One agent instance's spawn inputs from Settings (#907, #1398); an unknown explicit instance throws,
	 * and so does one on a version its isolation does not hold for. Its check runs through probeInputs.
	 */
	/** The level a new thread on `id` starts at when its starter names none. */
	async newThreadLevel(
		id: HarnessId,
		instance?: string | null,
	): Promise<AccessLevel> {
		const [settings, runtime] = await Promise.all([
			this.getSettings(),
			this.runtimeFor(id, instance),
		]);
		const local = this.localDefaultOf(id, runtime.env);
		return effectiveAccess(settings, id, local.permission).level;
	}

	/** The level a thread at `held` takes on `id`'s login: its own where that offers it, else a new thread's, or the next narrower. */
	async levelOn(
		id: HarnessId,
		held: AccessLevel,
		instance?: string | null,
	): Promise<AccessLevel> {
		const modes = this.models.checked(instance ?? id)?.modes;
		if (supportedLevels(id, modes).includes(held)) return held;
		const fresh = await this.newThreadLevel(id, instance);
		return levelInForce(id, fresh, modes)?.level ?? held;
	}

	/**
	 * The level a save that names none keeps, so a later default never moves it; null when the
	 * settings or the agent's own file could not be read, which is no choice. It needs no
	 * installed agent: the level belongs to the login, not to its program.
	 */
	async levelToKeep(
		id: HarnessId,
		instance?: string | null,
	): Promise<AccessLevel | null> {
		const [row, inst, stored] = await Promise.all([
			this.prisma.setting.findUnique({ where: { key: SETTING_KEY } }),
			this.instances.resolve({ harness: id, instance }),
			this.readEnv(),
		]);
		if (levelLost(row?.value, id)) return null;
		const settings = this.parseSettings(row?.value);
		const { env } = checkInputs(
			inst,
			settings,
			this.decryptRows(rowsOf(stored, inst)),
		);
		const { permission } = this.localDefaultOf(id, env);
		const { level, from } = effectiveAccess(settings, id, permission);
		return from === "prismalens" && permission?.unread ? null : level;
	}

	async runtimeFor(
		id: HarnessId,
		instance?: string | null,
		options: { acceptRating?: boolean } = {},
	): Promise<AgentRuntime> {
		const inst = await this.instances.resolve({ harness: id, instance });
		const row = HARNESS_REGISTRY[id];
		const settings = settingsFor(inst, await this.launchSettings());
		const reason = settings.unavailable?.[id];
		if (reason) throw new HarnessSettingsError(reason);
		const copy = selectedCopy(row, launchProbeOf(settings, id));
		const probeEnv = () => {
			const policy = prismalensLaunchPolicy({
				strict: settings.strictEnv === true,
			});
			return inst.home
				? instanceSideEnv(row, inst.home, policy, personEnv())
				: Object.fromEntries(
						Object.entries(personEnv()).filter(([name]) =>
							hostNameReaches(policy, name),
						),
					);
		};
		let live: string | null | undefined;
		if (inst.id && inst.home && row.instanceCredentials?.versions) {
			// The binary that will launch, read now: a check up to a day old may predate an in-place upgrade.
			live =
				copy?.version ??
				(await versionOf(
					settings.binaryPaths?.[id] ?? row.binary,
					5_000,
					probeEnv(),
				));
			const refusal = live
				? instanceVersionRefusal(row, live)
				: this.models.versionRefusal(inst);
			if (refusal) throw new HarnessSettingsError(refusal);
		}
		const stored = await this.readEnv();
		const runtime = this.runtimeOf(inst, settings, stored);
		const checked = this.models.checked(
			inst.key,
			checkRuntimeKey(inst, settings, stored),
		);
		const { launch } = runtime;
		const rules = (settings.compat ?? bundledAgentCompat).components;
		// An in-place upgrade invalidates the check. Read only the missing versions needed to rate this pair.
		if (
			launch &&
			row.managed &&
			(row.managed.unsupported ||
				rules[row.managed.cli] ||
				(row.managed.adapter && rules[row.managed.adapter]))
		) {
			const cli = launch.adapter ? launch.companionPath : launch.command;
			if (
				cli &&
				launch.source === "own" &&
				!(launch.adapter ? checked?.companionVersion : checked?.version)
			)
				launch.version =
					live === undefined ? await versionOf(cli, 5_000, probeEnv()) : live;
			if (launch.adapter?.source === "own" && !checked?.version)
				launch.adapter.version = await versionOf(
					launch.command,
					5_000,
					probeEnv(),
				);
		}
		// The version decides how a level is held, so a kept check's reading goes with the launch.
		if (launch?.source === "own")
			launch.version ??= (!launch.adapter && checked?.version) || null;
		const { rating } = launchVerdict(
			id,
			runtime.launch,
			checked,
			settings.compat,
		);
		if (
			rating?.rating === "broken" &&
			(rating.fixed || !options.acceptRating)
		) {
			const label =
				rating.component === row.managed?.adapter
					? rating.component
					: row.label;
			const note = (rating.note || "incompatible version").replace(/\.$/, "");
			throw new HarnessSettingsError(
				`${label} ${rating.version} doesn't work with PrismaLens: ${note}.`,
			);
		}
		return runtime;
	}

	private runtimeOf(
		target: HarnessId | ResolvedInstance,
		shared: HarnessSettings,
		stored: Partial<Record<HarnessId, Record<string, string>>>,
	): AgentRuntime {
		const inst = typeof target === "string" ? externalInstance(target) : target;
		const s = settingsFor(inst, shared);
		const id = inst.harness;
		const row = HARNESS_REGISTRY[id];
		const local = id === "local" ? s.localAgent : undefined;
		const rows = this.decryptRows(rowsOf(stored, inst));
		const inputs = checkInputs(inst, s, rows);
		if (!inputs.launch && row.adapterPackage && s.ownAdapter?.[id])
			throw new MissingOwnAdapter(`${row.label} is no longer installed.`);
		const binaryPath = inputs.binaryPath;
		const configDir = row.configDir ? configDirOf(inst, s) : undefined;
		const envNames = Object.keys(rows).sort();
		const args = local?.args ?? s.launchArgs?.[id] ?? [];
		const set =
			!!binaryPath ||
			!!configDir ||
			envNames.length > 0 ||
			!!s.launchArgs?.[id];
		return {
			...inputs,
			subagentLimits: {
				...(s.subagentDepth !== undefined ? { depth: s.subagentDepth } : {}),
				...(s.subagentConcurrency !== undefined
					? { concurrency: s.subagentConcurrency }
					: {}),
				onStop: s.subagentsOnStop ?? "stop",
			},
			...(s.cleanProfile?.includes(id) && HARNESS_REGISTRY[id].cleanProfile
				? {
						cleanProfile: {
							version: this.models.checked(inst.key)?.version ?? null,
						},
					}
				: {}),
			note: set
				? {
						binaryPath: binaryPath ?? null,
						configDir: configDir ?? null,
						envNames,
						args,
					}
				: null,
		};
	}

	/** An agent whose runtime is refused still lists, without it; only its own run fails. */
	private listedRuntime(
		id: HarnessId,
		s: HarnessSettings,
		stored: Partial<Record<HarnessId, Record<string, string>>>,
	): AgentRuntime | null {
		try {
			return this.runtimeOf(id, s, stored);
		} catch (err) {
			if (err instanceof MissingOwnAdapter) return null;
			this.logger.warn(`${id}: ${(err as Error).message}`);
			return null;
		}
	}

	private decryptRows(
		rows: Record<string, string> | undefined,
	): Record<string, string> {
		const out: Record<string, string> = {};
		if (!rows || !this.credentials) return out;
		for (const [name, cipher] of Object.entries(rows)) {
			try {
				out[name] = this.credentials.decryptFromBase64<string>(cipher);
			} catch (err) {
				this.logger.warn(
					`Agent variable ${name} could not be decrypted: ${(err as Error).message}`,
				);
			}
		}
		return out;
	}

	private async readEnv(): Promise<
		Partial<Record<HarnessId, Record<string, string>>>
	> {
		const epoch = this.cacheEpoch;
		const row = await this.prisma.setting.findUnique({
			where: { key: ENV_KEY },
		});
		if (!row) {
			if (epoch === this.cacheEpoch) this.lastStored = {};
			return {};
		}
		try {
			const parsed = JSON.parse(row.value) as Record<string, unknown>;
			const out: Partial<Record<HarnessId, Record<string, string>>> = {};
			for (const [id, rows] of Object.entries(parsed)) {
				if (!HARNESS_IDS.includes(id as HarnessId)) continue;
				if (!rows || typeof rows !== "object") continue;
				const kept = Object.fromEntries(
					Object.entries(rows).filter(
						(e): e is [string, string] => typeof e[1] === "string",
					),
				);
				if (Object.keys(kept).length) out[id as HarnessId] = kept;
			}
			if (epoch === this.cacheEpoch) this.lastStored = out;
			return out;
		} catch {
			return {};
		}
	}

	/** The Settings Check button: the handshake with this agent's runtime (#907). */
	async check(
		id: HarnessId,
		opts: {
			requireIsolation?: boolean;
			instance?: string | null;
			/** Also read the options this model offers. */
			model?: string;
		} = {},
	): Promise<HarnessProbeResult> {
		const inst = await this.instances.resolve({
			harness: id,
			instance: opts.instance,
		});
		const seq = this.reserve(inst.key);
		const release = useAgentProgram(id);
		try {
			const inputs = await this.probeInputs(inst);
			// A person's own Check says the account may be fixed; a check never calls the model to prove it.
			if (!opts.requireIsolation && !opts.model)
				this.models.dropStops(
					(owner, stop) =>
						owner === inst.key ||
						(!inst.id && !!sharedStop(id, owner, stop, this.savedNames)),
				);
			return await this.sharedProbe(
				inst,
				inputs,
				seq,
				opts.requireIsolation ? "isolated" : "explicit",
				opts.model,
			);
		} finally {
			release();
		}
	}

	private sharedProbe(
		inst: ResolvedInstance,
		{
			runtime,
			guard,
			configPaths,
		}: Awaited<ReturnType<HarnessService["probeInputs"]>>,
		seq: number,
		request: "isolated" | "explicit" | "readiness",
		model?: string,
	): Promise<HarnessProbeResult> {
		const mode = request === "isolated" ? "isolated" : "normal";
		// A check that names a model is joined only by one naming the same model.
		const slot = model ? JSON.stringify([inst.key, model]) : inst.key;
		let running = this.inFlight.get(slot);
		if (running?.runtimeKey !== guard.key) {
			running = { login: inst.key, runtimeKey: guard.key };
			this.inFlight.set(slot, running);
		}
		if (running[mode]) return running[mode];
		if (running.isolated) {
			if (request !== "explicit") return running.isolated;
			// Only a manual Check can retry a declined sweep. A send can leave while it waits.
			return running.isolated.catch((error: unknown) => {
				if (!(error instanceof CheckNotIsolatedError)) throw error;
				return this.check(inst.harness, {
					instance: inst.id,
					...(model ? { model } : {}),
				});
			});
		}
		const run = async () => {
			const answer = await this.probe.check(inst.harness, runtime, guard, seq, {
				...(mode === "isolated" ? { requireIsolation: true } : {}),
				key: inst.key,
				configPaths,
				...(model ? { model } : {}),
			});
			void this.persistChecks();
			return answer;
		};
		const result = (
			model ? this.afterModelChecks(inst.key, run) : run()
		).finally(() => {
			delete running[mode];
			if (
				!running.normal &&
				!running.isolated &&
				this.inFlight.get(slot) === running
			)
				this.inFlight.delete(slot);
		});
		running[mode] = result;
		return result;
	}

	/**
	 * Home's ask for an agent never checked: the startup sweep's isolated check, never an
	 * un-isolated launch; an off agent or one with no safe check is refused (#1239).
	 */
	async backgroundCheck(
		id: HarnessId,
		instance: string | null = null,
		model?: string,
	): Promise<HarnessProbeResult> {
		if (await this.isOff(id))
			throw new HarnessSettingsError(this.offMessage(id));
		if (!checksInBackground(id))
			throw new HarnessSettingsError(
				`${HARNESS_REGISTRY[id].label} has no background check. Check it in Settings, Agent.`,
			);
		try {
			return await this.check(id, {
				requireIsolation: true,
				instance,
				...(model ? { model } : {}),
			});
		} catch (err) {
			if ((err as Error).name !== "CheckNotIsolatedError") throw err;
			throw new HarnessSettingsError(
				`${HARNESS_REGISTRY[id].label}: ${(err as Error).message}. Check it in Settings, Agent.`,
			);
		}
	}

	/** The next probe start number for `key`, taken before any await so an older read never outranks a newer one. */
	private reserve(key: string): number {
		const seq = (this.started.get(key) ?? 0) + 1;
		this.started.set(key, seq);
		return seq;
	}

	/** The runtime and its key from one settings and env read, so a probe is keyed by what it ran (#1171). */
	private async probeInputs(target: ResolvedInstance) {
		let settings: LaunchSettings;
		let stored: typeof this.lastStored;
		let epoch: number;
		do {
			epoch = this.cacheEpoch;
			settings = await this.launchSettings();
			stored = await this.readEnv();
		} while (epoch !== this.cacheEpoch);
		const inst = this.edited.get(target.key) ?? target;
		const reason = settings.unavailable?.[inst.harness];
		if (reason) throw new HarnessSettingsError(reason);
		const key = this.runtimeKey(inst, settings, stored);
		this.models.checked(inst.key, key);
		const runtime = this.runtimeOf(inst, settings, stored);
		return {
			runtime,
			configPaths: modelConfigPaths(inst.harness, configDirOf(inst, settings), {
				...process.env,
				...runtime.env,
			}),
			guard: {
				key,
				current: () =>
					this.removed.has(inst.key) ? null : this.runtimeKey(inst),
			},
		};
	}

	/**
	 * A Settings read stats the agent's model config files: an edit since the kept list was read
	 * drops it and starts a background check, shown as `checking` from this read on.
	 */
	private async refreshOnConfigEdit(
		inst: ResolvedInstance,
		s: HarnessSettings,
		env: Record<string, string> = {},
	): Promise<void> {
		const { key, harness } = inst;
		const paths = modelConfigPaths(harness, configDirOf(inst, s), {
			...process.env,
			...env,
		});
		if (!(await this.models.configChanged(key, paths))) return;
		void this.persistChecks();
		if (s.off?.includes(harness) || !checksInBackground(harness)) return;
		this.refreshing.add(key);
		void this.backgroundCheck(harness, inst.id)
			.catch((err: unknown) =>
				this.logger.warn(
					`${harness}: check after a config edit failed: ${(err as Error).message}`,
				),
			)
			.finally(() => this.refreshing.delete(key));
	}

	/** Turned off in Settings, unless `PRISMALENS_HARNESS` names it. */
	private async isOff(id: HarnessId): Promise<boolean> {
		const settings = await this.getSettings();
		return (
			(settings.off?.includes(id) ?? false) &&
			process.env.PRISMALENS_HARNESS?.trim() !== id
		);
	}

	private offMessage(id: HarnessId): string {
		return `${HARNESS_REGISTRY[id].label} is off. Turn it on in Settings → Agents.`;
	}

	/**
	 * Would a run on this agent start? A remembered `answers-acp` under a day
	 * old, else a check now: a remembered failure is checked again, so signing
	 * in takes effect on the next run (#673 w9). `null` asks for the agent's own
	 * default, as dispatch does; `undefined` takes Settings'.
	 */
	async ensureReady(
		id: HarnessId,
		model?: string | null,
		instance?: string | null,
	): Promise<Readiness> {
		const off = { ready: false, reason: this.offMessage(id) } as const;
		if (await this.isOff(id)) return off;
		const inst = await this.instances.resolve({ harness: id, instance });
		const settings = await this.launchSettings();
		const reason = settings.unavailable?.[id];
		if (reason) return { ready: false, reason };
		const chosenBy = (c: Check) =>
			model === null
				? (c.servedModel ?? null)
				: (model ?? settings.models?.[id] ?? this.runModelOf(id));
		const remembered = this.models.checked(
			inst.key,
			this.runtimeKey(inst, settings),
		);
		const fresh =
			remembered?.outcome === "answers-acp" &&
			clock.now() - Date.parse(remembered.at) < READY_CHECK_TTL_MS;
		const check = fresh ? remembered : await this.checkOnce(inst);
		if (!check)
			return {
				ready: false,
				reason: `${HARNESS_REGISTRY[id].label}: the readiness check did not run`,
			};
		// Turned off while the probe ran: its answer no longer stands.
		if (!fresh && (await this.isOff(id))) return off;
		if (check.outcome !== "answers-acp")
			return { ready: false, reason: notReadyReason(id, check) };
		const chosen = chosenBy(check);
		// A warning, not a refusal: the login list misses keys set in config files, AWS and ADC (#1222).
		if (providerSignIn(id, check, chosen) === "signed-out") {
			const warning = providerSignedOutLine(id, chosen);
			this.logger.warn(`Starting anyway: ${warning}`);
			return { ready: true, warning };
		}
		return { ready: true };
	}

	/** `requireIsolation`: a check nobody asked for starts only isolated (#1180 R1). */
	private async checkOnce(
		target: HarnessId | ResolvedInstance,
		opts: { requireIsolation?: boolean } = {},
	): Promise<Check | null> {
		const inst = typeof target === "string" ? externalInstance(target) : target;
		const id = inst.harness;
		const seq = this.reserve(inst.key);
		try {
			const release = useAgentProgram(id);
			try {
				const inputs = await this.probeInputs(inst);
				if (opts.requireIsolation && !inputs.runtime.launch) return null;
				await this.sharedProbe(
					inst,
					inputs,
					seq,
					opts.requireIsolation ? "isolated" : "readiness",
				);
				// Edited while the check ran: its answer is the old setup's, so the new one is checked.
				if (
					this.edited.has(inst.key) &&
					inputs.guard.current() !== null &&
					inputs.guard.current() !== inputs.guard.key
				)
					return this.checkOnce(inst, opts);
				return this.models.checked(inst.key, this.runtimeKey(inst)) ?? null;
			} finally {
				release();
			}
		} catch (err) {
			if (opts.requireIsolation && err instanceof MissingOwnAdapter)
				return null;
			this.logger.warn(
				`Readiness check for ${id} failed: ${(err as Error).message}`,
			);
			return null;
		}
	}

	/** Reads the agent's own default from the user's settings file; tests swap it (#673 w21). */
	localDefaultOf: (
		id: HarnessId,
		env?: Record<string, string>,
	) => LocalDefault = (id, env) =>
		localDefault(id, env ? { ...process.env, ...env } : process.env, {
			onDebug: (m) => this.logger.debug(m),
		});

	/** A mode's name as the agent's last check listed it; the id when it listed none (#673 w21). */
	modeName(harness: string | null, modeId: string | null): string | null {
		if (!modeId) return null;
		const id = HARNESS_IDS.find((h) => h === harness);
		const listed = id ? this.models.checked(id)?.modes : null;
		return listed?.find((m) => m.id === modeId)?.name ?? modeId;
	}

	/** Whether boot resumes the runs a restart cut off (#981); on unless turned off. */
	async resumeAfterRestart(): Promise<boolean> {
		return (await this.getSettings()).resumeAfterRestart !== false;
	}

	private async launchSettings(): Promise<LaunchSettings> {
		const epoch = this.cacheEpoch;
		const [settings, copies, compat] = await Promise.all([
			this.getSettings(),
			this.installs?.launchCopies(),
			this.installs?.compatibility?.(),
		]);
		if (epoch !== this.cacheEpoch) return this.launchSettings();
		const unavailable: NonNullable<LaunchSettings["unavailable"]> = {};
		for (const id of HARNESS_IDS) {
			if (!HARNESS_REGISTRY[id].legacy) continue;
			const notice = await replacementNotice(id, { ...settings, copies });
			if (notice) unavailable[id] = notice;
		}
		if (epoch !== this.cacheEpoch) return this.launchSettings();
		this.lastSettings = {
			...settings,
			copies,
			compat,
			unavailable,
		};
		return this.lastSettings;
	}

	async getSettings(): Promise<HarnessSettings> {
		const epoch = this.cacheEpoch;
		const row = await this.prisma.setting.findUnique({
			where: { key: SETTING_KEY },
		});
		if (epoch !== this.cacheEpoch) return this.getSettings();
		return this.withEnvNames(this.parseSettings(row?.value));
	}

	private async withEnvNames(read: HarnessSettings): Promise<HarnessSettings> {
		const { envNames: _, ...rest } = read;
		const epoch = this.cacheEpoch;
		const envNames = Object.fromEntries(
			Object.entries(await this.readEnv()).map(([id, rows]) => [
				id,
				Object.keys(rows).sort(),
			]),
		);
		const settings: HarnessSettings = {
			...rest,
			...nonEmpty("envNames", envNames),
		};
		if (epoch === this.cacheEpoch)
			this.lastSettings = {
				...settings,
				copies: this.lastSettings.copies,
				unavailable: this.lastSettings.unavailable,
			};
		return settings;
	}

	private parseSettings(value: string | undefined): HarnessSettings {
		if (value === undefined) return { harness: "auto" };
		try {
			const parsed = JSON.parse(value) as Partial<HarnessSettings>;
			const harness =
				parsed.harness === "auto" ||
				HARNESS_IDS.includes(parsed.harness as HarnessId)
					? (parsed.harness as HarnessSettings["harness"])
					: "auto";
			const models = cleanModels(parsed.models);
			const efforts = cleanModels(parsed.efforts);
			const favourites = cleanFavourites(parsed.favourites);
			const customModels = cleanCustomModels(parsed.customModels);
			const localAgent = cleanLocalAgent(parsed.localAgent);
			const off = cleanIds(parsed.off);
			const added = cleanIds(parsed.added);
			const cleanProfile = cleanIds(parsed.cleanProfile);
			// A stored `agentModes` (before the two axes) is not read back (#673 w21).
			return {
				harness,
				...(off.length ? { off } : {}),
				...(added.length ? { added } : {}),
				...(cleanProfile.length ? { cleanProfile } : {}),
				...refreshMinutesField(parsed.refreshMinutes),
				...(Object.keys(models).length ? { models } : {}),
				...(favourites.length ? { favourites } : {}),
				...(Object.keys(efforts).length ? { efforts } : {}),
				...cleanAxes(parsed),
				...(Object.keys(customModels).length ? { customModels } : {}),
				...nonEmpty("hiddenModels", cleanLists(parsed.hiddenModels)),
				...nonEmpty("modelOrder", cleanLists(parsed.modelOrder)),
				...nonEmpty("binaryPaths", cleanModels(parsed.binaryPaths)),
				...nonEmpty(
					"agentSource",
					Object.fromEntries(
						HARNESS_IDS.flatMap((id) => {
							const source = parsed.agentSource?.[id];
							return source === "managed" || source === "own"
								? [[id, source]]
								: [];
						}),
					),
				),
				...nonEmpty(
					"ownAdapter",
					Object.fromEntries(
						HARNESS_IDS.flatMap((id) => {
							const own = parsed.ownAdapter?.[id];
							return typeof own === "boolean" ? [[id, own]] : [];
						}),
					),
				),
				...nonEmpty("configDirs", cleanModels(parsed.configDirs)),
				...nonEmpty("launchArgs", cleanArgs(parsed.launchArgs)),
				...nonEmpty("names", cleanModels(parsed.names)),
				...(localAgent ? { localAgent } : {}),
				...(parsed.strictEnv === true ? { strictEnv: true } : {}),
				...(parsed.resumeAfterRestart === false
					? { resumeAfterRestart: false }
					: {}),
				...sessionRows(parsed),
				...subagentLimitFields(
					parsed.subagentDepth,
					parsed.subagentConcurrency,
				),
				...(parsed.subagentsOnStop === "finish"
					? { subagentsOnStop: "finish" as const }
					: {}),
				...concurrencyField(parsed.concurrency),
				...(parsed.rewindSession === "replay"
					? { rewindSession: "replay" as const }
					: {}),
				...nonEmpty("useDefaults", cleanUseDefaults(parsed.useDefaults)),
				...nonEmpty("threadTitles", cleanThreadTitles(parsed.threadTitles)),
			};
		} catch {
			return { harness: "auto", accessLevels: lostLevels() };
		}
	}

	/** A later explicit choice wins even when it saves the same value again (#1557). */
	prepareManagedSelection(agent: HarnessId, reset: () => boolean) {
		const choice = this.sourceChoices.get(agent);
		return async () => {
			const selection = {
				current: () => !reset() && this.sourceChoices.get(agent) === choice,
				committed: false,
			};
			try {
				await this.updateSettings(
					{ agentSource: { [agent]: "managed" } },
					{ host: true, selection },
				);
			} catch (error) {
				if (!selection.committed) throw error;
				this.logger.warn(
					`Selected ${agent} but could not refresh agent settings.`,
				);
			}
			return selection.committed;
		};
	}

	/**
	 * `host`: the caller holds `admin:access`. Only then may it change what an
	 * agent runs, else a paired phone could pick the program (#907 decision 11).
	 */
	updateSettings(
		patch: HarnessSettingsPatch,
		opts: SettingsWriteOptions = { host: true },
	): Promise<HarnessSettings> {
		return this.settingsWrites(() => this.writeSettings(patch, opts));
	}

	private async writeSettings(
		patch: HarnessSettingsPatch,
		opts: SettingsWriteOptions,
	): Promise<HarnessSettings> {
		const touched = RUNTIME_FIELDS.filter((f) => patch[f] !== undefined);
		if (touched.length && !opts.host)
			throw new HarnessSettingsError(RUNTIME_HOST_ONLY, "FORBIDDEN");
		const current = await this.getSettings();
		const binaryPaths = mergeRuntime(
			current.binaryPaths,
			patch.binaryPaths,
			(_, raw) => programPath(raw),
		);
		const configDirs = mergeRuntime(
			current.configDirs,
			patch.configDirs,
			(id, raw) => {
				const row = HARNESS_REGISTRY[id];
				if (!row.configDir)
					throw new HarnessSettingsError(
						`${row.label} has no config directory setting.`,
					);
				return folderPath(raw);
			},
		);
		const launchArgs = mergeRuntime(
			current.launchArgs,
			patch.launchArgs,
			userArgs,
		);
		const localAgent =
			patch.localAgent === undefined
				? current.localAgent
				: patch.localAgent === null
					? undefined
					: {
							command: programPath(patch.localAgent.command),
							args: patch.localAgent.args,
						};
		const envValue = patch.env ? await this.envValue(patch.env) : undefined;
		const models = cleanModels({ ...current.models, ...patch.models });
		const favourites = cleanFavourites(patch.favourites ?? current.favourites);
		const efforts = cleanModels({ ...current.efforts, ...patch.efforts });
		const axes = cleanAxes(
			Object.fromEntries(
				AXES.map((axis) => [axis, { ...current[axis], ...patch[axis] }]),
			),
		);
		const customModels = cleanCustomModels({
			...current.customModels,
			...patch.customModels,
		});
		const hiddenModels = cleanLists({
			...current.hiddenModels,
			...patch.hiddenModels,
		});
		const modelOrder = cleanLists({
			...current.modelOrder,
			...patch.modelOrder,
		});
		const off = mergeIds(current.off, patch.off);
		const added = mergeIds(current.added, patch.added);
		const cleanProfile = mergeIds(current.cleanProfile, patch.cleanProfile);
		const turnedOff = off.filter((id) => !current.off?.includes(id));
		const turnedOn = (current.off ?? []).filter((id) => !off.includes(id));
		const harness = patch.harness ?? current.harness;
		// Off clears what would pick it for a new run; its other settings stay (#1171).
		const useDefaults = cleanUseDefaults({
			...current.useDefaults,
			...patch.useDefaults,
		});
		for (const use of MODEL_USES) {
			const named = useDefaults[use]?.harness;
			if (named && turnedOff.includes(named)) delete useDefaults[use];
		}
		const next: HarnessSettings = {
			harness:
				harness !== "auto" && turnedOff.includes(harness) ? "auto" : harness,
			...(off.length ? { off } : {}),
			...(added.length ? { added } : {}),
			...(cleanProfile.length ? { cleanProfile } : {}),
			...refreshMinutesField(patch.refreshMinutes ?? current.refreshMinutes),
			...(Object.keys(models).length ? { models } : {}),
			...(favourites.length ? { favourites } : {}),
			...(Object.keys(efforts).length ? { efforts } : {}),
			...axes,
			...(Object.keys(customModels).length ? { customModels } : {}),
			...nonEmpty("hiddenModels", hiddenModels),
			...nonEmpty("modelOrder", modelOrder),
			...nonEmpty("binaryPaths", binaryPaths),
			...nonEmpty(
				"agentSource",
				mergeRuntime(current.agentSource, patch.agentSource),
			),
			...nonEmpty(
				"ownAdapter",
				mergeRuntime(current.ownAdapter, patch.ownAdapter),
			),
			...nonEmpty("configDirs", configDirs),
			...nonEmpty("launchArgs", cleanArgs(launchArgs)),
			...nonEmpty("names", cleanModels({ ...current.names, ...patch.names })),
			...(localAgent ? { localAgent } : {}),
			...((patch.strictEnv ?? current.strictEnv) ? { strictEnv: true } : {}),
			...((patch.resumeAfterRestart ?? current.resumeAfterRestart) === false
				? { resumeAfterRestart: false }
				: {}),
			...sessionRows({
				coldResume: patch.coldResume ?? current.coldResume,
				coldResumeTokens: patch.coldResumeTokens ?? current.coldResumeTokens,
				resumeAfterLimit: patch.resumeAfterLimit ?? current.resumeAfterLimit,
				compactIdle: patch.compactIdle ?? current.compactIdle,
			}),
			...subagentLimitFields(
				patch.subagentDepth === undefined
					? current.subagentDepth
					: patch.subagentDepth,
				patch.subagentConcurrency === undefined
					? current.subagentConcurrency
					: patch.subagentConcurrency,
			),
			...((patch.subagentsOnStop ?? current.subagentsOnStop) === "finish"
				? { subagentsOnStop: "finish" as const }
				: {}),
			...concurrencyField(
				mergeConcurrency(current.concurrency, patch.concurrency),
			),
			...((patch.rewindSession ?? current.rewindSession) === "replay"
				? { rewindSession: "replay" as const }
				: {}),
			...nonEmpty("useDefaults", useDefaults),
			...nonEmpty(
				"threadTitles",
				cleanThreadTitles(
					patch.threadTitles === undefined
						? current.threadTitles
						: (patch.threadTitles ?? {}),
				),
			),
		};
		// The variables and the rest of the PATCH land together or not at all (#911).
		const saved = await this.prisma.$transaction(async (tx) => {
			if (opts.selection && !opts.selection.current()) return false;
			if (envValue !== undefined)
				await tx.setting.upsert({
					where: { key: ENV_KEY },
					update: { value: envValue, type: "encrypted" },
					create: {
						key: ENV_KEY,
						value: envValue,
						type: "encrypted",
						category: "ai",
					},
				});
			await tx.setting.upsert({
				where: { key: SETTING_KEY },
				update: { value: JSON.stringify(next), type: "json" },
				create: {
					key: SETTING_KEY,
					value: JSON.stringify(next),
					type: "json",
					category: "ai",
				},
			});
			return true;
		});
		if (!saved) return current;
		if (opts.selection) opts.selection.committed = true;
		for (const id of Object.keys(patch.agentSource ?? {}) as HarnessId[])
			this.sourceChoices.set(id, Symbol());
		const launchChanges = [
			...Object.keys(patch.binaryPaths ?? {}),
			...Object.keys(patch.agentSource ?? {}),
			...Object.keys(patch.ownAdapter ?? {}),
		] as HarnessId[];
		const accountChanges = [
			...Object.keys(patch.configDirs ?? {}),
			...Object.keys(patch.launchArgs ?? {}),
			...Object.keys(patch.env ?? {}),
			...(patch.localAgent !== undefined ? ["local"] : []),
		] as HarnessId[];
		const changed = new Set<HarnessId>([
			// The floor reaches every installed agent's env.
			...(patch.strictEnv !== undefined &&
			patch.strictEnv !== (current.strictEnv === true)
				? listHarnessStatus(this.selectionInput(next))
						.filter((h) => h.installed)
						.map((h) => h.id as HarnessId)
				: []),
			...launchChanges,
			...accountChanges,
		]);
		// Reads begun before the commit are stale from here on and cannot write the cache.
		this.cacheEpoch += 1;
		// The list, the picker and the run gate describe what the next run uses (#907 decision 13).
		const settings = await this.withEnvNames(next);
		// The floor and the binary are shared by a harness's isolated instances; its folder and rows are not (#1398).
		const shared = new Set<HarnessId>([
			...(patch.strictEnv !== undefined &&
			patch.strictEnv !== (current.strictEnv === true)
				? changed
				: []),
			...launchChanges,
		]);
		for (const id of changed) {
			this.models.forget(id);
			this.dropInFlight(id);
			if (checksInBackground(id))
				void this.checkOnce(id, { requireIsolation: true });
		}
		// A floor change reaches every instance, even one whose binary is absent right now.
		const floor =
			patch.strictEnv !== undefined &&
			patch.strictEnv !== (current.strictEnv === true);
		const moved = new Set<string>(accountChanges);
		const now = clock.date();
		for (const key of moved) this.accountSince.set(key, now);
		this.models.dropStops((owner) => floor || moved.has(owner));
		if (floor || shared.size)
			for (const i of await this.instances.list())
				if (floor || shared.has(i.harness)) {
					this.models.forget(i.id);
					this.dropInFlight(i.id);
				}
		if (changed.size) void this.persistChecks();
		for (const id of turnedOn)
			if (!changed.has(id) && checksInBackground(id))
				void this.checkOnce(id, { requireIsolation: true });
		return settings;
	}

	/** `current` with the patched variables encrypted in, or a refusal. */
	private patchedEnv(
		current: Record<string, string> | undefined,
		rows: Record<string, string | null>,
		refuse: (name: string) => string | null,
	): Record<string, string> {
		const credentials = this.credentials;
		if (!credentials)
			throw new HarnessSettingsError("Agent variables can't be stored here.");
		const next = { ...current };
		for (const [name, value] of Object.entries(rows)) {
			if (value === null) {
				delete next[name];
				continue;
			}
			const refused = refuse(name);
			if (refused) throw new HarnessSettingsError(refused);
			// An empty value would override a working host value; Remove is how to clear one (#911).
			if (value === "")
				throw new HarnessSettingsError(
					`${name} needs a value. Remove clears it.`,
				);
			if (name === "ANTHROPIC_BASE_URL" && !isSafeGatewayUrl(value))
				throw new HarnessSettingsError(
					`ANTHROPIC_BASE_URL must be https unless it points at this machine: ${value}`,
				);
			next[name] = credentials.encryptToBase64(value);
		}
		if (Object.keys(next).length > MAX_ENV_NAMES)
			throw new HarnessSettingsError("An agent takes at most 50 variables.");
		return next;
	}

	/** Validates every name and value, then returns the stored JSON with the ciphertext; a refusal saves nothing. */
	private async envValue(
		patch: NonNullable<HarnessSettingsPatch["env"]>,
	): Promise<string> {
		const stored = await this.readEnv();
		for (const [id, rows] of Object.entries(patch) as [
			HarnessId,
			Record<string, string | null> | undefined,
		][]) {
			if (!rows) continue;
			const next = this.patchedEnv(stored[id], rows, (name) =>
				refuseEnvName(id, name),
			);
			if (Object.keys(next).length) stored[id] = next;
			else delete stored[id];
		}
		return JSON.stringify(stored);
	}

	/**
	 * Env pin first, then the run's own agent, then the persisted pin, then auto.
	 * A selection whose harness cannot take its model is not runnable (#639 rec 4).
	 */
	async resolveSelection(
		requested: Pick<RunChoice, "harness" | "model" | "agentInstance"> = {},
		opts: { personStarted?: boolean } = {},
	): Promise<HarnessSelection> {
		const settings = await this.launchSettings();
		// An instance may run a program of its own while the agent's is not installed.
		const inst = requested.agentInstance
			? await this.instances.find(requested.agentInstance).catch(() => null)
			: null;
		return this.selectionFor(
			inst && inst.harness === requested.harness
				? settingsFor(inst, settings)
				: settings,
			requested,
			opts,
		);
	}

	private selectionFor(
		settings: LaunchSettings,
		requested: Pick<RunChoice, "harness" | "model">,
		opts: { personStarted?: boolean },
	): HarnessSelection {
		const env = process.env.PRISMALENS_HARNESS?.trim();
		const asked = requested.harness;
		const input = this.selectionInput(settings, opts.personStarted);
		// Off refuses every new turn on it, follow-ups included; only PRISMALENS_HARNESS wins (#1171 §11).
		const chosen =
			asked ?? (settings.harness === "auto" ? null : settings.harness);
		if (!env && chosen && settings.off?.includes(chosen))
			return {
				runnable: false,
				failure: "agent-off",
				reason: this.offMessage(chosen),
				harness: chosen,
				...(asked ? {} : { pinnedBy: "settings" as const }),
			};
		const selection = env
			? resolveHarnessSelection({
					...input,
					envHarness: env,
					pinSource: "env",
				})
			: asked
				? this.askedSelection(asked, input)
				: resolveHarnessSelection(
						settings.harness === "auto"
							? input
							: {
									...input,
									envHarness: settings.harness,
									pinSource: "settings",
								},
					);
		if (env && asked && selection.runnable && selection.harness !== asked)
			return {
				runnable: false,
				failure: "env-pinned-other",
				reason: `PRISMALENS_HARNESS="${env}" decides which agent runs on this machine; unset it to run ${HARNESS_REGISTRY[asked].label}.`,
				harness: asked,
				pinnedBy: "env",
			};
		if (!selection.runnable) return selection;
		const reason = refuseModel(
			selection.harness,
			requested.model !== undefined
				? (requested.model ?? undefined)
				: settings.models?.[selection.harness],
		);
		if (!reason) return selection;
		return {
			runnable: false,
			failure: "model-unsupported",
			reason,
			harness: selection.harness,
			...(selection.pinnedBy ? { pinnedBy: selection.pinnedBy } : {}),
		};
	}

	/** The agent's own login with its Settings binary path and config folder; null when it has none. */
	private signInOf(id: HarnessId, s: HarnessSettings): HarnessStatus["signIn"] {
		const row = HARNESS_REGISTRY[id];
		// A stored value moves where it logs in, and stored values are never shown; Windows ignores case (#1171).
		const stored = new Set(s.envNames?.[id]?.map((n) => n.toUpperCase()));
		if (row.loginEnvKeys?.some((k) => stored.has(k.toUpperCase()))) return null;
		const command = signInCommand(row, {
			copy: selectedCopy(row, launchProbeOf(s, id)) ?? undefined,
			...(s.binaryPaths?.[id] ? { binaryPath: s.binaryPaths[id] } : {}),
			...(s.configDirs?.[id] ? { configDir: s.configDirs[id] } : {}),
			platform: process.platform,
		});
		return command ? { command } : null;
	}

	/**
	 * The id of the model a new session of this agent opens on when none is asked for:
	 * what its last answering check saw, else a check now. Null when it names none.
	 */
	async defaultModelOf(
		id: HarnessId,
		instance?: string | null,
	): Promise<string | null> {
		const inst = await this.instances.resolve({ harness: id, instance });
		const settings = await this.launchSettings();
		const remembered = this.models.checked(
			inst.key,
			this.runtimeKey(inst, settings),
		);
		const check =
			remembered?.outcome === "answers-acp"
				? remembered
				: await this.checkOnce(inst);
		return check?.outcome === "answers-acp"
			? (check.servedModel ?? null)
			: null;
	}

	/** The last readiness check's verdict for this agent; null when none has run. */
	checkedOutcome(id: string): HarnessProbeOutcome | null {
		return this.models.checked(id)?.outcome ?? null;
	}

	/** The agent a run's own chip named: on PATH, or refused in the run's words. */
	private askedSelection(
		id: HarnessId,
		input: HarnessSelectionInput,
	): HarnessSelection {
		const row = HARNESS_REGISTRY[id];
		const found = resolveHarnessSelection({ ...input, envHarness: id });
		return found.runnable
			? { runnable: true, harness: id, auto: false }
			: {
					runnable: false,
					failure: found.failure,
					reason:
						input.unavailable?.[id] ??
						`${row.label} is not on this machine. Install: ${installHint(row)}`,
					harness: id,
				};
	}

	async getStatus(): Promise<HarnessesResponse> {
		const epoch = this.cacheEpoch;
		const settings = await this.launchSettings();
		const stored = await this.readEnv();
		if (epoch !== this.cacheEpoch) return this.getStatus();
		const pairs = new Map(
			HARNESS_IDS.map((id) => {
				const pair = agentPair(id, settings);
				this.models.checked(
					id,
					checkRuntimeKey(externalInstance(id), settings, stored, pair),
				);
				return [id, pair] as const;
			}),
		);
		const selection = this.selectionFor(settings, {}, { personStarted: true });
		const runtimes = new Map(
			HARNESS_IDS.map((id) => [id, this.listedRuntime(id, settings, stored)]),
		);
		const catalogue = this.models.catalogue();
		const listed = listHarnessStatus({
			...this.selectionInput(settings),
			envFor: (id) => ({ ...process.env, ...runtimes.get(id)?.env }),
		});
		const releases = this.updates
			? await this.updates.releases(
					listed.filter((h) => h.installed).map((h) => h.id as HarnessId),
				)
			: {};
		const lines = await Promise.all(
			listed.map((h) =>
				this.updates && h.installed
					? this.updates
							.commandsFor(
								h.id as HarnessId,
								settings,
								installedVersion(this.models.checked(h.id)),
								releases,
							)
							.catch(() => null)
					: null,
			),
		);
		const instances = await this.instances.list();
		await Promise.all([
			...listed
				.filter((h) => h.installed)
				.map((h) =>
					this.refreshOnConfigEdit(
						externalInstance(h.id),
						settings,
						runtimes.get(h.id)?.env,
					),
				),
			...instances.map((i) =>
				this.refreshOnConfigEdit(i, settings, this.decryptRows(i.env)),
			),
		]);
		if (epoch !== this.cacheEpoch) return this.getStatus();
		return {
			harnesses: listed.map((h, i) => {
				const off = settings.off?.includes(h.id) ?? false;
				const checked = this.models.checked(h.id);
				const model = settings.models?.[h.id] ?? this.runModelOf(h.id);
				const stops = this.accountStops(h.id);
				const missing = pairs.get(h.id)?.missing ?? null;
				const installed = h.installed && missing === null;
				const readiness = agentReadiness({
					launch: runtimes.get(h.id)?.launch,
					managedMissing: pairs.get(h.id)?.managedMissing,
					compat: settings.compat,
					id: h.id,
					isolated: false,
					env: { ...process.env, ...runtimes.get(h.id)?.env },
					missing,
					off,
					checked,
					model,
					stops,
				});
				return {
					...(lines[i] ?? {}),
					...h,
					label: settings.names?.[h.id] ?? h.label,
					...(this.isChecking(h.id) ? { checking: true } : {}),
					readiness,
					installed,
					runnable: installed && !off && this.checkPasses(h.id),
					providerSignIn: providerSignIn(h.id, checked, model),
					...(stops.length ? { accountStops: stops } : {}),
					off,
					added: settings.added?.includes(h.id) ?? false,
					...(settings.unavailable?.[h.id]
						? { replacementNotice: settings.unavailable[h.id], install: "" }
						: {}),
					signIn: settings.unavailable?.[h.id]
						? null
						: this.signInOf(h.id, settings),
					versionVsTested: testedPair(checked, h.tested),
					localDefault: this.localDefaultOf(h.id, runtimes.get(h.id)?.env),
					envVars: envVarStates(h.id, settings.envNames?.[h.id] ?? []),
					models: this.models.modelsFor(h.id, catalogue),
					modelFacts: this.models.factsOf(h.id, h.id),
					checked,
					...cleanProfileStatus(
						h.id,
						settings,
						{ ...process.env, ...runtimes.get(h.id)?.env },
						checked?.version ?? null,
					),
				};
			}),
			selection: selection.runnable
				? {
						runnable: true,
						harness: selection.harness,
						pinned: !selection.auto,
						pinnedBy: selection.pinnedBy ?? null,
						blockedReason: null,
					}
				: {
						runnable: false,
						harness: selection.harness ?? null,
						// A pin failure (env or persisted) is pinned; only "no-harness" is auto.
						pinned: selection.failure !== "no-harness",
						pinnedBy: selection.pinnedBy ?? null,
						blockedReason: selection.reason,
					},
			instances: instances.map((i) =>
				this.instanceStatus(i, settings, catalogue),
			),
		};
	}

	/** The instance a binding names; a missing or mismatched explicit one throws its refusal. */
	resolveInstance(
		harness: HarnessId,
		instance?: string | null,
	): Promise<ResolvedInstance> {
		return this.instances.resolve({ harness, instance });
	}

	/** A new isolated instance of `harness`; its first check runs on demand, like any agent's (#1398). */
	async createInstance(
		harness: HarnessId,
		label: string,
	): Promise<AgentInstance> {
		return this.instanceStatus(
			await this.instances.create(harness, label),
			await this.launchSettings(),
		);
	}

	/** What one instance runs and is called, merged into what it had; `null` clears a field. */
	updateInstance({
		id,
		...patch
	}: UpdateAgentInstanceInput): Promise<AgentInstance> {
		return this.settingsWrites(async () => {
			const was = await this.instances.find(id);
			const { harness } = was;
			const merged = <T>(
				next: T | null | undefined,
				current: T | undefined,
				clean: (raw: T) => T,
			) =>
				next === undefined ? current : next === null ? undefined : clean(next);
			const setup: InstanceSetup = {
				command: merged(patch.command, was.command, programPath),
				configDir: merged(patch.configDir, was.configDir, instanceFolder),
				launchArgs: merged(patch.launchArgs, was.launchArgs, (args) =>
					userArgs(harness, args),
				),
				env: patch.env
					? this.patchedEnv(was.env, patch.env, (name) =>
							refuseInstanceEnvName(harness, name),
						)
					: was.env,
			};
			const now = await this.instances.update(
				id,
				patch.label ?? was.label,
				setup,
			);
			this.edited.set(id, now);
			const moved =
				patch.configDir !== undefined ||
				patch.launchArgs !== undefined ||
				patch.env !== undefined;
			if (moved) {
				this.accountSince.set(id, clock.date());
				this.models.dropStops((owner) => owner === id);
			}
			if (moved || patch.command !== undefined) {
				this.models.forget(id);
				this.dropInFlight(id);
				void this.persistChecks();
				if (checksInBackground(harness))
					void this.checkOnce(now, { requireIsolation: true });
			}
			return this.instanceStatus(now, await this.launchSettings());
		});
	}

	/** Removes an added login and drops its kept check, saved one included, so nothing answers for it afterwards. */
	async removeInstance(id: string): Promise<void> {
		await this.instances.remove(id);
		this.removed.add(id);
		this.edited.delete(id);
		this.models.drop(id);
		this.dropInFlight(id);
		await this.persistChecks();
	}

	private isChecking(key: string): boolean {
		return (
			this.refreshing.has(key) ||
			[...this.inFlight.values()].some(({ login }) => login === key)
		);
	}

	private dropInFlight(key: string): void {
		for (const [slot, { login }] of this.inFlight)
			if (login === key) this.inFlight.delete(slot);
	}

	/** Its own sign-in and sign-out run in its home; the external login's variables and arguments never reach it (#1398). */
	private instanceStatus(
		i: AgentInstanceRow,
		shared: LaunchSettings,
		catalogue = this.models.catalogue(),
	): AgentInstance {
		const row = HARNESS_REGISTRY[i.harness];
		const s = settingsFor(i, shared);
		const envNames = Object.keys(i.env ?? {}).sort();
		const own = this.decryptRows(i.env);
		const sets = (names: readonly string[] = []) =>
			envNames.some((n) => names.includes(n.toUpperCase()));
		const pair = agentPair(i.harness, s);
		const checked = this.models.checked(i.id, checkRuntimeKey(i, s, {}, pair));
		const versionRefusal = this.models.versionRefusal(i);
		const stops = this.accountStops(i.harness, i.id);
		const models = this.models.offeredModels(i.harness, i.id, catalogue);
		const readiness = agentReadiness({
			launch: harnessLaunch(row, launchProbeOf(s, i.harness)) ?? undefined,
			managedMissing: pair.managedMissing,
			compat: s.compat,
			id: i.harness,
			isolated: true,
			env: {},
			missing: pair.missing,
			off: s.off?.includes(i.harness) ?? false,
			checked,
			model:
				s.models?.[i.harness] ?? this.models.runModel(i.harness, i.id, stops),
			stops,
			versionRefusal,
		});
		const opts = {
			copy: selectedCopy(row, launchProbeOf(s, i.harness)) ?? undefined,
			...(s.binaryPaths?.[i.harness]
				? { binaryPath: s.binaryPaths[i.harness] }
				: {}),
			instanceHome: i.home,
			platform: process.platform,
		};
		const staged = (args: readonly string[] | undefined) => {
			const command = args ? agentCommand(row, args, opts) : null;
			return command ? { command } : null;
		};
		return {
			id: i.id,
			harness: i.harness,
			label: i.label,
			home: i.home,
			command: i.command ?? null,
			configDir: i.configDir ?? null,
			launchArgs: i.launchArgs ?? [],
			envNames,
			createdAt: i.createdAt.toISOString(),
			...(models ? { models } : {}),
			...(this.isChecking(i.id) ? { checking: true } : {}),
			envModel: harnessEnvModel(i.harness, { ...process.env, ...own }),
			localDefault: this.localDefaultOf(i.harness, {
				...(row.configDir ? { [row.configDir.envKey]: i.home } : {}),
				...own,
			}),
			modelFacts: this.models.factsOf(i.id, i.harness),
			checked,
			readiness,
			...(stops.length ? { accountStops: stops } : {}),
			// A stored value moves where it logs in, and stored values are never shown.
			signIn: sets(row.loginEnvKeys) ? null : staged(row.signInArgs),
			signOut: sets(row.loginEnvKeys) ? null : staged(row.signOutArgs),
			endpoint: sets([row.instanceCredentials?.endpoint ?? ""])
				? null
				: endpointOf(row.instanceCredentials?.endpoint),
			note: instanceNote(row, process.env, (name) =>
				hostNameReaches(
					prismalensLaunchPolicy({ strict: s.strictEnv === true }),
					name,
				),
			),
			versionRefusal,
			keychain:
				row.instanceCredentials?.keychain?.platform === process.platform
					? row.instanceCredentials.keychain.entry
					: null,
		};
	}
}

/** The host's inherited endpoint variable, shown without userinfo or query credentials (#1398). */
function endpointOf(name: string | undefined): AgentInstance["endpoint"] {
	const url = name ? process.env[name]?.trim() : undefined;
	return name && url ? { name, url: redactAddress(url) } : null;
}

/** An isolated instance always uses its own home; the Settings folder is the external login's (#1398). */
function configDirOf(
	inst: ResolvedInstance,
	s: HarnessSettings,
): string | undefined {
	return inst.home ?? s.configDirs?.[inst.harness];
}

/** An instance's own variables; the harness's rows are its external login's. */
function rowsOf(
	stored: Partial<Record<HarnessId, Record<string, string>>>,
	inst: ResolvedInstance,
): Record<string, string> | undefined {
	return inst.id ? inst.env : stored[inst.harness];
}

/** The agent CLI's own version from the last check: behind a shipped adapter, its companion's. */
function installedVersion(checked: HarnessStatus["checked"]): string | null {
	return checked?.companionVersion ?? checked?.version ?? null;
}

/** The version a check read against the tested one, paired as Settings shows them (#818). */
function testedPair(
	checked: HarnessStatus["checked"],
	tested: HarnessStatus["tested"],
): HarnessStatus["versionVsTested"] {
	const cli = checked?.companionVersion ?? null;
	const ran = cli ?? checked?.version ?? null;
	return versionVsTested(ran, cli ? tested?.companion : tested?.version);
}

/** The session rows (#1024), each kept only when it differs from its default. */
function sessionRows(
	from: Partial<HarnessSettings>,
): Pick<
	HarnessSettings,
	"coldResume" | "coldResumeTokens" | "resumeAfterLimit" | "compactIdle"
> {
	const tokens = from.coldResumeTokens;
	return {
		...(from.coldResume === "compact" || from.coldResume === "send"
			? { coldResume: from.coldResume }
			: {}),
		...(typeof tokens === "number" &&
		Number.isInteger(tokens) &&
		tokens >= 0 &&
		tokens !== COLD_RESUME_TOKENS
			? { coldResumeTokens: tokens }
			: {}),
		...(from.resumeAfterLimit === false ? { resumeAfterLimit: false } : {}),
		...(from.compactIdle === true ? { compactIdle: true } : {}),
	};
}
