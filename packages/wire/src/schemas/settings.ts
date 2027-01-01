// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Settings schemas: harness detection, thread policy, danger zone, MCP.
 */

import { z } from "zod";
import {
	ACCESS_LEVELS,
	HARNESS_IDS,
	SANDBOX_STATES,
} from "../config/harness.js";
import { AgentInstanceIdSchema } from "./agent-instance.js";
import { BLOCKED_MODES } from "./provider-failure-values.js";
import { MODEL_LABELS } from "./settings-values.js";
import { SubagentLimitSchema, SubagentsOnStopSchema } from "./subagents.js";

// =============================================================================
// PERMISSION LEVEL (#673 w21 ruling 2026-10-10)
// =============================================================================

export const AccessLevelSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(ACCESS_LEVELS),
);
/** An agent's own permission mode id, picked in the composer when no level maps to it (#1101). */
export const AgentModeIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().min(1).max(64),
);

/**
 * The agent's own permission default, read from the user's settings file.
 * Null: no file or no key; a null level: a value with no PrismaLens
 * equivalent, or with `reason`, one that cannot run here; `unread`: the file
 * is there but could not be read.
 */
export const LocalDefaultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		permission: z
			.object({
				level: AccessLevelSchema.nullable(),
				file: z.string(),
				value: z.string(),
				reason: z.string().optional(),
				unread: z.literal(true).optional(),
			})
			.nullable(),
	}),
);
export type LocalDefault = z.infer<typeof LocalDefaultSchema>;

/** Harness setting: "auto" or an explicit harness ID. PRISMALENS_HARNESS overrides. */
export const HarnessSettingSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["auto", ...HARNESS_IDS]),
);
export type HarnessSetting = z.infer<typeof HarnessSettingSchema>;

/** One registry row as the Settings agent card shows it. */
/** A harness's `thought_level` option over ACP, with its own default (R4.2). */
export const EffortOptionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		/** The agent's own name for the option; absent on a check before. */
		name: z.string().optional(),
		values: z.array(z.string()),
		default: z.string().nullable(),
	}),
);
export type EffortOption = z.infer<typeof EffortOptionSchema>;

/** The agent's `speed` option for one model, by its own names; `value` is the one in force when it was read. */
export const SpeedOptionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string(),
		value: z.string().nullable(),
		choices: z.array(
			z.object({
				id: z.string(),
				name: z.string(),
				description: z.string().optional(),
			}),
		),
	}),
);
export type SpeedOption = z.infer<typeof SpeedOptionSchema>;

/** A permission mode as the agent's own ACP list names it (#673 w21). */
export const AgentModeOptionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		description: z.string().optional(),
	}),
);
export type AgentModeOption = z.infer<typeof AgentModeOptionSchema>;

/** Whether the agent's own OS sandbox holds a mode on this machine, and what the check saw (#673 w51). */
export const SandboxCheckSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum(SANDBOX_STATES),
		reason: z.string(),
	}),
);
export type SandboxCheck = z.infer<typeof SandboxCheckSchema>;

/** By mode id, `agent-default` included; null until a check ran. */
const SandboxChecksSchema = /* @__PURE__ */ lazySchema(() =>
	z.record(z.string(), SandboxCheckSchema),
);

/** One value of the agent's `thought_level` option, with its own name; `default` marks the agent's current one. */
export const EffortLevelSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		default: z.boolean(),
	}),
);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

const OptionFields = {
	id: z.string(),
	name: z.string(),
	description: z.string().optional(),
};
/** One config option as the agent lists it (ACP `configOptions`): a choice from a list, or on/off. */
export const AgentOptionSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		z.object({
			...OptionFields,
			category: z.string().optional(),
			type: z.literal("select"),
			value: z.string().nullable(),
			choices: z.array(z.object(OptionFields)),
		}),
		z.object({
			...OptionFields,
			category: z.string().optional(),
			type: z.literal("boolean"),
			value: z.boolean(),
		}),
	]),
);
export type AgentOption = z.infer<typeof AgentOptionSchema>;

/** What an agent offers while one model is selected. */
export const ModelOptionsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		options: z.array(AgentOptionSchema),
		/** The model id that picks each context window; absent unless the agent lists both for this model. */
		contextWindows: z
			.array(z.object({ model: z.string(), name: z.string() }))
			.optional(),
	}),
);
export type ModelOptions = z.infer<typeof ModelOptionsSchema>;

/** A starred model, across agents (R4.2). */
export const FavouriteModelSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.enum(HARNESS_IDS),
		model: z.string().min(1).max(200),
	}),
);
export type FavouriteModel = z.infer<typeof FavouriteModelSchema>;

/** A readiness check's verdict; only `answers-acp` is a pass. */
export const HarnessProbeOutcomeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["answers-acp", "sign-in-needed", "no-answer", "failed-to-start"]),
);
export type HarnessProbeOutcome = z.infer<typeof HarnessProbeOutcomeSchema>;

/** An env var name, POSIX-style (#907). */
export const EnvNameSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
);
/**
 * `set`: stored in PrismaLens, wins over the host. `env`: inherited from the
 * environment PrismaLens runs with. `unset`: neither (#907).
 */
export const ENV_VAR_STATES = ["unset", "set", "env"] as const;
export const AgentEnvVarSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: EnvNameSchema,
		state: z.enum(ENV_VAR_STATES),
		/** `set` and the host has it too, so the stored value overrides it (#911; Sources' `overridesEnv`). */
		inEnv: z.boolean().default(false),
	}),
);
export type AgentEnvVar = z.infer<typeof AgentEnvVarSchema>;

/** The account an agent reported as signed in (#1171); `label` is its own words. */
export const AgentAccountSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		label: z.string(),
		email: z.string().nullable(),
		organization: z.string().nullable(),
		plan: z.string().nullable().optional(),
	}),
);
export type AgentAccount = z.infer<typeof AgentAccountSchema>;

const AgentReadinessSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		binary: z
			.object({
				source: z.enum(["managed", "own"]),
				path: z.string(),
				version: z.string().nullable(),
			})
			.optional(),
		adapter: z
			.object({
				source: z.enum(["managed", "bundled", "own"]),
				path: z.string().optional(),
				version: z.string().nullable(),
			})
			.nullable()
			.optional(),
		fellBack: z.literal("managed-missing").optional(),
		rating: z
			.object({
				rating: z.enum(["supported", "graceful", "broken"]),
				note: z.string().optional(),
				use: z.string().optional(),
				fixed: z.boolean().optional(),
				component: z.string().optional(),
				version: z.string().optional(),
			})
			.optional(),
		ready: z.boolean(),
		shared: z.boolean(),
		state: z.enum([
			"ready",
			"off",
			"missing",
			"unchecked",
			"sign-in-needed",
			"login-unread",
			"account-stopped",
			"failed",
			"incompatible",
		]),
		missing: z.string().nullable(),
	}),
);
export type AgentReadiness = z.infer<typeof AgentReadinessSchema>;

/** A provider account that stopped an agent's last run, until a run on it succeeds or a person checks the agent. */
export const AccountStopSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The provider on a multi-provider agent; null is the agent's only account. */
		provider: z.string().nullable(),
		mode: z.enum(BLOCKED_MODES),
	}),
);

export const HarnessStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		checking: z.boolean().optional(),
		readiness: AgentReadinessSchema.optional(),
		id: z.string(),
		label: z.string(),
		binary: z.string(),
		installed: z.boolean(),
		replacementNotice: z.string().optional(),
		/** The version a compatibility run passed on; null when none has run. */
		tested: z
			.object({
				version: z.string(),
				date: z.string(),
				/** The agent CLI the adapter drove in that run (#818). */
				companion: z.string().optional(),
			})
			.nullable(),
		/** One-line install hint, shown when not installed. */
		install: z.string(),
		/** The model prismalens asks for when the operator set none; null means the harness's own default. */
		defaultModel: z.string().nullable(),
		/** The agent's own permission default, from the user's settings file (#673 w21). */
		localDefault: LocalDefaultSchema.default({ permission: null }),
		/** How the Model setting reaches this harness: ACP `session/set_config_option`, or not at all (R4.2). */
		modelVia: z.enum(["acp", "unsupported"]),
		/** One line the picker and the Settings check show: how to sign this harness in. */
		loginHint: z.string(),
		/** The model the host env names for this harness; a run with no model set uses it (walk f18). Absent from older APIs. */
		envModel: z
			.object({ key: z.string(), model: z.string() })
			.nullable()
			.default(null),
		/** Under WSL, a Windows install on PATH that cannot run here (#673 w8). Absent from older APIs. */
		windowsOnlyPath: z.string().nullable().default(null),
		/** Installed, not off, and no failed last check (#907, #1171). Only these are pickable. */
		runnable: z.boolean().default(false),
		/** Whether the agent holds a login for its chosen model's provider; `unchecked` when no check has read its logins, `na` when it has none to check. */
		providerSignIn: z
			.enum(["signed-in", "signed-out", "unchecked", "na"])
			.optional(),
		accountStops: z.array(AccountStopSchema).optional(),
		/** Turned off in Settings: auto and new runs skip it (#1171). */
		off: z.boolean().optional(),
		/** Put through Add agent without passing; listed so it can be signed in (#1171). */
		added: z.boolean().optional(),
		/** The agent's own login, staged in the terminal; null when it has none here (#1171). */
		signIn: z.object({ command: z.string() }).nullable().optional(),
		/** The agent's own sign-out and account switch, staged like Sign in; null under the same stored-env rule (#1180). */
		signOut: z.object({ command: z.string() }).nullable().optional(),
		switchAccount: z.object({ command: z.string() }).nullable().optional(),
		/** How to update it: a command to stage, or its documented route as text (#1180). */
		update: z
			.union([
				z.object({ command: z.string() }),
				z.object({ line: z.string() }),
			])
			.nullable()
			.optional(),
		/** A newer npm release than the installed one, read daily under Check for updates (#1180). */
		newerRelease: z.string().nullable().optional(),
		/** The version it ran against the tested one; null when either is unknown. */
		versionVsTested: z.enum(["older", "same", "newer"]).nullable().optional(),
		/** The program Binary path names: the agent's own CLI, not its adapter; empty for the local agent. */
		cliBinary: z.string().default(""),
		/** Provider key names the agent reads; Add agent's sign-in step offers them (#907). */
		providerKeys: z.array(z.string()).default([]),
		/** Its variables by name and state, never a value (#907). Absent from older APIs. */
		envVars: z.array(AgentEnvVarSchema).default([]),
		/** The env var Config directory sets, and what unset means; null when the agent has none. */
		configDir: z
			.object({ envKey: z.string(), shownDefault: z.string() })
			.nullable()
			.default(null),
		/**
		 * Models to suggest (#639). `harness`: the list the harness itself offered at
		 * its last readiness check, which wins. `catalogue`: prismalens's model
		 * catalogue as of `asOf`. Suggestions only; any id is accepted as typed.
		 */
		models: z.object({
			source: z.enum(["harness", "catalogue"]),
			/**
			 * `unknown`: no check has read the agent's list, so the catalogue is a placeholder.
			 * `empty`: the agent listed none. `stale`: its config changed since. `confirmed`: as read.
			 */
			state: z.enum(["unknown", "empty", "stale", "confirmed"]).optional(),
			asOf: z.string(),
			/** Why the agent's own list may not be what its endpoint serves, e.g. the endpoint did not answer. */
			note: z.string().optional(),
			entries: z.array(
				z.object({
					id: z.string(),
					name: z.string(),
					status: z.string().nullable(),
					/** A tier that trains on the prompts it is sent, whatever its status. */
					training: z.boolean().optional(),
					/** Its maker's models.dev id, from the harness registry; null when unknown (#1101). */
					maker: z.string().nullable().optional(),
					/** The catalogue names this entry as the agent's thread-name writer. */
					naming: z.boolean().optional(),
					/** The agent's own line for the entry; a `default` entry's names the model it runs (#907). */
					description: z.string().optional(),
				}),
			),
		}),
		/**
		 * The Clean profile switch (#1180 §3.4): `offered` when this agent has one that holds on this
		 * machine; `reason` says why not. Absent on an agent with none.
		 */
		cleanProfile: z
			.object({
				offered: z.boolean(),
				on: z.boolean(),
				reason: z.string().optional(),
			})
			.optional(),
		/** By model id: its effort levels and speeds (null: it lists none), as a check read them. */
		modelFacts: z
			.record(
				z.string(),
				z.object({
					efforts: z.array(EffortLevelSchema).nullable(),
					speed: SpeedOptionSchema.nullable(),
				}),
			)
			.optional(),
		/**
		 * What the last readiness check read from the harness itself (R4.2 d4,
		 * R4.3 d2); null until one has run, which the picker says as "pending a check".
		 * Every outcome is kept; only `answers-acp` lets a run start (#673 w9).
		 */
		checked: z
			.object({
				at: z.string(),
				outcome: HarnessProbeOutcomeSchema,
				/** The check's one line, as Settings shows it. */
				detail: z.string(),
				/** The version the agent reported; null when it reported none (#818 w5-31). */
				version: z.string().nullable().default(null),
				adapterPath: z.string().optional(),
				/** The agent CLI's own version behind a shipped adapter, from `--version` (#818). */
				companionVersion: z.string().nullable().default(null),
				/** The model it reported as current: the agent's own model row names this, never a PrismaLens choice. */
				servedModel: z.string().nullable(),
				effort: EffortOptionSchema.nullable(),
				/** The agent's own permission modes; null when it advertised none. */
				modes: z.array(AgentModeOptionSchema).nullable().default(null),
				/** The effort levels the agent offered, by name; null when it offered none. */
				efforts: z.array(EffortLevelSchema).nullable().default(null),
				images: z.boolean(),
				/** ACP `mcpCapabilities.http`: it takes HTTP MCP servers (#1180 §3.3); absent on a check before. */
				mcpHttp: z.boolean().optional(),
				sandbox: SandboxChecksSchema.nullable().default(null),
				account: AgentAccountSchema.nullable().optional(),
				/** The agent's own sign-in methods, by name, when it asked for one. */
				signInMethods: z.array(z.string()).optional(),
				/** The providers a multi-provider agent holds a login for, by its names; null when its list could not be read. */
				providers: z.array(z.string()).nullable().optional(),
				/** A later check that did not answer; the pass above stands (#1171). */
				lastTry: z
					.object({
						at: z.string(),
						outcome: HarnessProbeOutcomeSchema,
						detail: z.string(),
					})
					.nullable()
					.optional(),
			})
			.nullable()
			.optional(),
	}),
);
export type HarnessStatus = z.infer<typeof HarnessStatusSchema>;

/** Would a thread start right now? The gate's own words, never rewritten. */
export const HarnessSelectionStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		runnable: z.boolean(),
		harness: z.string().nullable(),
		/** Pinned rather than auto-selected, by PRISMALENS_HARNESS or by Settings → Agent. */
		pinned: z.boolean(),
		pinnedBy: z.enum(["env", "settings"]).nullable(),
		blockedReason: z.string().nullable(),
	}),
);
export type HarnessSelectionStatus = z.infer<
	typeof HarnessSelectionStatusSchema
>;

const ModelIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().min(1).max(200),
);
const EffortValueSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().min(1).max(64),
);
/** A custom model with the name and labels the person gave it (#1180). */
export const CustomModelSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: ModelIdSchema,
		name: z.string().max(80).optional(),
		labels: z.array(z.enum(MODEL_LABELS)).max(3).optional(),
	}),
);
const CustomModelsSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(z.union([ModelIdSchema, CustomModelSchema])).max(50),
);
const PathSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().trim().min(1).max(1024),
);
const ModelListSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(ModelIdSchema).max(500),
);
const LaunchArgsSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(z.string().max(1024)).max(32),
);
const AgentNameSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().trim().min(1).max(64),
);
/** The one local ACP agent: a command and its arguments, no shell (#907). */
export const LocalAgentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		command: PathSchema,
		args: LaunchArgsSchema,
	}),
);
export type LocalAgent = z.infer<typeof LocalAgentSchema>;
/** The refusal a paired device gets for a runtime field (#907). */
export const RUNTIME_HOST_ONLY =
	"Only the owner can change what an agent runs.";

/** Uses with their own default agent and model (#1101 cat 18); a new thread uses `harness` and `models`. */
export const MODEL_USES = ["delegate"] as const;
export const ModelUseSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(MODEL_USES),
);
export type ModelUse = z.infer<typeof ModelUseSchema>;
export const UseDefaultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.enum(HARNESS_IDS),
		/** Absent: the agent's model for a new thread. */
		model: ModelIdSchema.optional(),
	}),
);
export type UseDefault = z.infer<typeof UseDefaultSchema>;

/** Settings → Models → Thread titles (#1101): a small model names each new thread on its own agent. */
export const THREAD_TITLE_STYLES = ["sentence", "verb-first"] as const;
export const ThreadTitleStyleSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(THREAD_TITLE_STYLES),
);
export const THREAD_TITLE_LENGTH = { min: 20, max: 80, default: 50 } as const;
export const ThreadTitleSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Absent is on. */
		enabled: z.boolean().optional(),
		/** Per agent; absent is the agent's naming model, else its smallest listed one, else no generated title. */
		models: z.partialRecord(z.enum(HARNESS_IDS), ModelIdSchema).optional(),
		maxLength: z
			.number()
			.int()
			.min(THREAD_TITLE_LENGTH.min)
			.max(THREAD_TITLE_LENGTH.max)
			.optional(),
		style: ThreadTitleStyleSchema.optional(),
	}),
);
export type ThreadTitleSettings = z.infer<typeof ThreadTitleSettingsSchema>;

/**
 * Persisted harness choice; PRISMALENS_HARNESS wins over it. The model is
 * stored per harness (#639): an id is in one harness's own format, so a model
 * set for one never reaches another.
 */
/** Settings → Agents → Check every, in minutes; 0 is off (#1180 §1.4). */
export const RefreshMinutesSchema = z.union([
	z.literal(0),
	z.literal(5),
	z.literal(15),
	z.literal(30),
	z.literal(60),
]);

/** A person's own number of runs at once; with none set there is no cap. `PRISMALENS_DISPATCH_CONCURRENCY` wins. */
const RunsAtOnceSchema = z.number().int().min(1);
/** Settings → Agents → Runs at once: a total, and a lower cap per agent where set. */
export const DispatchConcurrencySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		total: RunsAtOnceSchema.optional(),
		perAgent: z.partialRecord(z.enum(HARNESS_IDS), RunsAtOnceSchema).optional(),
	}),
);
export type DispatchConcurrency = z.infer<typeof DispatchConcurrencySchema>;

export const HarnessSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: HarnessSettingSchema,
		/** Model id per harness; a harness without one uses its default. */
		models: z.partialRecord(z.enum(HARNESS_IDS), ModelIdSchema).optional(),
		favourites: z.array(FavouriteModelSchema).optional(),
		/** Effort per harness, one of the values its `thought_level` option offers (R4.2). */
		efforts: z.partialRecord(z.enum(HARNESS_IDS), EffortValueSchema).optional(),
		/** Permission level per agent for the next run; unset follows the agent's own default (#673 w21). */
		accessLevels: z
			.partialRecord(z.enum(HARNESS_IDS), AccessLevelSchema)
			.optional(),
		/** Model ids the operator added per agent, shown in the picker beside the agent's own list (#673 w57). */
		customModels: z
			.partialRecord(z.enum(HARNESS_IDS), CustomModelsSchema)
			.optional(),
		/** Models left out of the picker per agent; a model the agent adds later shows (#907). */
		hiddenModels: z
			.partialRecord(z.enum(HARNESS_IDS), ModelListSchema)
			.optional(),
		/** The operator's model order per agent; ids it doesn't name follow in the agent's order. */
		modelOrder: z
			.partialRecord(z.enum(HARNESS_IDS), ModelListSchema)
			.optional(),
		/** The agent's own program, absolute; empty uses PATH. */
		binaryPaths: z.partialRecord(z.enum(HARNESS_IDS), PathSchema).optional(),
		agentSource: z
			.partialRecord(z.enum(HARNESS_IDS), z.enum(["managed", "own"]))
			.optional(),
		ownAdapter: z.partialRecord(z.enum(HARNESS_IDS), z.boolean()).optional(),
		/** The folder the agent's config-dir env var points at. */
		configDirs: z.partialRecord(z.enum(HARNESS_IDS), PathSchema).optional(),
		/** Passed to the agent's own program on every start. */
		launchArgs: z
			.partialRecord(z.enum(HARNESS_IDS), LaunchArgsSchema)
			.optional(),
		/** What the person calls an agent, in place of its own name. */
		names: z.partialRecord(z.enum(HARNESS_IDS), AgentNameSchema).optional(),
		localAgent: LocalAgentSchema.optional(),
		/** Agents turned off: kept, but skipped for new runs (#1171). */
		off: z.array(z.enum(HARNESS_IDS)).optional(),
		/** Agents put through Add agent that did not pass; listed anyway (#1171). */
		added: z.array(z.enum(HARNESS_IDS)).optional(),
		/** Agents whose runs skip the user's hooks and plugins, keeping the sign-in (#1180 §3.4). */
		cleanProfile: z.array(z.enum(HARNESS_IDS)).optional(),
		/** Minutes between background checks; 0 is off, absent is 15 (#1180 §1.4). */
		refreshMinutes: RefreshMinutesSchema.optional(),
		/** Only pass named variables: the agent gets an allowlist, not the user's environment (#817). */
		strictEnv: z.boolean().optional(),
		/** Runs a restart cut off carry on when PrismaLens starts again (#981); absent is on. */
		resumeAfterRestart: z.boolean().optional(),
		/** A long-idle thread with a large context (#1024): ask first (absent), compact first, or send as is. */
		coldResume: z.enum(["ask", "compact", "send"]).optional(),
		/** Only ask above this many context tokens; absent is 50,000. */
		coldResumeTokens: z.number().int().min(0).max(10_000_000).optional(),
		/** A usage limit schedules a resume at its reset (#1024); absent is on. */
		resumeAfterLimit: z.boolean().optional(),
		/** Compact idle threads before their agent's cache expires (#1024); absent is off. */
		compactIdle: z.boolean().optional(),
		/** Names of the variables set per agent; values are never read back. */
		envNames: z
			.partialRecord(z.enum(HARNESS_IDS), z.array(EnvNameSchema))
			.optional(),
		/** In-session sub-agents (#1024 spec B): unset is the agent's own default. */
		subagentDepth: SubagentLimitSchema.optional(),
		subagentConcurrency: SubagentLimitSchema.optional(),
		/** When the user stops a turn: its running sub-agents stop too, or finish; absent is stop. */
		subagentsOnStop: SubagentsOnStopSchema.optional(),
		/** Runs at once, in total and per agent (#1334 L10); absent total is no cap. */
		concurrency: DispatchConcurrencySchema.optional(),
		/** When the user edits a sent message: keep the agent's session up to it, or replay; absent is fork (#1193). */
		rewindSession: z.enum(["fork", "replay"]).optional(),
		/** Delegates follow the parent thread unless configured here. */
		useDefaults: z.partialRecord(ModelUseSchema, UseDefaultSchema).optional(),
		threadTitles: ThreadTitleSettingsSchema.optional(),
		/** False on a paired device: runtime fields are the host's alone. */
		canEditRuntime: z.boolean().optional(),
	}),
);
export type HarnessSettings = z.infer<typeof HarnessSettingsSchema>;

/** A patch: `models` merges per harness, and `null` clears that harness's model. */
export const UpdateHarnessSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			harness: HarnessSettingSchema.optional(),
			models: z
				.partialRecord(z.enum(HARNESS_IDS), ModelIdSchema.nullable())
				.optional(),
			/** Replaces the whole list. */
			favourites: z.array(FavouriteModelSchema).max(100).optional(),
			/** Merges per harness; `null` goes back to the harness's own default. */
			efforts: z
				.partialRecord(z.enum(HARNESS_IDS), EffortValueSchema.nullable())
				.optional(),
			/** Each merges per harness; `null` goes back to the default. */
			accessLevels: z
				.partialRecord(z.enum(HARNESS_IDS), AccessLevelSchema.nullable())
				.optional(),
			/** Replaces that agent's list; `null` clears it. */
			customModels: z
				.partialRecord(z.enum(HARNESS_IDS), CustomModelsSchema.nullable())
				.optional(),
			/** Each replaces that agent's list; `null` clears it. */
			hiddenModels: z
				.partialRecord(z.enum(HARNESS_IDS), ModelListSchema.nullable())
				.optional(),
			modelOrder: z
				.partialRecord(z.enum(HARNESS_IDS), ModelListSchema.nullable())
				.optional(),
			/** Each merges per agent; `null` clears. Host only. */
			binaryPaths: z
				.partialRecord(z.enum(HARNESS_IDS), PathSchema.nullable())
				.optional(),
			agentSource: z
				.partialRecord(
					z.enum(HARNESS_IDS),
					z.enum(["managed", "own"]).nullable(),
				)
				.optional(),
			ownAdapter: z
				.partialRecord(z.enum(HARNESS_IDS), z.boolean().nullable())
				.optional(),
			configDirs: z
				.partialRecord(z.enum(HARNESS_IDS), PathSchema.nullable())
				.optional(),
			/** Replaces that agent's arguments; `null` clears them. Host only. */
			launchArgs: z
				.partialRecord(z.enum(HARNESS_IDS), LaunchArgsSchema.nullable())
				.optional(),
			/** Merges per agent; `null` goes back to the agent's own name. */
			names: z
				.partialRecord(z.enum(HARNESS_IDS), AgentNameSchema.nullable())
				.optional(),
			/** Merges per agent and name; a `null` value removes the name. Host only. */
			env: z
				.partialRecord(
					z.enum(HARNESS_IDS),
					z.record(EnvNameSchema, z.string().max(8192).nullable()),
				)
				.optional(),
			/** Each merges per agent; `false` takes it out. */
			off: z.partialRecord(z.enum(HARNESS_IDS), z.boolean()).optional(),
			added: z.partialRecord(z.enum(HARNESS_IDS), z.boolean()).optional(),
			/** Each merges per agent; `false` takes it out. Host only. */
			cleanProfile: z
				.partialRecord(z.enum(HARNESS_IDS), z.boolean())
				.optional(),
			/** Host only. */
			refreshMinutes: RefreshMinutesSchema.optional(),
			/** `null` removes the local agent. Host only. */
			localAgent: LocalAgentSchema.nullable().optional(),
			/** Only pass named variables (#817). Host only. */
			strictEnv: z.boolean().optional(),
			/** Resume runs a restart cut off (#981). Host only. */
			resumeAfterRestart: z.boolean().optional(),
			/** A long-idle thread with a large context (#1024): ask first (absent), compact first, or send as is. */
			coldResume: z.enum(["ask", "compact", "send"]).optional(),
			/** Only ask above this many context tokens; absent is 50,000. */
			coldResumeTokens: z.number().int().min(0).max(10_000_000).optional(),
			/** A usage limit schedules a resume at its reset (#1024); absent is on. */
			resumeAfterLimit: z.boolean().optional(),
			/** Compact idle threads before their agent's cache expires (#1024); absent is off. */
			compactIdle: z.boolean().optional(),
			/** `null` goes back to the agent's own default. Host only. */
			subagentDepth: SubagentLimitSchema.nullable().optional(),
			subagentConcurrency: SubagentLimitSchema.nullable().optional(),
			/** Host only. */
			subagentsOnStop: SubagentsOnStopSchema.optional(),
			/** `total: null` goes back to the default; `perAgent` merges per agent, `null` removes that cap. Host only. */
			concurrency: z
				.object({
					total: RunsAtOnceSchema.nullable().optional(),
					perAgent: z
						.partialRecord(z.enum(HARNESS_IDS), RunsAtOnceSchema.nullable())
						.optional(),
				})
				.optional(),
			rewindSession: z.enum(["fork", "replay"]).optional(),
			/** Merges per use; `null` goes back to the use's fallback. Host only. */
			useDefaults: z
				.partialRecord(ModelUseSchema, UseDefaultSchema.nullable())
				.optional(),
			/** Replaces the whole block; `null` goes back to the defaults. Host only. */
			threadTitles: ThreadTitleSettingsSchema.nullable().optional(),
		})
		.strict(),
);
export type UpdateHarnessSettings = z.infer<typeof UpdateHarnessSettingsSchema>;

/**
 * An isolated agent instance (#1398): its own config home under `H/agents/instances/<id>/home`.
 * It signs in on its own: the host's credentials named by the agent's `instanceCredentials` never reach it.
 */
export const AgentInstanceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		readiness: AgentReadinessSchema.optional(),
		id: AgentInstanceIdSchema,
		harness: z.enum(HARNESS_IDS),
		label: z.string(),
		/** Where it keeps its sign-in: `configDir`, else the folder PrismaLens made for it. */
		home: z.string(),
		/** Its own program; null runs the one the agent runs. */
		command: z.string().nullable().optional(),
		configDir: z.string().nullable().optional(),
		launchArgs: LaunchArgsSchema.optional(),
		/** Names only: a value never goes back to a client. */
		envNames: z.array(EnvNameSchema).optional(),
		createdAt: z.string(),
		/** Its own last check; null when never checked. */
		checked: HarnessStatusSchema.shape.checked,
		modelFacts: HarnessStatusSchema.shape.modelFacts,
		localDefault: HarnessStatusSchema.shape.localDefault,
		models: HarnessStatusSchema.shape.models.optional(),
		checking: HarnessStatusSchema.shape.checking,
		accountStops: HarnessStatusSchema.shape.accountStops,
		envModel: HarnessStatusSchema.shape.envModel.optional(),
		/** Its own login and sign-out, staged in the terminal against its home; null when the agent has none. */
		signIn: z.object({ command: z.string() }).nullable().optional(),
		signOut: z.object({ command: z.string() }).nullable().optional(),
		/** The host variable routing its requests elsewhere, which it inherits; null when unset. */
		endpoint: z
			.object({ name: z.string(), url: z.string() })
			.nullable()
			.optional(),
		/** What it keeps of the user's setup and which host keys still reach it; null when the agent says nothing. */
		note: z.string().nullable().optional(),
		/** Why it cannot run on the version last checked; null when it can. */
		versionRefusal: z.string().nullable().optional(),
		/** The start of the vendor keychain entry name that may hold its token on this computer; removing the login leaves it. */
		keychain: z.string().nullable().optional(),
	}),
);
export type AgentInstance = z.infer<typeof AgentInstanceSchema>;

export const CreateAgentInstanceInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.enum(HARNESS_IDS),
		label: AgentNameSchema,
	}),
);
export type CreateAgentInstanceInput = z.infer<
	typeof CreateAgentInstanceInputSchema
>;

/** Absent keeps a field, `null` clears it; `env` merges per name. */
export const UpdateAgentInstanceInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: AgentInstanceIdSchema,
		label: AgentNameSchema.optional(),
		command: PathSchema.nullable().optional(),
		configDir: PathSchema.nullable().optional(),
		launchArgs: LaunchArgsSchema.nullable().optional(),
		env: z.record(EnvNameSchema, z.string().max(8192).nullable()).optional(),
	}),
);
export type UpdateAgentInstanceInput = z.infer<
	typeof UpdateAgentInstanceInputSchema
>;

export const HarnessesResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harnesses: z.array(HarnessStatusSchema),
		selection: HarnessSelectionStatusSchema,
		instances: z.array(AgentInstanceSchema),
	}),
);
export type HarnessesResponse = z.infer<typeof HarnessesResponseSchema>;

/** The readiness check's ACP handshake, on demand from Settings → Agent (#630, Unit D on #337). */
export const CheckHarnessInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.enum(HARNESS_IDS),
		/** An isolated instance of `id` (#1398); absent checks its external login. */
		agentInstance: AgentInstanceIdSchema.optional(),
		/** Home's ask for an agent never checked: only the isolated check the startup sweep runs (#1239). */
		background: z.boolean().optional(),
		/** Also read the options this model offers; the agent's own model keeps the rest of the check. */
		model: ModelIdSchema.optional(),
	}),
);
export type CheckHarnessInput = z.infer<typeof CheckHarnessInputSchema>;

/** `initialize` + `session/new`, and the asked model's switch, no prompt turn. Four outcomes; `detail` is the words Settings shows, one line. */
export const HarnessProbeResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.enum(HARNESS_IDS),
		agentInstance: z.string().optional(),
		outcome: HarnessProbeOutcomeSchema,
		detail: z.string(),
		hard: z.literal(false),
		version: z.string().nullable().optional(),
		adapterPath: z.string().optional(),
		companionVersion: z.string().nullable().optional(),
		/** The models the harness itself offers (ACP `configOptions`, category `model`); these win over the catalogue. */
		models: z
			.array(
				z.object({
					id: z.string(),
					name: z.string(),
					description: z.string().optional(),
				}),
			)
			.optional(),
		servedModel: z.string().nullable().optional(),
		effort: EffortOptionSchema.nullable().optional(),
		modes: z.array(AgentModeOptionSchema).nullable().optional(),
		efforts: z.array(EffortLevelSchema).nullable().optional(),
		images: z.boolean().optional(),
		/** By model id: the agent's own model, and the asked one when the agent took it. */
		modelOptions: z.record(z.string(), ModelOptionsSchema).optional(),
		/** What came of the asked `model`; a refusal leaves `outcome` as it was. */
		modelCheck: z
			.object({
				model: z.string(),
				outcome: z.enum(["read", "refused", "no-model-option", "no-answer"]),
				detail: z.string().optional(),
				/** Why the agent may still be on another model than its own; absent when it was put back. */
				notRestored: z.string().optional(),
			})
			.optional(),
		mcpHttp: z.boolean().optional(),
		sandbox: SandboxChecksSchema.nullable().optional(),
		account: AgentAccountSchema.nullable().optional(),
		signInMethods: z.array(z.string()).optional(),
		providers: z.array(z.string()).nullable().optional(),
	}),
);
export type HarnessProbeResult = z.infer<typeof HarnessProbeResultSchema>;

// =============================================================================
// DANGER ZONE
// =============================================================================

export const ResetDataInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		confirmation: z.literal("RESET"),
	}),
);
export type ResetDataInput = z.infer<typeof ResetDataInputSchema>;

export const FactoryResetInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		confirmation: z.literal("FACTORY RESET"),
	}),
);
export type FactoryResetInput = z.infer<typeof FactoryResetInputSchema>;

export const DangerOperationResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		success: z.boolean(),
		message: z.string().optional(),
		/** Previews whose work a factory reset could not stop; a restart ends it. */
		stillRunning: z.array(z.string()).optional(),
	}),
);
export type DangerOperationResult = z.infer<typeof DangerOperationResultSchema>;

import { type MCPServerId, mcpServerIdSchema } from "../config/mcp.js";
import { lazySchema } from "../lazy-schema.js";

/**
 * MCP server ID schema - re-exported from apps/runtime/src/host/config
 */
export const McpServerIdSchema = /* @__PURE__ */ lazySchema(
	() => mcpServerIdSchema,
);
export type McpServerId = MCPServerId;

/**
 * Per-server MCP configuration stored in DB
 */
export const McpServerSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		enabled: z.boolean().default(true),
		readOnlyMode: z.boolean().default(true),
		toolFilter: z.array(z.string()).optional(),
		// Custom transport overrides (optional - uses defaults if not set)
		customHttpUrl: z.string().url().optional(),
		customDockerImage: z.string().optional(),
	}),
);
export type McpServerSettings = z.infer<typeof McpServerSettingsSchema>;

/**
 * Full MCP settings structure stored in DB
 */
export const McpSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		servers: z.partialRecord(McpServerIdSchema, McpServerSettingsSchema),
	}),
);
export type McpSettings = z.infer<typeof McpSettingsSchema>;

/**
 * Update MCP settings input (partial update)
 */
export const UpdateMcpSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		servers: z
			.partialRecord(McpServerIdSchema, McpServerSettingsSchema.partial())
			.optional(),
	}),
);
export type UpdateMcpSettings = z.infer<typeof UpdateMcpSettingsSchema>;

/**
 * MCP server status (runtime state)
 */
export const McpServerStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		serverId: McpServerIdSchema,
		enabled: z.boolean(),
		readOnlyMode: z.boolean(),
		hasCredentials: z.boolean(),
		isReady: z.boolean(), // enabled && hasCredentials
		integrationType: z.string(),
		toolFilter: z.array(z.string()).optional(),
	}),
);
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

/**
 * Full MCP status response
 */
export const McpStatusResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		servers: z.array(McpServerStatusSchema),
	}),
);
export type McpStatusResponse = z.infer<typeof McpStatusResponseSchema>;

/**
 * Test MCP connection input
 */
export const TestMcpConnectionInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		serverId: McpServerIdSchema,
	}),
);
export type TestMcpConnectionInput = z.infer<
	typeof TestMcpConnectionInputSchema
>;

/**
 * Test MCP connection result
 */
export const TestMcpResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		success: z.boolean(),
		error: z.string().optional(),
		toolCount: z.number().optional(),
	}),
);
export type TestMcpResult = z.infer<typeof TestMcpResultSchema>;

/**
 * Product telemetry is off until the user chooses (`choice` null). `enabled` is
 * `choice === "on"` unless `forcedOff` (PRISMALENS_TELEMETRY=off, DO_NOT_TRACK, CI) wins.
 */
export const TelemetryChoiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["on", "off"]),
);
export type TelemetryChoice = z.infer<typeof TelemetryChoiceSchema>;

/**
 * Every event telemetry can send, with what Settings says it holds. The API's event names are
 * this list's keys, so an event with no sentence here does not compile.
 */
export const TELEMETRY_EVENTS = {
	setup_completed: "Sharing was turned on: sent once.",
	integration_configured: "An account was connected: GitHub, Slack or other.",
	run_started:
		"A thread's first turn started: which coding agent, and whether the thread is a chat, was started by hand or neither. Later turns send nothing.",
	run_finished:
		"A thread's first turn ended: its outcome, how long it took as one of four ranges, and a category for a failure.",
	install_active:
		"Once a day while PrismaLens is running: this install is active.",
} as const;

export const TelemetrySettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		choice: TelemetryChoiceSchema.nullable(),
		enabled: z.boolean(),
		forcedOff: z.boolean(),
		recentlySent: z.array(
			z.object({
				payload: z.record(z.string(), z.unknown()),
			}),
		),
	}),
);
export type TelemetrySettings = z.infer<typeof TelemetrySettingsSchema>;

/** "When an update is ready" on About (#1024 E): notify, or install once idle. */
export const UpdateAutoInstallSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["notify", "idle"]),
);
export type UpdateAutoInstall = z.infer<typeof UpdateAutoInstallSchema>;

export const UPDATE_INSTALL_BLOCKERS = [
	"not_installer",
	"not_host",
	"busy",
	"disabled",
] as const;
export const UpdateInstallAvailabilitySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		available: z.boolean(),
		blockedBy: z.enum(UPDATE_INSTALL_BLOCKERS).optional(),
		/** Turns running now: Install then asks to wait for them or stop them (now-rulings RUNSURVIVE1). */
		liveTurns: z.number().int().positive().optional(),
		/** The version Install when idle holds for the turns to end. */
		idleFor: z.string().optional(),
	}),
);
export type UpdateInstallAvailability = z.infer<
	typeof UpdateInstallAvailabilitySchema
>;

/** The release channel an install follows (#1024); nightly is npm-only. */
export const UpdateChannelSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["stable", "nightly"]),
);
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>;

/**
 * Settings → About (#717): what this copy is, whether a newer release is out,
 * and the commands to upgrade or uninstall it the way it was installed.
 */
export const AboutSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		version: z.string(),
		channel: z.enum(["npm", "installer", "homebrew", "scoop", "electron"]),
		ownerLabel: z.string().optional(),
		updateInstruction: z.string().optional(),
		updateAction: z
			.discriminatedUnion("kind", [
				z.object({ kind: z.literal("command"), command: z.string() }),
				z.object({
					kind: z.literal("download"),
					label: z.string(),
					url: z.string(),
				}),
				z.object({ kind: z.literal("source"), label: z.string() }),
			])
			.optional(),
		build: z.string().nullable(),
		workspaceDir: z.string(),
		/** Newest `data/backups/prismalens.<from>-<to>.<ms>.db`, made before a migration. */
		latestBackup: z.string().nullable(),
		update: z.object({
			check: z.enum(["disabled", "failed", "pending", "checked"]).optional(),
			/** Newest release with its downloads attached, or null when unknown. */
			latest: z.string().nullable(),
			available: z.boolean(),
			checkedAt: z.string().nullable(),
			/** The variable that turned the check off, or null when it runs. */
			disabledBy: z
				.enum(["PRISMALENS_UPDATE_CHECK", "DO_NOT_TRACK"])
				.nullable(),
			releaseNotesUrl: z.string().nullable(),
			/** `PRISMALENS_UPDATE_FEED`, the feed the desktop app reads in place of GitHub's, or null when unset. */
			feed: z.string().nullable().optional(),
			/** The release's own notes as sanitised Markdown, or null until fetched (#1024 E). */
			notes: z.string().nullable().optional(),
			publishedAt: z.string().nullable().optional(),
			/** Whether this caller may Install and restart now, and if not, why (#724). */
			install: UpdateInstallAvailabilitySchema.optional(),
		}),
		upgradeCommand: z.string(),
		uninstallCommand: z.string(),
		logsDir: z.string().optional(),
		runtime: z
			.object({
				node: z.string(),
				/** The OS name and release, to read. */
				os: z.string(),
				/** Node's `process.platform`, to match a build against. */
				platform: z.string(),
				arch: z.string(),
			})
			.optional(),
		autoInstall: UpdateAutoInstallSchema.optional(),
		/** "Check for updates" on About; the env switches in `disabledBy` still win. */
		checkForUpdates: z.boolean().optional(),
		updateChannel: z
			.object({
				/** The channel the check follows now. */
				current: UpdateChannelSchema,
				/** Set when `PRISMALENS_UPDATE_CHANNEL` decides it; About then can't change it. */
				fromEnv: z.boolean(),
				/** Why this copy's owner can't follow nightly, or null when it can (#1239). */
				nightlyBlockedBy: z
					.enum(["no_nightly_package", "unknown_owner"])
					.nullable(),
				/** The sentence that explains `nightlyBlockedBy` to the user. */
				nightlyBlockedText: z.string().nullable().optional(),
				/** On stable while running a nightly that no stable has overtaken: why it waits. */
				leavingNightly: z.string().nullable(),
				/** This copy is a nightly build, whatever channel is saved. */
				nightlyBuild: z.boolean().optional(),
			})
			.optional(),
	}),
);
export type About = z.infer<typeof AboutSchema>;

/** One `pl doctor` check, run in the API for About's diagnostics (#932). */
export const DoctorCheckSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		label: z.string(),
		status: z.enum(["ok", "warn", "fail"]),
		detail: z.string(),
		fix: z.string().optional(),
	}),
);
export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;

export const DiagnosticsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		checks: z.array(DoctorCheckSchema),
		ranAt: z.string(),
	}),
);
export type Diagnostics = z.infer<typeof DiagnosticsSchema>;

export const UPDATE_INSTALL_PHASES = [
	"idle",
	"downloading",
	"verifying",
	"installing",
	"restarting",
	"failed",
	"done",
] as const;

/** Where an Install and restart stands (#724); polled while the card shows progress. */
export const UpdateInstallStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		phase: z.enum(UPDATE_INSTALL_PHASES),
		/** The version being installed, or this copy's own version when idle. */
		version: z.string(),
		error: z.string().optional(),
		upgradeCommand: z.string(),
		/** Dispatch claims nothing new; queued work starts after the restart. */
		draining: z.boolean(),
	}),
);
export type UpdateInstallStatus = z.infer<typeof UpdateInstallStatusSchema>;

/** Whether the desktop may install a staged update as it quits: busy while a turn runs. */
export const QuitCheckSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ decision: z.enum(["idle", "busy"]) }),
);
export type QuitCheck = z.infer<typeof QuitCheckSchema>;

export const UpdatePrefsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		autoInstall: UpdateAutoInstallSchema.optional(),
		checkForUpdates: z.boolean().optional(),
		/** Saved to the workspace, where `pl upgrade` reads it too. */
		channel: UpdateChannelSchema.optional(),
	}),
);
export type UpdatePrefs = z.infer<typeof UpdatePrefsSchema>;

export const InstallUpdateInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The version the card offered; refused when the check now says otherwise. */
		version: z.string().regex(/^\d+\.\d+\.\d+$/),
		/** With turns running: install once they end, or stop them (each can continue once after the restart). */
		whenBusy: z.enum(["idle", "stop"]).optional(),
	}),
);

export const UpdateTelemetrySettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			choice: TelemetryChoiceSchema,
		})
		.strict(),
);
export type UpdateTelemetrySettings = z.infer<
	typeof UpdateTelemetrySettingsSchema
>;

/**
 * Keyboard remaps (#1101 cat 18): a shortcut id to the keys it now takes, in
 * the registry's own format (`Mod+K`, `G H`); an id left out keeps its default.
 */
export const ShortcutRemapsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		keys: z.record(z.string().min(1).max(64), z.string().min(1).max(64)),
	}),
);
export type ShortcutRemaps = z.infer<typeof ShortcutRemapsSchema>;

/**
 * The settings registered with `scope: "person"`: how this person reads, so any paired
 * device may write them.
 */
export const PERSON_SETTING_KEYS = [
	"pl.detailsBox",
	"pl.movableTabs",
	"pl.panelWidth",
	"pl.temporaryTabs",
	"pl.transcriptView",
] as const;

/** A person's settings that follow them across devices, by stored key (#1101 cat 12). */
export const PersonSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		values: z.partialRecord(z.enum(PERSON_SETTING_KEYS), z.string().max(200)),
	}),
);
export type PersonSettings = z.infer<typeof PersonSettingsSchema>;
