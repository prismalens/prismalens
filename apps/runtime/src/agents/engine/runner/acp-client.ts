// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createInterface, type Interface } from "node:readline";
import type {
	InitializeResponse,
	LoadSessionResponse,
	NewSessionResponse,
	SessionUpdate,
	StopReason,
	ToolCallStatus,
	ToolKind,
} from "@agentclientprotocol/sdk/unstable";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
	acpVersionError,
	CLIENT_PROTOCOL_VERSION,
} from "@prismalens/agent-host";
import type {
	Artifact,
	AskWhy,
	PermissionAskOutcome,
	RunFailure,
	TurnUsage,
} from "@prismalens/wire/schemas";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import type { AcpUpdate } from "../adapter/acp-adapter.js";
/**
 * ACP session over stdio (Agent Client Protocol v1, JSON-RPC). One session per
 * thread: `initialize` → `session/new` → one or more `session/prompt`
 * turns. Every `session/update` is yielded from the turn that caused it; every
 * `session/request_permission` is yielded as an ask, and answered by the injected
 * policy, which may wait on the operator (#673 w21). The child is
 * spawned as a child by the process launcher.
 */
import { createProcessLauncher } from "../launch/process.js";
import type {
	HarnessChild,
	HarnessLauncher,
	RunLimits,
} from "../launch/types.js";
import {
	type ElicitationAsk,
	type ElicitationParams,
	elicitationAsk,
	elicitationContent,
} from "../run/elicitation.js";
import type { GatewayCall } from "../run/gateway.js";
import {
	type AskContext,
	type AskWindow,
	type HeldOutcome,
	newAskId,
	type PermissionDecision,
	type PermissionPolicy,
	type PermissionRequest,
} from "../run/permission.js";
import { classifyFailure, errorFacts } from "../run/provider-failure.js";
import { turnUsageOf } from "../run/usage.js";
import { usageLimitText } from "../run/usage-limit.js";
import { wait } from "../wait.js";
import {
	AcpTimeoutError,
	classifyReopenFailure,
	OpenStopped,
	ReopenRefused,
} from "./reopen-refusal.js";

export type AcpStreamItem =
	/**
	 * `sessionId` is set only for a sub-agent's session, never the main one (#1025);
	 * `account` is the one signed in when a `usage_update` was queued (#1180).
	 */
	| {
			kind: "update";
			update: AcpUpdate;
			sessionId?: string;
			account?: string;
	  }
	/** The agent asked; the turn waits until a `permission` item answers `askId`. */
	| {
			kind: "permission_asked";
			askId: string;
			request: PermissionRequest;
			/** The ask's window, as {@link AcpSessionConfig.askWindow} gave it (#673 w21). */
			window?: AskWindow;
			/** Why the run asked instead of answering by its level (#1193). */
			why?: AskWhy;
	  }
	| {
			kind: "permission";
			askId: string;
			request: PermissionRequest;
			allowed: boolean;
			outcome: PermissionAskOutcome;
			why?: string;
			warn?: string;
			/** The standing allowance that answered it. */
			allowanceId?: string;
			/** The policy answered at once: no `permission_asked` came before it (#673 w21). */
			sync?: boolean;
	  }
	| { kind: "done"; stopReason: string; forced?: true; usage?: TurnUsage }
	| {
			kind: "error";
			message: string;
			failure?: RunFailure;
			refused?: true;
			/** The agent never answered the cancel, so it may still be writing. */
			forced?: true;
			/** The prompt was never sent: the agent had exited or the session was closed. */
			unsent?: true;
	  }
	/** Something outside the agent changed (a message was queued): the turn's reader looks (#820). */
	| { kind: "nudge" }
	/** The run's gateway saw the agent call one of PrismaLens's tools (#848). */
	| { kind: "harness_tool_call"; call: GatewayCall }
	/** The agent published an HTML artifact through the gateway (#871). */
	| { kind: "harness_artifact"; artifact: Artifact }
	/** The agent asked a question or for input through `elicitation/create` (#1024). */
	| {
			kind: "elicit_asked";
			askId: string;
			ask: ElicitationAsk;
			expiresAt: Date | null;
			toolCallId?: string;
			/** The sub-agent session that asked (#1025). */
			sessionId?: string;
	  }
	| { kind: "elicit_closed"; askId: string; closed: HeldOutcome };

/**
 * Every value the pinned SDK's types allow, for the fields a harness drifts on
 * first. The SDK's zod schemas are private and its transport drops or strips
 * what they reject, so the transport stays ours and these lists are how the
 * SDK stays the authority (#639 rec 2). The `Covers` check below fails to
 * compile when an SDK upgrade adds a value one of them lacks.
 */
const KNOWN_UPDATES = [
	"agent_message_chunk",
	"agent_thought_chunk",
	"available_commands_update",
	"compaction_summary_chunk",
	"compaction_update",
	"config_option_update",
	"current_mode_update",
	"cursor_update",
	"notice",
	"plan",
	"plan_removed",
	"plan_update",
	"prompt_suggestions_update",
	"session_info_update",
	"session_message",
	"session_message_chunk",
	"session_rewound",
	"subagent_update",
	"tool_call",
	"tool_call_update",
	"usage_update",
	"user_message_chunk",
] as const satisfies readonly SessionUpdate["sessionUpdate"][];
const KNOWN_TOOL_KINDS = [
	"read",
	"edit",
	"delete",
	"move",
	"search",
	"execute",
	"think",
	"fetch",
	"switch_mode",
	"other",
] as const satisfies readonly ToolKind[];
const KNOWN_TOOL_STATUSES = [
	"pending",
	"in_progress",
	"completed",
	"failed",
] as const satisfies readonly ToolCallStatus[];
const KNOWN_STOP_REASONS = [
	"end_turn",
	"max_tokens",
	"max_turn_requests",
	"refusal",
	"cancelled",
] as const satisfies readonly StopReason[];
type Covers<Union, List extends readonly unknown[]> = [
	Exclude<Union, List[number]>,
] extends [never]
	? true
	: never;
const _covers: [
	Covers<SessionUpdate["sessionUpdate"], typeof KNOWN_UPDATES>,
	Covers<ToolKind, typeof KNOWN_TOOL_KINDS>,
	Covers<ToolCallStatus, typeof KNOWN_TOOL_STATUSES>,
	Covers<StopReason, typeof KNOWN_STOP_REASONS>,
] = [true, true, true, true];
void _covers;

const KNOWN: Record<AcpDrift["field"], ReadonlySet<string>> = {
	sessionUpdate: new Set(KNOWN_UPDATES),
	kind: new Set(KNOWN_TOOL_KINDS),
	status: new Set(KNOWN_TOOL_STATUSES),
	stopReason: new Set(KNOWN_STOP_REASONS),
};

/** Whether the SDK knows this `sessionUpdate` kind; an unknown one is drift, shown as a plain row. */
export function isKnownUpdate(kind: unknown): boolean {
	return typeof kind === "string" && KNOWN.sessionUpdate.has(kind);
}

/**
 * A value the harness sent that the pinned SDK does not know. It is logged and the
 * message passes through unchanged; drift never fails a run. Extra fields are
 * not drift: ACP allows them (`_meta`, custom variants).
 */
export interface AcpDrift {
	method: "session/update" | "session/prompt";
	field: "sessionUpdate" | "kind" | "status" | "stopReason";
	value: string;
}

export interface AcpSessionConfig {
	command: string;
	args: string[];
	cwd: string;
	/** Sent instead of `cwd` when the agent advertises `additionalDirectories` (#918). */
	roots?: { cwd: string; additional: string[] };
	/** The child's whole env, a launch plan's (#916); tests and scripts that pass none hand it the host's. */
	env?: NodeJS.ProcessEnv;
	launcher?: HarnessLauncher;
	limits?: RunLimits;
	/** The harness's pid once spawned, so a later boot can prove it is gone (#981). */
	onSpawn?: (pid: number | undefined) => void;
	permission: PermissionPolicy;
	/** Sent as `_meta` when the session opens, awaited first; it must not reject. */
	sessionMeta?:
		| Record<string, unknown>
		| Promise<Record<string, unknown> | undefined>;
	sessionFailure?: boolean;
	/** Without `_session/steering`, a second `session/prompt` joins the turn under way, and is answered when that turn ends. */
	promptsJoin?: boolean;
	terminalOutputDelta?: boolean;
	/** Sub-agents outlive the turn that started them, reported as OpenCode 2.x does. */
	backgroundSubagents?: boolean;
	/** An ACP `authenticate` method sent after `initialize` when the agent listed it, or it is `unlisted` (#1235). */
	authenticate?: { methodId: string; unlisted?: boolean };
	initTimeoutMs?: number;
	/** Absent, a turn runs until it ends or is cancelled (#1334). */
	promptTimeoutMs?: number;
	/** Raw wire lines, both directions, for the run transcript. Best effort. */
	onWire?: (direction: "in" | "out", line: string) => void;
	/** Harness stderr as it arrives, so the host can log it (#600). */
	onStderr?: (chunk: string) => void;
	/** A value unknown to the ACP SDK, once per session per value. */
	onDrift?: (drift: AcpDrift) => void;
	/**
	 * Answers an elicitation (#1024): the run's ask policy decides whether anyone may.
	 * Absent, no elicitation capability is declared and every request is declined.
	 */
	elicit?: (
		ask: ElicitationAsk,
		ctx: { askId: string; signal: AbortSignal },
	) => { timeoutMs: number; outcome: Promise<HeldOutcome> } | HeldOutcome;
	/** Each ask's window, read when it arrives; the policy's own timeout when absent (#673 w21). */
	askWindow?: () => AskWindow;
	/** Reopen this session instead of starting one, by the path {@link reopenPath} picks (#747, #942). */
	resume?: {
		/** Absent only with `fork`: a rewind never reopens the thread's saved session (#1193 R2). */
		sessionId?: string;
		/** The tool call ids the stored run holds; a load drops any update carrying one. */
		known?: () => Promise<Iterable<string>>;
		/** The caller can seed a fresh session, so a known-broken load starts one instead. */
		fresh?: boolean;
		/** The caller must see the replayed prompts (#1168): `session/resume`, which replays none, is skipped. */
		needReplay?: boolean;
		/**
		 * A rewind (#1193): fork `from` at the agent message `messageId`, kept only on adapter
		 * `adapter` and when the loaded fork's tail matches; anything else starts fresh.
		 */
		fork?: {
			from: string;
			messageId: string;
			adapter: string;
			tail: { prompts: number; text: string };
		};
	};
	/** An update of the main session as it arrives, ahead of the turn's stream. */
	onMainUpdate?: (update: Record<string, unknown>) => void;
	/** An agent's own notification (method starting `_`), such as `_claude/sdkMessage` (#1180). */
	onExtNotification?: (method: string, params: unknown) => void;
	/** `session/new` and `session/load` `mcpServers`, chosen from what `initialize` advertised (#848). */
	mcpServers?: (
		capabilities:
			| import("@agentclientprotocol/sdk/unstable").McpCapabilities
			| undefined,
	) => import("@agentclientprotocol/sdk/unstable").McpServer[];
}

/** Outcomes the run's level gives without the operator; they never show an ask. */
const LEVEL_OUTCOMES: ReadonlySet<PermissionAskOutcome> = new Set([
	"allowed",
	"mode_kept",
	"unattended",
]);

/** An agent answers a message for its running turn at once; the turn itself goes on. */
const STEER_ANSWER_MS = 10_000;

const SESSION_LOAD = "session/load";
/** A return's load the agent refused: `open` starts a fresh session instead (#1168). */
const FELL_BACK = Symbol("fell back");
const SESSION_RESUME = "session/resume";

/**
 * How a stored session is reopened (#942): `resume` streams no history;
 * `load-marker` drops the replay up to its end marker; `load-dedupe` drops it up
 * to the load answer, then every update whose id the history held; `fresh` is a
 * `session/new` the caller seeds with the stored conversation.
 */
export type ReopenPath =
	"resume" | "load-marker" | "load-dedupe" | "fresh" | "fork";

/** Agents whose `session/load` answers before its replay, so no update after it can be trusted as live. */
const BROKEN_LOAD: Record<string, string> = {
	"gemini-cli": "google-gemini/gemini-cli#29707",
};

/**
 * The fastest exact path the agent's `initialize` offers; null when it can
 * reopen nothing. `fresh` only when the caller can seed a new session.
 */
export function reopenPath(
	agent: AcpAgentInfo,
	capabilities: InitializeResponse["agentCapabilities"] | undefined,
	canStartFresh: boolean,
	needReplay = false,
): ReopenPath | null {
	const session = capabilities?.sessionCapabilities as
		| Record<string, unknown>
		| null
		| undefined;
	if (session?.resume != null && !needReplay) return "resume";
	if (agent.name && BROKEN_LOAD[agent.name])
		return canStartFresh ? "fresh" : null;
	// No load at all: a caller that can seed one starts fresh (#1334 L3-04).
	if (capabilities?.loadSession !== true) return canStartFresh ? "fresh" : null;
	return session?.replayComplete != null ? "load-marker" : "load-dedupe";
}

/** Updates that are conversation, so a replay of them is history; state updates are not. */
const CONVERSATION: ReadonlySet<unknown> = new Set([
	"user_message_chunk",
	"agent_message_chunk",
	"agent_thought_chunk",
	"tool_call",
	"tool_call_update",
	"plan",
]);

// Only the prompt result is terminal. Session updates can describe a retry still in flight.
function terminalFailure(result: unknown): string | null {
	const air = (
		result as {
			_meta?: {
				jetbrains?: {
					air?: {
						version?: unknown;
						sessionFailure?: { severity?: unknown; title?: unknown };
					};
				};
			};
		} | null
	)?._meta?.jetbrains?.air;
	const fault = air?.sessionFailure;
	if (air?.version !== 1 || fault?.severity !== "error") return null;
	const title = typeof fault.title === "string" ? fault.title.trim() : "";
	if (
		/^Missing environment variable: `[A-Z0-9_]+_(API_KEY|AUTH_TOKEN)`\.?$/.test(
			title,
		)
	)
		return "Authentication required";
	return title || "The agent stopped without an answer";
}

/**
 * claude-agent-acp titles an MCP call `<server>: <tool>` since 0.119; the run's rules and the UI
 * know it by `mcp__<server>__<tool>`. Renamed only where the agent's own `_meta` says the same.
 */
function qualifyMcpTitle(call: Record<string, unknown> | null | undefined) {
	const parts =
		typeof call?.title === "string" && /^([\w-]+): (\S+)$/.exec(call.title);
	if (!call || !parts) return;
	const own = (
		call._meta as
			| {
					claudeCode?: {
						toolName?: unknown;
						mcpServer?: { name?: unknown };
					};
			  }
			| undefined
	)?.claudeCode;
	const full = `mcp__${parts[1]}__${parts[2]}`;
	const server = own?.mcpServer?.name;
	const ours =
		own?.toolName === undefined
			? typeof server === "string" &&
				server.replace(/[^A-Za-z0-9_-]/g, "_") === parts[1]
			: own.toolName === full;
	if (ours) call.title = full;
}

/** ACP's `replay_complete` (RFD agent-client-protocol#2407), or claude-agent-acp's AIR `loadReplayEnd`. */
function endsReplay(u: Record<string, unknown>): boolean {
	if (u.sessionUpdate === "replay_complete") return true;
	const air = (u._meta as { jetbrains?: { air?: { loadReplayEnd?: unknown } } })
		?.jetbrains?.air;
	return (
		u.sessionUpdate === "session_info_update" && air?.loadReplayEnd === true
	);
}

/** OpenCode 2.x's key for a sub-agent session (opencode.ai/docs/cli/acp, "Child sessions"). */
const OPENCODE_CHILD = "opencode/child-session";
const OPENCODE_CHILD_UPDATE = "opencode/session/child_update";
const OPENCODE_CHILD_STATES: Readonly<
	Record<string, { state: "running" | "idle"; stopReason?: string }>
> = {
	created: { state: "running" },
	running: { state: "running" },
	completed: { state: "idle" },
	interrupted: { state: "idle", stopReason: "cancelled" },
	failed: { state: "idle", stopReason: "error" },
};
/** claude-agent-acp's push-only sign-in extension (0.81.1 `dist/auth-status.js`). */
const AUTH_STATUS_UPDATE = "_auth/status_update";

const DEFAULT_INIT_TIMEOUT_MS = 120_000;
/** Write errors that mean "the child is gone", not "the pipe misbehaved". */
const PIPE_GONE = new Set(["EPIPE", "ERR_STREAM_DESTROYED"]);
/** How long an EPIPE waits for the child's own `close` to explain itself. */
const PIPE_DEATH_GRACE_MS = 50;
/** How long `close()` waits for the agent to exit after SIGTERM, and again after SIGKILL. */
export const CLOSE_EXIT_MS = 3_000;
/**
 * How long a cancelled turn waits for the agent's own `cancelled` answer before the
 * session is closed and the turn ends anyway: Stop always ends a turn (#1334).
 */
export const CANCEL_GRACE_MS = 10_000;

/** Throws what a close could not release: the one failure as it is, several as one error. */
function allReleased(exit: Exit.Exit<void>): void {
	if (Exit.isSuccess(exit)) return;
	const failures = exit.cause.reasons.flatMap((reason) =>
		Cause.isDieReason(reason) ? [reason.defect] : [],
	);
	throw failures.length > 1
		? new AggregateError(
				failures,
				failures
					.map((f) => (f instanceof Error ? f.message : String(f)))
					.join("; "),
			)
		: Cause.squash(exit.cause);
}

/** A refused setup request answers with its error, so setup can go on without it; a Stop still ends it. */
const orRefusal = (
	request: Effect.Effect<unknown, Error>,
): Effect.Effect<unknown, Error> =>
	Effect.catch(
		request,
		(e): Effect.Effect<unknown, Error> =>
			e instanceof OpenStopped ? Effect.fail(e) : Effect.succeed(e),
	);

function nodeErrorCode(err: Error): string {
	return (err as NodeJS.ErrnoException).code ?? "";
}

const STDERR_TAIL = 500;

interface JsonRpcMessage {
	jsonrpc?: string;
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code?: number; message?: string; data?: unknown };
}

/** The error's own message; `data` stays off the line a person reads, and in the wire log (#673 w9). */
function jsonRpcErrorText(error: NonNullable<JsonRpcMessage["error"]>): string {
	return error.message ?? `ACP error ${error.code}`;
}

function jsonRpcErrorData(
	error: NonNullable<JsonRpcMessage["error"]>,
): string | undefined {
	if (error.data === undefined) return undefined;
	const data =
		typeof error.data === "string" ? error.data : JSON.stringify(error.data);
	return data.slice(0, 500);
}

/** JSON-RPC's invalid params: how an agent refuses a config value it does not offer. */
const INVALID_PARAMS = -32602;

/** A JSON-RPC error answer from the harness, keeping its code (-32000 is ACP's auth_required). */
export class AcpRpcError extends Error {
	constructor(
		message: string,
		readonly code: number | undefined,
		/** The error's `data`, for classifying it; never shown. */
		readonly data?: string,
		/** The same `data` unsliced, for the provider facts it carries (#1101). */
		readonly raw?: unknown,
	) {
		super(message);
	}
}

export class AcpVersionRefused extends Error {
	constructor(
		message: string,
		readonly version?: string,
	) {
		super(message);
	}
}

export type AcpAgentInfo = Partial<
	Pick<NonNullable<InitializeResponse["agentInfo"]>, "name" | "version">
>;

export interface AcpAuthMethod {
	id: string;
	name?: string;
}

/** One model the harness itself offers for this session. */
export interface AcpOfferedModel {
	id: string;
	name: string;
	/** A `default` entry's description names the model it runs now (#907). */
	description?: string;
}

/**
 * The models a `session/new` answer offers: the `select` config option in
 * category `model`, flattening groups. Empty when the harness offers none.
 * Tolerant: an option of an unknown shape is skipped, never fatal.
 */
export function offeredModels(
	configOptions: NewSessionResponse["configOptions"] | unknown,
): AcpOfferedModel[] {
	if (!Array.isArray(configOptions)) return [];
	const out: AcpOfferedModel[] = [];
	for (const option of configOptions as Array<Record<string, unknown>>) {
		if (option?.category !== "model" || option.type !== "select") continue;
		const entries = Array.isArray(option.options) ? option.options : [];
		for (const entry of entries as Array<Record<string, unknown>>) {
			const flat = Array.isArray(entry?.options)
				? (entry.options as Array<Record<string, unknown>>)
				: [entry];
			for (const o of flat) {
				if (typeof o?.value !== "string") continue;
				out.push({
					id: o.value,
					name: typeof o.name === "string" ? o.name : o.value,
					...(typeof o.description === "string" && o.description
						? { description: o.description }
						: {}),
				});
			}
		}
	}
	return out;
}

/**
 * The legacy unstable `models` field of a `session/new` or `session/load` answer, which an
 * agent with no `model` config option may send; selected with `session/set_model`.
 */
export function legacyModels(
	answer: unknown,
): { current: string | null; available: AcpOfferedModel[] } | null {
	const field = (answer as { models?: unknown } | null)?.models as
		| { currentModelId?: unknown; availableModels?: unknown }
		| undefined;
	if (!field || !Array.isArray(field.availableModels)) return null;
	const available = (
		field.availableModels as Array<Record<string, unknown>>
	).flatMap((m) =>
		typeof m?.modelId === "string" && m.modelId
			? [
					{
						id: m.modelId,
						name: typeof m.name === "string" && m.name ? m.name : m.modelId,
					},
				]
			: [],
	);
	if (!available.length) return null;
	return {
		current:
			typeof field.currentModelId === "string" ? field.currentModelId : null,
		available,
	};
}

/** A permission mode as the agent's own ACP list names it (#673 w21). */
export interface AcpOfferedMode {
	id: string;
	name: string;
	description?: string;
}

/**
 * How a session takes a mode: a `mode`-category select config option (ACP's
 * preferred shape) or the `modes` list of `session/new`. Empty when neither.
 */
interface AcpModeSurface {
	configId: string | null;
	modes: AcpOfferedMode[];
	current: string | null;
}

function modeOf(
	id: unknown,
	name: unknown,
	description: unknown,
): AcpOfferedMode[] {
	if (typeof id !== "string") return [];
	return [
		{
			id,
			name: typeof name === "string" && name ? name : id,
			...(typeof description === "string" && description
				? { description }
				: {}),
		},
	];
}

export function offeredModes(
	answer: Partial<NewSessionResponse> | Partial<LoadSessionResponse> | null,
): AcpModeSurface {
	const options = Array.isArray(answer?.configOptions)
		? (answer.configOptions as Array<Record<string, unknown>>)
		: [];
	for (const option of options) {
		if (option?.category !== "mode" || option.type !== "select") continue;
		const modes = (Array.isArray(option.options) ? option.options : [])
			.flatMap((e: Record<string, unknown>) =>
				Array.isArray(e?.options)
					? (e.options as Array<Record<string, unknown>>)
					: [e],
			)
			.flatMap((o) => modeOf(o?.value, o?.name, o?.description));
		return {
			configId: typeof option.id === "string" ? option.id : null,
			modes,
			current:
				typeof option.currentValue === "string" ? option.currentValue : null,
		};
	}
	const modes = answer?.modes;
	return {
		configId: null,
		modes: Array.isArray(modes?.availableModes)
			? modes.availableModes.flatMap((m) =>
					modeOf(m?.id, m?.name, m?.description),
				)
			: [],
		current:
			typeof modes?.currentModeId === "string" ? modes.currentModeId : null,
	};
}

/**
 * The model a `session/new` answer says is selected: the `currentValue` of its
 * `model` select option. Null when the harness reports none (#639).
 */
export function selectedModel(
	configOptions: NewSessionResponse["configOptions"] | unknown,
): string | null {
	if (!Array.isArray(configOptions)) return null;
	for (const option of configOptions as Array<Record<string, unknown>>) {
		if (option?.category !== "model" || option.type !== "select") continue;
		if (typeof option.currentValue === "string" && option.currentValue)
			return option.currentValue;
	}
	return null;
}

/** The effort level above an agent's own; its row's `ultraOption` says how one without it gets there. */
export const ULTRA = "ultra";

/** The effort a harness offers as a `thought_level` select option (R4.2). */
export interface AcpOfferedEffort {
	id: string;
	values: string[];
	/** Each value with the agent's own name for it. */
	levels: { id: string; name: string }[];
	/** What the harness reports as current at `session/new`: its own default. */
	default: string | null;
}

/** The `thought_level` option of a `session/new` answer; null when there is none. */
export function offeredEffort(
	configOptions: NewSessionResponse["configOptions"] | unknown,
): AcpOfferedEffort | null {
	if (!Array.isArray(configOptions)) return null;
	for (const option of configOptions as Array<Record<string, unknown>>) {
		if (option?.category !== "thought_level" || option.type !== "select")
			continue;
		const entries = Array.isArray(option.options) ? option.options : [];
		const levels = (entries as Array<Record<string, unknown>>)
			.flatMap((e) =>
				Array.isArray(e?.options)
					? (e.options as Array<Record<string, unknown>>)
					: [e],
			)
			.flatMap((o) =>
				typeof o?.value === "string"
					? [
							{
								id: o.value,
								name: typeof o.name === "string" && o.name ? o.name : o.value,
							},
						]
					: [],
			);
		if (typeof option.id !== "string" || levels.length === 0) continue;
		return {
			id: option.id,
			values: levels.map((l) => l.id),
			levels,
			default:
				typeof option.currentValue === "string" ? option.currentValue : null,
		};
	}
	return null;
}

/** One config option as the agent lists it: a choice from a list, or on/off. */
export type AcpOfferedOption = {
	id: string;
	name: string;
	description?: string;
	category?: string;
} & (
	| {
			type: "select";
			value: string | null;
			choices: { id: string; name: string; description?: string }[];
	  }
	| { type: "boolean"; value: boolean }
);

/**
 * Every config option the agent lists, except its model picker, which `offeredModels` reads.
 * An option of an unknown shape is skipped, never fatal.
 */
export function offeredOptions(
	configOptions: NewSessionResponse["configOptions"] | unknown,
): AcpOfferedOption[] {
	if (!Array.isArray(configOptions)) return [];
	const named = (id: string, o: Record<string, unknown>) => ({
		id,
		name: typeof o.name === "string" && o.name ? o.name : id,
		...(typeof o.description === "string" && o.description
			? { description: o.description }
			: {}),
	});
	return (configOptions as Array<Record<string, unknown>>).flatMap(
		(option): AcpOfferedOption[] => {
			if (typeof option?.id !== "string" || option.category === "model")
				return [];
			const base = {
				...named(option.id, option),
				...(typeof option.category === "string"
					? { category: option.category }
					: {}),
			};
			if (option.type === "boolean")
				return typeof option.currentValue === "boolean"
					? [{ ...base, type: "boolean", value: option.currentValue }]
					: [];
			if (option.type !== "select" || !Array.isArray(option.options)) return [];
			const choices = (option.options as Array<Record<string, unknown>>)
				.flatMap((e) =>
					Array.isArray(e?.options)
						? (e.options as Array<Record<string, unknown>>)
						: [e],
				)
				.flatMap((o) =>
					typeof o?.value === "string" ? [named(o.value, o)] : [],
				);
			if (!choices.length) return [];
			return [
				{
					...base,
					type: "select",
					value:
						typeof option.currentValue === "string"
							? option.currentValue
							: null,
					choices,
				},
			];
		},
	);
}

/** The id of the `select` option in `category`; null when the harness offers none. */
export function optionIdOf(
	configOptions: NewSessionResponse["configOptions"] | unknown,
	category: "model" | "thought_level",
): string | null {
	if (!Array.isArray(configOptions)) return null;
	for (const option of configOptions as Array<Record<string, unknown>>) {
		if (option?.category === category && option.type === "select")
			return typeof option.id === "string" ? option.id : null;
	}
	return null;
}

/** The `currentValue` of option `configId`; null when the list has no such option. */
function currentValueOf(
	configOptions: unknown,
	configId: string,
): string | boolean | null {
	if (!Array.isArray(configOptions)) return null;
	for (const option of configOptions as Array<Record<string, unknown>>) {
		if (option?.id === configId)
			return typeof option.currentValue === "string" ||
				typeof option.currentValue === "boolean"
				? option.currentValue
				: null;
	}
	return null;
}

/** What a prompt turn carries: text always; an image only where `initialize` advertised it (R4.3). */
export type PromptPart =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string }
	/** A file the agent reads by URI instead of inline (#1024); every ACP agent takes it. */
	| {
			type: "resource_link";
			uri: string;
			name: string;
			mimeType?: string;
			size?: number;
	  };

type TurnEndItem = Extract<AcpStreamItem, { kind: "done" | "error" }>;

const STOPPED_SETUP = "cancelled while the session was being set up";

export class AcpSession {
	private readonly launcher: HarnessLauncher;
	private readonly ownsLauncher: boolean;
	private child: HarnessChild | null = null;
	private readonly exited = Deferred.makeUnsafe<void>();
	/** Why nothing more is answered: the agent's exit or the close, whichever came first. */
	private readonly over = Deferred.makeUnsafe<never, Error>();
	/** A Stop outside a turn, which ends every wait of the setup. */
	private readonly setupStopped = Deferred.makeUnsafe<never, OpenStopped>();
	/** The open turn was told to end, and its grace runs. */
	private turnStopped = Deferred.makeUnsafe<void>();
	private currentSessionId: string | null = null;
	private loading = false;
	private loadRequestId = -1;
	private nextId = 1;
	private readonly pending = new Map<
		number,
		Deferred.Deferred<unknown, Error>
	>();
	private readonly items = Effect.runSync(
		Queue.unbounded<AcpStreamItem, Cause.Done>(),
	);
	private closed = false;
	private readonly closeAsked = Deferred.makeUnsafe<void>();
	/** What the session started, released last first. */
	private readonly scope = Scope.makeUnsafe();
	/** Holds the scope until a close is asked, and ends once all of it is released. */
	private readonly owner: Fiber.Fiber<void> = Effect.runFork(
		Scope.use(
			Effect.gen({ self: this }, function* () {
				yield* Effect.addFinalizer(() => Effect.asVoid(Queue.end(this.items)));
				yield* Deferred.await(this.closeAsked);
				for (const ask of this.asks) ask.abort();
			}),
			this.scope,
		),
	);
	private readonly released = Effect.runPromise(Fiber.await(this.owner)).then(
		allReleased,
	);
	/** Stop was asked: no further setup request is sent. */
	private stopped = false;
	/** The turn that runs, or ran last, was told to stop. */
	private cancelled = false;
	private exitMessage: string | null = null;
	private readonly stderrChunks: string[] = [];
	private readonly driftSeen = new Set<string>();
	/** Asks the policy has not answered; a cancel or close aborts them. */
	private readonly asks = new Set<AbortController>();
	/** The sub-agent session each open ask came from, so cancelling one child aborts only its asks (#1025). */
	private readonly askSessions = new Map<AbortController, string>();
	/** Sub-agent sessions the agent announced, and whether it lets the client cancel each (#1025). */
	private readonly subagents = new Map<string, { cancel: boolean }>();
	/** OpenCode 2.x sub-agents still at work: they outlive the turn that started them. */
	private readonly backgroundAgents = new Set<string>();
	/** The main session's message when a background sub-agent ended; null once it has said or done more. */
	private resultAfter: string | null = null;
	private mainMessage = "";
	private following = false;
	/** This turn's `tool_call` announcements by id, for an ask that carries only the id (#848, OBJ-011). */
	private readonly toolCalls = new Map<string, Record<string, unknown>>();
	agent: AcpAgentInfo = {};
	authMethods: AcpAuthMethod[] = [];
	/** What `session/new` offered in its `model` config option; empty when nothing. */
	models: AcpOfferedModel[] = [];
	/** The model `session/new` reported as selected; null when it reported none. */
	servedModel: string | null = null;
	/** The `thought_level` option `session/new` offered; null when none. */
	effort: AcpOfferedEffort | null = null;
	/** The id of the `model` config option; null when the harness offers none. */
	modelOptionId: string | null = null;
	/** How `setModel` selects: the `model` config option, else the legacy `session/set_model`. */
	modelVia: "config" | "legacy" | null = null;
	/** The legacy `models` field the session last opened with. */
	private legacy: ReturnType<typeof legacyModels> = null;
	/** `initialize` advertised `promptCapabilities.image` (R4.3). */
	takesImages = false;
	/** `initialize` advertised `_meta.steering`: a running turn can take a message. */
	private takesSteers = false;
	/** It didn't, but a second prompt joins the turn. */
	private joins = false;
	/** `initialize` advertised `sessionCapabilities.additionalDirectories` (#918, #1024). */
	takesDirectories = false;
	/** The harness advertised `loadSession` or `session/resume` at `initialize`, so a follow-up can reopen it. */
	loadSession = false;
	/** The modes `session/new` (or `session/load`) offered. */
	private modes: AcpModeSurface = { configId: null, modes: [], current: null };
	/** Every config option the agent last listed. */
	private options: Array<Record<string, unknown>> = [];
	/** Counts mode reports from the agent, so `setMode` can tell whether one answered it. */
	private modeReports = 0;
	/** History updates the reopen replayed; dropped, never yielded. */
	replayed = 0;
	/** How `open` reopened the stored session; null when it started a new one unasked. */
	reopen: ReopenPath | null = null;
	/** The agent no longer had the stored session, in its words, so a fresh one replaced it. */
	lost: string | null = null;
	/** Milliseconds the reopen request took, `initialize` excluded. */
	reopenMs = 0;
	/** `tool:` and `message:` ids of the history; a later update carrying one is replay too. */
	private readonly history = new Set<string>();
	/** A `session/prompt` went out, so the agent may speak live. */
	private prompted = false;
	/** A `session/prompt` is in flight. */
	private turnOpen = false;
	/** Prompts that joined the open turn, each until the agent answered it. */
	private readonly joined = new Set<Promise<unknown>>();
	/** The open turn's own prompt was answered: nothing joins it any more. */
	private ending = false;
	/** What the open turn ends as, whatever the agent answers once it is cancelled. */
	private turnFailure: { message: string; failure: RunFailure } | null = null;
	/** The user messages a reload replayed, each joined from its chunks (#1168). */
	readonly replayedPrompts: string[] = [];
	private lastReplayed: { messageId: string | null } | null = null;
	/** A fork's load: the last agent message it replayed, joined from its chunks (#1193). */
	private lastAgentReplayed: { messageId: string | null; text: string } | null =
		null;
	/** Tool calls the agent started on its own after a reopen, before any prompt (#1168). */
	prelude = 0;
	/** Why a return's own session was not reopened, when it started fresh instead (#1168). */
	reopenFailed: string | null = null;
	/** `initialize` advertised `_meta.authStatus`: the agent pushes its sign-in on `_auth/status_update`. */
	pushesAuthStatus = false;
	/** The `kind` of the last `_auth/status_update` (`"none"` is signed out); null before any. */
	authStatusKind: string | null = null;
	/** The account the last push named, as a limit read keys it: its email, else its label (#1180). */
	authAccount: string | null = null;
	private readonly authStatusSeen = Deferred.makeUnsafe<void>();

	constructor(private readonly config: AcpSessionConfig) {
		this.launcher = config.launcher ?? createProcessLauncher();
		this.ownsLauncher = config.launcher === undefined;
		// A forced close has no caller waiting on it yet; each one that comes still sees the failure.
		this.released.catch(() => {});
	}

	async open(): Promise<void> {
		try {
			await Effect.runPromise(Scope.provide(this.setup(), this.scope));
			// A Stop can land between the last answer and here.
			if (this.stopped) throw new OpenStopped(STOPPED_SETUP);
		} catch (err) {
			// The caller learns why at once, and its own close waits for this one.
			const closing = this.close();
			if (err instanceof AcpVersionRefused) await closing;
			throw err;
		}
	}

	private spawn(): HarnessChild {
		const { config } = this;
		const child = this.launcher.spawn(config.command, config.args, {
			cwd: config.cwd,
			env: Object.fromEntries(
				Object.entries(config.env ?? process.env).filter(
					(e): e is [string, string] => e[1] !== undefined,
				),
			),
			...(config.limits ? { limits: config.limits } : {}),
		});
		this.child = child;
		child.on("close", () => {
			Deferred.doneUnsafe(this.exited, Effect.void);
		});
		return child;
	}

	/** Reads what the agent writes. Its error listeners stay for good: a pipe can fail after the close. */
	private listen(child: HarnessChild): Interface {
		const { config } = this;
		// setEncoding keeps a multibyte character split across two chunks intact.
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			this.stderrChunks.push(chunk);
			config.onStderr?.(chunk);
		});
		child.on("error", (err) =>
			this.fail(`failed to start ${config.command}: ${err.message}`),
		);
		// A harness can die at any moment — wrong version, not authenticated,
		// OOM, killed — and when it does its pipes error asynchronously. Node
		// rethrows an unhandled stream `error` event as an uncaught exception,
		// which under `pl up` (one process serving the API, the UI and the
		// dispatch loop) would take the whole server down instead of failing the
		// one run. Route them into the same path as an early exit; `fail` keeps
		// the first message, so whichever of these and `close` wins the race,
		// the reason still carries the harness's own stderr.
		for (const [name, stream] of [
			["stdin", child.stdin],
			["stdout", child.stdout],
			["stderr", child.stderr],
		] as const) {
			stream.on("error", (err: Error) => {
				if (this.closed) return;
				const report = () => {
					if (this.closed) return;
					const tail = this.stderrTail();
					this.fail(
						`harness ${name} failed (${err.message})${tail ? `: ${tail}` : ""}`,
					);
				};
				// A write to a harness that is already exiting fails with EPIPE
				// BEFORE its `close` event and before its last stderr chunk lands,
				// so `fail`'s first-message-wins would keep "stdin failed (write
				// EPIPE)" — the one message that says nothing about why the harness
				// died. Give `close` a moment to win with the exit code and stderr;
				// if it never comes, this still reports.
				if (name === "stdin" && PIPE_GONE.has(nodeErrorCode(err))) {
					Effect.runFork(
						Effect.forkIn(
							Effect.andThen(
								wait(PIPE_DEATH_GRACE_MS, true),
								Effect.sync(report),
							),
							this.scope,
							{ startImmediately: true },
						),
					);
					return;
				}
				report();
			});
		}
		child.on("close", (code, signal) => {
			if (this.closed) return;
			const tail = this.stderrTail();
			this.fail(
				child.timedOut
					? `harness exceeded its wall-clock limit (${config.limits?.wallClockMs}ms) and was killed${tail ? `: ${tail}` : ""}`
					: `harness exited early (code=${code} signal=${signal})${tail ? `: ${tail}` : ""}`,
			);
		});
		const lines = createInterface({ input: child.stdout });
		lines.on("line", (raw) => this.onLine(raw));
		// readline re-emits its input stream's error on the Interface, and an
		// Interface with no listener is a second uncaught exception — the stdout
		// handler above does not cover it. `fail` keeps the first message, so
		// this is idempotent with it.
		lines.on("error", (err: Error) => {
			if (this.closed) return;
			this.fail(`harness stdout failed (${err.message})`);
		});
		return lines;
	}

	/** Ends the agent, and waits a bounded time for it to exit. */
	private endAgent(child: HarnessChild): Effect.Effect<void> {
		const exits = Effect.raceFirst(
			Effect.as(Deferred.await(this.exited), true),
			Effect.as(wait(CLOSE_EXIT_MS), false),
		);
		return Effect.gen(function* () {
			if (!child.killed) child.kill();
			// An agent can hold its session until it exits (deepagents locks the thread), so a session/load
			// straight after this would fail against the old process (#1180). With no pid, none started.
			if (child.pid === undefined || (yield* exits)) return;
			child.kill("SIGKILL");
			yield* exits;
		});
	}

	private setup(): Effect.Effect<void, Error, Scope.Scope> {
		const { config } = this;
		return Effect.gen({ self: this }, function* () {
			if (this.stopped)
				return yield* Effect.fail(new OpenStopped(STOPPED_SETUP));
			if (this.ownsLauncher)
				yield* Effect.addFinalizer(() =>
					Effect.promise(() => this.launcher.destroy()),
				);
			let lines: Interface | null = null;
			const child = yield* Effect.acquireRelease(
				Effect.sync(() => this.spawn()),
				(spawned) =>
					Effect.ensuring(
						this.endAgent(spawned),
						Effect.sync(() => lines?.close()),
					),
			);
			lines = this.listen(child);
			config.onSpawn?.(child.pid);
			const init = (yield* this.ask(
				"initialize",
				{
					protocolVersion: CLIENT_PROTOCOL_VERSION,
					clientCapabilities: {
						fs: { readTextFile: false, writeTextFile: false },
						// ACP RFD "Session Compaction": the agent reports its compactions as `compaction_update` (#1024).
						// Without `boolean`, an agent may leave its on/off options out.
						session: {
							replayComplete: {},
							compaction: {},
							configOptions: { boolean: {} },
						},
						// ACP's unstable Subagent Sessions RFD; claude-agent-acp strips a child's words without the meta (#1025).
						subagents: {},
						_meta: {
							"subagent-transcript": true,
							...(config.backgroundSubagents
								? { [`${OPENCODE_CHILD}-updates`]: true }
								: {}),
							...(config.terminalOutputDelta
								? { terminal_output_delta: true }
								: {}),
							...(config.sessionFailure
								? {
										jetbrains: {
											air: { version: 1, capabilities: ["sessionFailure"] },
										},
									}
								: {}),
						},
						// Form mode only: an agent-supplied URL needs its own trust ruling (#1024).
						...(config.elicit ? { elicitation: { form: {} } } : {}),
					},
				},
				config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
			)) as InitializeResponse | null;
			const versionError = acpVersionError(init?.protocolVersion);
			if (versionError) {
				const version = init?.agentInfo?.version;
				return yield* Effect.fail(
					new AcpVersionRefused(
						versionError,
						typeof version === "string" ? version : undefined,
					),
				);
			}
			this.agent = (init?.agentInfo ?? {}) as AcpAgentInfo;
			this.authMethods = Array.isArray(init?.authMethods)
				? (init.authMethods as AcpAuthMethod[])
				: [];
			this.loadSession =
				init?.agentCapabilities?.loadSession === true ||
				init?.agentCapabilities?.sessionCapabilities?.resume != null;
			this.takesImages =
				init?.agentCapabilities?.promptCapabilities?.image === true;
			this.takesSteers =
				(init?._meta?.steering as { supported?: unknown } | undefined)
					?.supported === true;
			this.joins = !this.takesSteers && config.promptsJoin === true;
			this.pushesAuthStatus =
				init?.agentCapabilities?._meta?.authStatus !== undefined;
			this.takesDirectories =
				init?.agentCapabilities?.sessionCapabilities?.additionalDirectories !=
				null;
			const method = config.authenticate;
			if (
				method &&
				(method.unlisted ||
					this.authMethods.some((m) => m.id === method.methodId))
			)
				yield* this.ask(
					"authenticate",
					{ methodId: method.methodId },
					config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
				).pipe(
					// Any refused authenticate is a failed sign-in: signed out, Cursor 2026.11.22 answers
					// -32602, not -32000. Rewrapped as auth_required, the run reads as signed out (#1235).
					Effect.mapError((e) =>
						e instanceof AcpRpcError
							? new AcpRpcError(
									`Authentication required: ${method.methodId} refused (${e.message})`,
									-32000,
									e.data,
									e.raw,
								)
							: e,
					),
				);
			const roots = this.takesDirectories && config.roots;
			const meta = yield* this.duringSetup(config.sessionMeta);
			const params = {
				...(roots
					? { cwd: roots.cwd, additionalDirectories: roots.additional }
					: { cwd: config.cwd }),
				mcpServers:
					config.mcpServers?.(init?.agentCapabilities?.mcpCapabilities) ?? [],
				...(meta ? { _meta: meta } : {}),
			};
			const started = Date.now();
			if (config.resume?.fork) {
				if (config.resume.sessionId)
					throw new Error("a fork never reopens a saved session");
				if (yield* this.openFork(init, params, config.resume.fork)) return;
			} else if (config.resume) {
				const path = reopenPath(
					this.agent,
					init?.agentCapabilities,
					!!config.resume.fresh,
					!!config.resume.needReplay,
				);
				const name = `${this.agent.name ?? config.command} ${this.agent.version ?? ""}`;
				if (!path) {
					const broken = this.agent.name && BROKEN_LOAD[this.agent.name];
					throw new Error(
						broken
							? `${name} cannot reopen a session: its session/load answers before the history (${broken})`
							: `${name} does not support session/load or session/resume`,
					);
				}
				this.reopen = path;
				if (path === "fresh")
					this.reopenFailed =
						this.agent.name && BROKEN_LOAD[this.agent.name]
							? `${name.trim()} can't reload a session reliably`
							: `${name.trim()} can't reload a session with its history`;
			}
			if (config.resume?.sessionId && this.reopen !== "fresh") {
				const known = yield* this.duringSetup(config.resume.known?.());
				for (const id of known ?? []) this.history.add(`tool:${id}`);
				this.loading = true;
				this.loadRequestId = this.nextId;
				this.currentSessionId = config.resume.sessionId;
				const loaded = (yield* this.ask(
					this.reopen === "resume" ? SESSION_RESUME : SESSION_LOAD,
					{ sessionId: config.resume.sessionId, ...params },
					config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
				).pipe(
					Effect.catch((e): Effect.Effect<unknown, Error> => {
						if (e instanceof OpenStopped) return Effect.fail(e);
						// Only a session the agent no longer has is replaced; anything else fails with its reason.
						const refusal = classifyReopenFailure(e);
						this.reopenFailed = refusal.said;
						if (refusal.kind === "missing" && config.resume?.fresh) {
							this.lost = refusal.said;
							return Effect.succeed(FELL_BACK);
						}
						return Effect.fail(new ReopenRefused(refusal));
					}),
					Effect.ensuring(
						Effect.sync(() => {
							this.loading = false;
							this.reopenMs = Date.now() - started;
						}),
					),
				)) as Partial<LoadSessionResponse> | typeof FELL_BACK | null;
				if (loaded !== FELL_BACK) {
					this.legacy = legacyModels(loaded);
					this.takeOptions(loaded?.configOptions);
					this.modes = offeredModes(loaded);
					return;
				}
				this.reopen = "fresh";
				this.replayed = 0;
				this.history.clear();
				this.replayedPrompts.length = 0;
			}
			const session = (yield* this.ask(
				"session/new",
				params,
				config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
			)) as Partial<NewSessionResponse> | null;
			if (!session?.sessionId)
				throw new Error("ACP session/new returned no sessionId");
			if (this.reopen === "fresh") this.reopenMs = Date.now() - started;
			this.currentSessionId = session.sessionId;
			this.legacy = legacyModels(session);
			this.takeOptions(session.configOptions);
			this.modes = offeredModes(session);
		});
	}

	/**
	 * `session/fork` at the message, then `session/load` of the fork with its replay read
	 * (#1193 R1). Kept only when the replay ends on that message, with the same prompt count
	 * and text; any refusal, timeout or mismatch leaves `reopen` at `fresh` with the reason.
	 * Never loads or resumes `fork.from`.
	 */
	private openFork(
		init: InitializeResponse | null,
		params: Record<string, unknown>,
		fork: NonNullable<NonNullable<AcpSessionConfig["resume"]>["fork"]>,
	): Effect.Effect<boolean, Error> {
		return Effect.gen({ self: this }, function* () {
			const timeout = this.config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
			const started = Date.now();
			const fail = (why: string) => {
				this.reopen = "fresh";
				this.reopenFailed = why;
				this.loading = false;
				this.replayed = 0;
				this.history.clear();
				this.replayedPrompts.length = 0;
				this.lastAgentReplayed = null;
				this.currentSessionId = null;
				return false;
			};
			const caps = init?.agentCapabilities?.sessionCapabilities as
				| Record<string, unknown>
				| null
				| undefined;
			if (caps?.fork == null) return fail("the agent offers no session fork");
			if (this.agent.version !== fork.adapter)
				return fail(
					`adapter ${this.agent.version ?? "unknown"} is not the checked ${fork.adapter}`,
				);
			const meta = (params._meta ?? {}) as Record<string, unknown>;
			const answer = yield* orRefusal(
				this.ask(
					"session/fork",
					{
						...params,
						sessionId: fork.from,
						_meta: {
							...meta,
							jetbrains: {
								air: { fork: { version: 1, messageId: fork.messageId } },
							},
						},
					},
					timeout,
				),
			);
			if (answer instanceof Error)
				return fail(`the fork failed: ${answer.message}`);
			const forked = (answer as { sessionId?: unknown } | null)?.sessionId;
			if (typeof forked !== "string" || !forked)
				return fail("the fork returned no session");
			this.reopen = "fork";
			this.loading = true;
			this.loadRequestId = this.nextId;
			this.currentSessionId = forked;
			const reply = yield* orRefusal(
				this.ask(SESSION_LOAD, { ...params, sessionId: forked }, timeout),
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						this.loading = false;
						this.reopenMs = Date.now() - started;
					}),
				),
			);
			if (reply instanceof Error)
				return fail(`the fork did not load: ${reply.message}`);
			const loaded = reply as Partial<LoadSessionResponse> | null;
			const last = this.lastAgentReplayed;
			if (!last?.messageId || last.messageId !== fork.messageId)
				return fail("the fork did not end on the edited message's turn");
			if (this.replayedPrompts.length !== fork.tail.prompts)
				return fail(
					`the fork holds ${this.replayedPrompts.length} prompts, not ${fork.tail.prompts}`,
				);
			if (last.text.trim() !== fork.tail.text.trim())
				return fail("the fork's last message is not the one recorded");
			this.legacy = legacyModels(loaded);
			this.takeOptions(loaded?.configOptions);
			this.modes = offeredModes(loaded);
			return true;
		});
	}

	/** Joins a reload's replayed user message chunks, one entry per message. */
	private noteReplayed(u: Record<string, unknown> | null): void {
		if (
			this.reopen === "fork" &&
			(u?.sessionUpdate === "tool_call" ||
				u?.sessionUpdate === "tool_call_update")
		)
			this.lastAgentReplayed = null;
		if (this.reopen === "fork" && u?.sessionUpdate === "agent_message_chunk") {
			const content = u.content as
				| { type?: unknown; text?: unknown }
				| undefined;
			const text = content?.type === "text" ? String(content.text ?? "") : "";
			const messageId = typeof u.messageId === "string" ? u.messageId : null;
			const last = this.lastAgentReplayed;
			if (last && messageId !== null && messageId === last.messageId)
				last.text += text;
			else this.lastAgentReplayed = { messageId, text };
		}
		if (u?.sessionUpdate !== "user_message_chunk") {
			if (u && CONVERSATION.has(u.sessionUpdate)) this.lastReplayed = null;
			return;
		}
		const content = u.content as { type?: unknown; text?: unknown } | undefined;
		const text = content?.type === "text" ? String(content.text ?? "") : "";
		const messageId = typeof u.messageId === "string" ? u.messageId : null;
		const last = this.replayedPrompts.length - 1;
		if (
			this.lastReplayed &&
			last >= 0 &&
			(messageId === null || messageId === this.lastReplayed.messageId)
		)
			this.replayedPrompts[last] += text;
		else this.replayedPrompts.push(text);
		this.lastReplayed = { messageId };
	}

	private takeOptions(configOptions: unknown): void {
		if (Array.isArray(configOptions))
			this.options = configOptions as Array<Record<string, unknown>>;
		const options = configOptions as NewSessionResponse["configOptions"];
		this.models = offeredModels(options);
		this.servedModel = selectedModel(options);
		this.effort = offeredEffort(options);
		this.modelOptionId = optionIdOf(options, "model");
		this.modelVia = this.modelOptionId
			? "config"
			: this.legacy
				? "legacy"
				: null;
		// The config option wins when both are sent, so a list is never doubled.
		if (this.modelVia === "legacy" && this.legacy) {
			this.models = this.legacy.available;
			this.servedModel = this.legacy.current;
		}
	}

	/**
	 * Selects `model` the way the session listed it. Answers the model the agent then
	 * serves; null when it refused or offers no way to select one.
	 */
	async setModel(model: string): Promise<string | null> {
		if (
			this.modelVia === "legacy" &&
			!this.legacy?.available.some((m) => m.id === model)
		)
			return null;
		if (this.servedModel === model && this.modelVia) return model;
		if (this.modelVia === "config" && this.modelOptionId) {
			const took = await this.setConfigOption(this.modelOptionId, model);
			return typeof took === "string" ? took : null;
		}
		if (this.modelVia !== "legacy" || !this.currentSessionId) return null;
		const ok = await this.request(
			"session/set_model",
			{ sessionId: this.currentSessionId, modelId: model },
			this.config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
		).then(
			() => true,
			(err: unknown) => {
				if (err instanceof AcpRpcError) return false;
				throw err;
			},
		);
		if (!ok) return null;
		this.servedModel = model;
		if (this.legacy) this.legacy = { ...this.legacy, current: model };
		return model;
	}

	/**
	 * `session/set_config_option` (R4.2). Answers the option's `currentValue`
	 * from the harness's reply, the proof of what it took; null when the reply
	 * carries no such option or the agent refused the value as invalid params
	 * (#1171). The caller refuses anything but the asked value. An on/off option takes
	 * `true` or `false`, which ACP marks with `type: "boolean"`.
	 */
	async setConfigOption(
		configId: string,
		value: string | boolean,
	): Promise<string | boolean | null> {
		if (!this.currentSessionId)
			throw new Error("setConfigOption before open()");
		const answer = (await this.request(
			"session/set_config_option",
			{
				sessionId: this.currentSessionId,
				configId,
				...(typeof value === "boolean" ? { type: "boolean" } : {}),
				value,
			},
			this.config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS,
		).catch((err: unknown) => {
			if (err instanceof AcpRpcError && err.code === INVALID_PARAMS)
				return null;
			throw err;
		})) as { configOptions?: unknown } | null;
		if (!Array.isArray(answer?.configOptions)) return null;
		this.takeOptions(answer.configOptions);
		return currentValueOf(answer.configOptions, configId);
	}

	/**
	 * Whether an on/off option reads on; null when the session lists none by that id.
	 * An agent may list one as a select of `on` and `off` instead of a boolean.
	 */
	switchedOn(configId: string): boolean | null {
		const value = currentValueOf(this.options, configId);
		return typeof value === "boolean"
			? value
			: value === "on" || value === "off"
				? value === "on"
				: null;
	}

	/** Turns an on/off option on or off, in the form it is listed; true once it reads as asked. */
	async switchOption(configId: string, on: boolean): Promise<boolean> {
		const now = currentValueOf(this.options, configId);
		if (now === null) return false;
		const value = typeof now === "boolean" ? on : on ? "on" : "off";
		return (await this.setConfigOption(configId, value)) === value;
	}

	/** The agent's own permission modes, as it named them. */
	get offeredModes(): AcpOfferedMode[] {
		return this.modes.modes;
	}

	/** The mode the agent last reported as current; null when it reported none. */
	get currentMode(): string | null {
		return this.modes.current;
	}

	/**
	 * Ask for the agent's own mode (#673 w21): `session/set_config_option` when the
	 * mode is a config option, else `session/set_mode`. False when the harness never
	 * offered it or answered with an error. `currentMode` is then what the agent
	 * reported (a reply's `currentValue` or a mode update), never the request.
	 */
	async setMode(modeId: string): Promise<boolean> {
		if (
			!this.currentSessionId ||
			!this.modes.modes.some((m) => m.id === modeId)
		)
			return false;
		if (this.modes.current === modeId) return true;
		const timeout = this.config.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
		const reports = this.modeReports;
		try {
			if (this.modes.configId) {
				const answer = (await this.request(
					"session/set_config_option",
					{
						sessionId: this.currentSessionId,
						configId: this.modes.configId,
						value: modeId,
					},
					timeout,
				)) as { configOptions?: unknown } | null;
				if (Array.isArray(answer?.configOptions))
					this.takeModeOptions(answer.configOptions);
			} else
				await this.request(
					"session/set_mode",
					{ sessionId: this.currentSessionId, modeId },
					timeout,
				);
		} catch (err) {
			if (err instanceof AcpRpcError) return false;
			throw err;
		}
		// An agent that answered without reporting a mode took the one asked for (ACP session-modes).
		if (this.modeReports === reports)
			this.modes = { ...this.modes, current: modeId };
		return true;
	}

	/** A config option list: its mode option's current value, when it is the session's mode option. */
	private takeModeOptions(configOptions: unknown): void {
		this.takeOptions(configOptions);
		if (!this.modes.configId) return;
		const next = offeredModes({
			configOptions: configOptions as NewSessionResponse["configOptions"],
		});
		if (next.configId !== this.modes.configId) return;
		this.modes = { ...this.modes, current: next.current };
		this.modeReports += 1;
	}

	/** The harness's own session id once `open()` has one. */
	get sessionId(): string | null {
		return this.currentSessionId;
	}

	/**
	 * One prompt turn. Yields updates and permission decisions, then exactly one done or error.
	 * The first `next()` calls `onSent` before it returns, unless the prompt is not sent.
	 */
	async *prompt(
		input: string | PromptPart[],
		onSent?: () => void,
	): AsyncGenerator<AcpStreamItem> {
		if (!this.currentSessionId)
			throw new Error("AcpSession.prompt before open()");
		const prompt =
			typeof input === "string"
				? [{ type: "text" as const, text: input }]
				: input;
		// An image the harness never said it reads is refused before it is sent (R4.3).
		if (!this.takesImages && prompt.some((p) => p.type === "image"))
			throw new Error(
				`${this.agent.name ?? this.config.command} can't take images`,
			);
		if (this.exitMessage) {
			yield { kind: "error", message: this.exitMessage, unsent: true };
			return;
		}
		if (this.closed) {
			yield { kind: "error", message: "ACP session closed", unsent: true };
			return;
		}
		if (this.stopped && !this.prompted) {
			yield { kind: "error", message: STOPPED_SETUP, unsent: true };
			return;
		}
		this.prompted = true;
		this.turnOpen = true;
		this.ending = false;
		this.cancelled = false;
		this.turnFailure = null;
		this.turnStopped = Deferred.makeUnsafe<void>();
		// Whatever ended before this prompt is answered by it: one note per result, even to a silent turn.
		this.resultAfter = null;
		const answered = this.ask(
			"session/prompt",
			{ sessionId: this.currentSessionId, prompt },
			this.config.promptTimeoutMs,
		).pipe(
			Effect.exit,
			Effect.tap(this.joinedOver()),
			Effect.flatten,
			Effect.map((res) => this.turnAnswered(res)),
			Effect.catchCause((cause) =>
				Effect.sync(() => this.turnRefused(Cause.squash(cause))),
			),
		);
		// A stopped turn the agent does not end is ended here, and the session with it.
		const forced = Deferred.await(this.turnStopped).pipe(
			Effect.andThen(wait(CANCEL_GRACE_MS, true)),
			Effect.andThen(
				Effect.sync(
					(): TurnEndItem =>
						this.turnFailure
							? { kind: "error", ...this.turnFailure, forced: true }
							: { kind: "done", stopReason: "cancelled", forced: true },
				),
			),
		);
		const turn = Effect.raceFirst(answered, forced).pipe(
			Effect.andThen((end) =>
				Effect.sync(() => {
					this.turnOpen = false;
					this.toolCalls.clear();
					this.push(end);
					if (end.forced) void this.close();
				}),
			),
		);
		// Uninterruptible, so a close lets the turn say how it ended before the stream does.
		Effect.runFork(
			Effect.forkIn(turn, this.scope, {
				startImmediately: true,
				uninterruptible: true,
			}),
		);
		onSent?.();
		for (;;) {
			const item = await this.nextItem();
			yield item;
			if (item.kind === "done" || item.kind === "error") return;
		}
	}

	/** The next item of the stream, waiting for one; an error once the session is closed and all is read. */
	private nextItem(): Promise<AcpStreamItem> {
		return Effect.runPromise(
			Effect.catch(
				Queue.take(this.items),
				(): Effect.Effect<AcpStreamItem> =>
					Effect.succeed({
						kind: "error",
						message: this.exitMessage ?? "ACP session closed",
					}),
			),
		);
	}

	private turnAnswered(res: unknown): TurnEndItem {
		if (this.turnFailure) return { kind: "error", ...this.turnFailure };
		const stopReason = (res as { stopReason?: string } | null)?.stopReason;
		this.drift("session/prompt", "stopReason", stopReason);
		if (this.config.sessionFailure && stopReason !== "cancelled") {
			const message = terminalFailure(res);
			if (message) {
				const failure = classifyFailure(message);
				return { kind: "error", message, ...(failure ? { failure } : {}) };
			}
		}
		const usage = turnUsageOf(res);
		return {
			kind: "done",
			stopReason: stopReason ?? "end_turn",
			...(usage ? { usage } : {}),
		};
	}

	private turnRefused(err: unknown): TurnEndItem {
		if (this.turnFailure) return { kind: "error", ...this.turnFailure };
		const message = err instanceof Error ? err.message : String(err);
		const said =
			(err instanceof AcpRpcError ? usageLimitText(message, err.data) : null) ??
			message;
		// Classified on the provider's status, type and code first, its words last (#1101).
		const failure =
			err instanceof AcpRpcError
				? classifyFailure(
						`${said} ${err.data ?? ""}`,
						errorFacts(message, err.raw, err.code),
					)
				: null;
		// An RPC error no provider rule names is the provider refusing this message (#1334 L3-03);
		// auth_required and a cancelled request stay on their own routes.
		const refused =
			err instanceof AcpRpcError &&
			!failure &&
			err.code !== -32000 &&
			err.code !== -32800;
		// Every reader past here knows a sign-in by its words, so the code's meaning goes into them.
		const signedOut =
			err instanceof AcpRpcError &&
			!failure &&
			err.code === -32000 &&
			!/authentication required|auth_required/i.test(said);
		return {
			kind: "error",
			message: signedOut ? `Authentication required: ${said}` : said,
			...(failure ? { failure } : {}),
			...(refused ? { refused: true as const } : {}),
		};
	}

	/**
	 * Hands a message to the turn under way. False when no turn took it: the message is still the
	 * caller's. A rejection says nothing about whether the agent has it.
	 */
	async steer(prompt: PromptPart[]): Promise<boolean> {
		if (!this.takesMessage) return false;
		if (this.joins) {
			const answer = this.request(
				"session/prompt",
				{ sessionId: this.currentSessionId, prompt },
				this.config.promptTimeoutMs,
			).catch(() => {});
			this.joined.add(answer);
			void answer.then(() => this.joined.delete(answer));
			return true;
		}
		const res = await this.request(
			"_session/steering",
			{
				sessionId: this.currentSessionId,
				prompt,
				// Without it an agent whose turn just ended starts one no `session/prompt` owns.
				_meta: { steering: { idleBehavior: "promptRequired" } },
			},
			STEER_ANSWER_MS,
		);
		const outcome = (res as { outcome?: unknown } | null)?.outcome;
		if (outcome === "injected") return true;
		if (outcome === "promptRequired") return false;
		throw new Error(
			`The agent answered ${JSON.stringify(outcome)} to a message`,
		);
	}

	/**
	 * One that came just as the turn ended runs on by itself, and one that came just as it was
	 * stopped starts the work again: the turn is over once each is answered.
	 */
	private joinedOver(): Effect.Effect<void> {
		return Effect.gen({ self: this }, function* () {
			this.ending = true;
			while (this.joined.size) {
				if (this.cancelled)
					this.send({
						jsonrpc: "2.0",
						method: "session/cancel",
						params: { sessionId: this.currentSessionId },
					});
				yield* Effect.promise(() => Promise.all(this.joined));
			}
		});
	}

	/** The turn that runs, or ran last, was told to stop: by a Stop, a Send now or a provider's refusal. */
	get stopping(): boolean {
		return this.cancelled;
	}

	/** This agent's turns take messages. */
	get steerable(): boolean {
		return this.takesSteers || this.joins;
	}

	/** A turn runs that a message may enter. */
	get takesMessage(): boolean {
		return (
			this.steerable &&
			this.turnOpen &&
			!this.ending &&
			!this.cancelled &&
			!this.stopped &&
			!this.closed
		);
	}

	/** A question or an approval waits for its answer. */
	get asking(): boolean {
		return this.asks.size > 0;
	}

	/** Background sub-agents are at work, or one ended after the agent's last word, so its result is unread. */
	get awaitsSubagents(): boolean {
		return this.backgroundAgents.size > 0 || this.resultAfter !== null;
	}

	/** Between turns: what background sub-agents do, until none is left or a cancel. */
	followSubagents(): AsyncGenerator<AcpStreamItem> {
		return this.follow(() => this.backgroundAgents.size === 0);
	}

	/** Between turns: what the agent says by itself, until `over`; {@link nudge} has it asked again. */
	async *follow(over: () => boolean): AsyncGenerator<AcpStreamItem> {
		this.following = true;
		try {
			for (;;) {
				if (Queue.sizeUnsafe(this.items) === 0) {
					if (this.exitMessage || this.closed) {
						yield {
							kind: "error",
							message: this.exitMessage ?? "ACP session closed",
						};
						return;
					}
					if (over()) {
						yield { kind: "done", stopReason: "end_turn" };
						return;
					}
				}
				const item = await this.nextItem();
				yield item;
				if (item.kind === "done" || item.kind === "error") return;
			}
		} finally {
			this.following = false;
		}
	}

	/** Cancel the in-flight turn; the harness answers with a done carrying stopReason "cancelled". */
	cancel(reason?: unknown): void {
		if (!this.currentSessionId) return;
		this.cancelled = true;
		if (this.following) this.push({ kind: "done", stopReason: "cancelled" });
		// ACP: a cancelled turn's waiting asks are answered `cancelled`; the reason says why (#981).
		for (const ask of this.asks) ask.abort(reason);
		this.send({
			jsonrpc: "2.0",
			method: "session/cancel",
			params: { sessionId: this.currentSessionId },
		});
	}

	/**
	 * Stop: cancel the turn, and if the agent has not answered within CANCEL_GRACE_MS
	 * end the turn `cancelled` and close the session, so Stop never waits on the agent.
	 */
	stop(reason?: unknown): void {
		this.cancel(reason);
		this.stopped = true;
		if (!this.turnOpen) {
			// A setup request the agent never answers would otherwise hold Stop until the init timeout.
			Deferred.doneUnsafe(
				this.setupStopped,
				Effect.fail(new OpenStopped(STOPPED_SETUP)),
			);
			return;
		}
		// The person's Stop outranks a failure still on its way.
		this.turnFailure = null;
		Deferred.doneUnsafe(this.turnStopped, Effect.void);
	}

	/** Cancels the open turn and ends it with this provider stop, for an agent that would wait it out unsaid. */
	failTurn(message: string, failure: RunFailure): void {
		if (!this.turnOpen || this.stopped || this.turnFailure) return;
		this.turnFailure = { message, failure };
		this.cancel();
		Deferred.doneUnsafe(this.turnStopped, Effect.void);
	}

	/** The open turn is already ending as a provider stop. */
	get failing(): boolean {
		return this.turnOpen && !!this.turnFailure;
	}

	/**
	 * `session/cancel` for one sub-agent (#1025): false when the agent never announced
	 * it or did not grant its cancel. Its asks are answered cancelled; the parent's stay.
	 */
	cancelSubagent(sessionId: string): boolean {
		if (!this.subagents.get(sessionId)?.cancel || this.closed) return false;
		for (const [ask, owner] of this.askSessions)
			if (owner === sessionId) ask.abort();
		this.send({
			jsonrpc: "2.0",
			method: "session/cancel",
			params: { sessionId },
		});
		return true;
	}

	/** A `subagent_update` patches its child's record: `capabilities: null` revokes cancel. */
	private noteSubagent(u: Record<string, unknown>): void {
		const id = u.sessionId;
		if (typeof id !== "string" || !id) return;
		const known = this.subagents.get(id) ?? { cancel: false };
		if ("capabilities" in u) {
			const caps = u.capabilities as { cancel?: unknown } | null | undefined;
			known.cancel = caps?.cancel != null;
		}
		this.subagents.set(id, known);
	}

	/**
	 * OpenCode 2.x reports a sub-agent on its own notification; it is read as ACP's `subagent_update`
	 * and the child session's own updates.
	 */
	private onOpencodeChild(params: Record<string, unknown> | undefined): void {
		const id = params?.childSessionId;
		if (typeof id !== "string" || !id) return;
		const parent = params?.parentSessionId;
		const title = typeof params?.title === "string" ? params.title : "";
		const on =
			typeof parent === "string" && parent !== this.currentSessionId
				? { sessionId: parent }
				: {};
		if (params?.type === "status") {
			const state = OPENCODE_CHILD_STATES[String(params.status)];
			if (!state) return;
			const known = this.backgroundAgents.has(id);
			if (state.state === "running") {
				if (known) return;
				this.backgroundAgents.add(id);
			} else if (this.backgroundAgents.delete(id))
				this.resultAfter = this.mainMessage;
			this.push({
				kind: "update",
				update: {
					sessionUpdate: "subagent_update",
					sessionId: id,
					...(title ? { title } : {}),
					state,
				} as unknown as AcpUpdate,
				...on,
			});
			return;
		}
		const update = params?.update as Record<string, unknown> | undefined;
		if (params?.type !== "update" || typeof update?.sessionUpdate !== "string")
			return;
		const said =
			typeof update.title === "string" && title
				? { title: update.title.replace(`${title}: `, "") }
				: {};
		const u: Record<string, unknown> = { ...update, ...said };
		if (update.sessionUpdate.startsWith("tool_call")) this.noteToolCall(u);
		this.push({
			kind: "update",
			update: u as unknown as AcpUpdate,
			sessionId: id,
		});
	}

	/** Whether the main agent went on after a background sub-agent's result came in. */
	private noteMain(u: Record<string, unknown>): void {
		if (u.sessionUpdate === "agent_message_chunk") {
			const id = typeof u.messageId === "string" ? u.messageId : "";
			// Without an id every chunk counts as new, or the result would stay unread for good.
			if (!id || id !== this.resultAfter) this.resultAfter = null;
			this.mainMessage = id;
		} else if (u.sessionUpdate === "tool_call") this.resultAfter = null;
	}

	/** The child session a message names, or undefined for the main one. */
	private childOf(
		params: Record<string, unknown> | undefined,
	): string | undefined {
		const asked = params?.toolCall as { _meta?: Record<string, unknown> };
		const own = asked?._meta?.[OPENCODE_CHILD] as { id?: unknown } | undefined;
		if (typeof own?.id === "string") return own.id;
		const id = params?.sessionId;
		return typeof id === "string" &&
			id &&
			this.currentSessionId &&
			id !== this.currentSessionId
			? id
			: undefined;
	}

	/** Every caller waits for the one release, however far it is. */
	close(): Promise<void> {
		this.closed = true;
		Deferred.doneUnsafe(
			this.over,
			Effect.fail(new Error("ACP session closing")),
		);
		Deferred.doneUnsafe(this.closeAsked, Effect.void);
		return this.released;
	}

	/** Queue an item from outside the agent into the turn's stream, in arrival order (#848). */
	inject(
		item: Extract<
			AcpStreamItem,
			{ kind: "harness_tool_call" | "harness_artifact" }
		>,
	): void {
		this.push(item);
	}

	/** Wake the turn's reader with a `nudge`, e.g. while the agent waits on an ask (#820). */
	nudge(): void {
		this.push({ kind: "nudge" });
	}

	private push(item: AcpStreamItem): void {
		Queue.offerUnsafe(this.items, item);
		// The reader takes it now, not on the scheduler's next round.
		Queue.flushUnsafe(this.items);
	}

	/** Reports `value` once per session when it is a string the SDK does not know. */
	private drift(
		method: AcpDrift["method"],
		field: AcpDrift["field"],
		value: unknown,
	): void {
		if (typeof value !== "string" || KNOWN[field].has(value)) return;
		const key = `${method}.${field}=${value}`;
		if (this.driftSeen.has(key)) return;
		this.driftSeen.add(key);
		this.config.onDrift?.({ method, field, value });
	}

	private stderrTail(): string {
		return this.stderrChunks.join("").trim().slice(-STDERR_TAIL);
	}

	private fail(message: string): void {
		if (this.exitMessage) return;
		this.exitMessage = message;
		Deferred.doneUnsafe(this.over, Effect.fail(new Error(message)));
		// An agent that exits on the cancel still ends the turn as the stop that cancelled it.
		this.push({
			kind: "error",
			message,
			...(this.failing ? this.turnFailure : null),
		});
	}

	private send(obj: unknown): void {
		const line = JSON.stringify(obj);
		this.config.onWire?.("out", line);
		// No `writable` pre-check: it stays true until Node notices the peer is
		// gone, so it never prevented a write to a dead pipe — it only hid the
		// race. The stdin `error` handler installed in listen() is what makes a
		// failed write safe, and it reports the dead harness rather than
		// throwing. Writing to an already-destroyed stream lands there too.
		this.child?.stdin.write(`${line}\n`);
	}

	private request(
		method: string,
		params: Record<string, unknown>,
		timeoutMs: number | undefined,
	): Promise<unknown> {
		return Effect.runPromise(this.ask(method, params, timeoutMs));
	}

	/** Sends a request at once and waits for its answer, up to `timeoutMs` when there is one. */
	private ask(
		method: string,
		params: Record<string, unknown>,
		timeoutMs: number | undefined,
	): Effect.Effect<unknown, Error> {
		return Effect.gen({ self: this }, function* () {
			if (this.stopped && !this.turnOpen)
				return yield* Effect.fail(new OpenStopped(STOPPED_SETUP));
			const id = this.nextId++;
			const answer = Deferred.makeUnsafe<unknown, Error>();
			this.pending.set(id, answer);
			this.send({ jsonrpc: "2.0", id, method, params });
			const late =
				timeoutMs === undefined
					? Effect.never
					: Effect.andThen(
							wait(timeoutMs),
							Effect.failSync(
								() =>
									new AcpTimeoutError(
										`ACP ${method} timed out after ${timeoutMs}ms`,
									),
							),
						);
			return yield* this.untilOver(
				Effect.raceFirst(Deferred.await(answer), late),
			).pipe(Effect.ensuring(Effect.sync(() => this.pending.delete(id))));
		});
	}

	/** `work`, given up when the agent exits, the session closes or, outside a turn, a Stop comes. */
	private untilOver<T>(work: Effect.Effect<T, Error>): Effect.Effect<T, Error> {
		return Effect.raceFirst(work, Deferred.await(this.over)).pipe(
			Effect.raceFirst(
				this.turnOpen ? Effect.never : Deferred.await(this.setupStopped),
			),
			Effect.exit,
			// What the agent wrote in one chunk with the answer is read before anything goes on from it.
			Effect.tap(Effect.promise(() => Promise.resolve())),
			Effect.flatten,
		);
	}

	private duringSetup<T>(work: T | Promise<T>): Effect.Effect<T, Error> {
		return this.untilOver(
			Effect.tryPromise({
				try: () => Promise.resolve(work),
				catch: (e) => e as Error,
			}),
		);
	}

	private onLine(raw: string): void {
		const line = raw.trim();
		if (!line) return;
		this.config.onWire?.("in", line);
		let msg: JsonRpcMessage;
		try {
			msg = JSON.parse(line) as JsonRpcMessage;
		} catch {
			return;
		}
		if (msg.id !== undefined && typeof msg.method === "string") {
			this.onServerRequest(msg);
		} else if (msg.id !== undefined) {
			// Updates after the load answer are live unless their id is history, even in the same stdout chunk.
			if (msg.id === this.loadRequestId) this.loading = false;
			const answer = this.pending.get(msg.id);
			if (!answer) return;
			Deferred.doneUnsafe(
				answer,
				msg.error
					? Effect.fail(
							new AcpRpcError(
								jsonRpcErrorText(msg.error),
								msg.error.code,
								jsonRpcErrorData(msg.error),
								msg.error.data,
							),
						)
					: Effect.succeed(msg.result),
			);
		} else if (msg.method === "session/update") {
			const update = msg.params?.update;
			const fields =
				update && typeof update === "object"
					? (update as Record<string, unknown>)
					: null;
			const ids = [
				typeof fields?.toolCallId === "string" && fields.toolCallId
					? `tool:${fields.toolCallId}`
					: "",
				typeof fields?.messageId === "string" && fields.messageId
					? `message:${fields.messageId}`
					: "",
			].filter(Boolean);
			if (this.reopen && fields && endsReplay(fields)) {
				this.loading = false;
				return;
			}
			const said = CONVERSATION.has(fields?.sessionUpdate);
			if (this.reopen && !this.prompted) this.noteReplayed(fields);
			if (this.loading) {
				if (said) this.replayed += 1;
				for (const id of ids) this.history.add(id);
				return;
			}
			// Nothing is said before the first prompt, and history after the answer still carries its ids (#942).
			if (
				(said && this.reopen && !this.prompted) ||
				ids.some((id) => this.history.has(id))
			) {
				if (
					fields?.sessionUpdate === "tool_call" &&
					!this.prompted &&
					!ids.some((id) => this.history.has(id))
				)
					this.prelude += 1;
				this.replayed += 1;
				return;
			}
			if (update && typeof update === "object") {
				const u = update as Record<string, unknown>;
				this.drift("session/update", "sessionUpdate", u.sessionUpdate);
				if (
					u.sessionUpdate === "tool_call" ||
					u.sessionUpdate === "tool_call_update"
				) {
					this.drift("session/update", "kind", u.kind);
					this.drift("session/update", "status", u.status);
					qualifyMcpTitle(u);
					this.noteToolCall(u);
				}
				const child = this.childOf(msg.params);
				// A child's mode is its own; only the main session's is the run's (#1025).
				if (!child) {
					this.trackMode(u);
					this.noteMain(u);
					this.config.onMainUpdate?.(u);
				}
				if (u.sessionUpdate === "subagent_update") this.noteSubagent(u);
				this.push({
					kind: "update",
					update: update as AcpUpdate,
					...(child ? { sessionId: child } : {}),
					...(u.sessionUpdate === "usage_update" && this.authAccount
						? { account: this.authAccount }
						: {}),
				});
			}
		} else if (msg.method === AUTH_STATUS_UPDATE) {
			const status = msg.params?.authStatus as
				| { kind?: unknown; label?: unknown; account?: { email?: unknown } }
				| undefined;
			if (typeof status?.kind === "string") {
				this.authStatusKind = status.kind;
				const email = status.account?.email;
				const named =
					typeof email === "string" && email
						? email
						: typeof status.label === "string" && status.label
							? status.label
							: null;
				this.authAccount = status.kind === "none" ? null : named;
				Deferred.doneUnsafe(this.authStatusSeen, Effect.void);
			}
		} else if (msg.method?.replace(/^_/, "") === OPENCODE_CHILD_UPDATE) {
			this.onOpencodeChild(msg.params);
		} else if (msg.method?.startsWith("_")) {
			this.config.onExtNotification?.(msg.method, msg.params);
		}
	}

	/** The agent's sign-in kind once it has pushed one, waiting up to `ms`; null if it pushes nothing. */
	async authStatus(ms: number): Promise<string | null> {
		if (this.authStatusKind === null && this.pushesAuthStatus)
			await Effect.runPromise(
				Effect.raceAllFirst([
					Deferred.await(this.authStatusSeen),
					Effect.exit(Deferred.await(this.over)),
					wait(ms),
				]),
			);
		return this.authStatusKind;
	}

	/** The harness may change its own mode; `setMode` skips only a mode it knows is current (#778). */
	private trackMode(u: Record<string, unknown>): void {
		if (u.sessionUpdate === "current_mode_update" && !this.modes.configId) {
			const id = u.currentModeId;
			this.modes = {
				...this.modes,
				current: typeof id === "string" ? id : null,
			};
			this.modeReports += 1;
		} else if (u.sessionUpdate === "config_option_update") {
			this.takeModeOptions(u.configOptions);
		}
	}

	private noteToolCall(u: Record<string, unknown>): void {
		if (typeof u.toolCallId !== "string") return;
		const known = this.toolCalls.get(u.toolCallId) ?? {};
		for (const key of ["title", "kind", "rawInput", "_meta"] as const)
			if (u[key] !== undefined) known[key] = u[key];
		this.toolCalls.set(u.toolCallId, known);
	}

	/** An ask with no title takes what the agent announced under that exact id earlier this turn. */
	private withAnnounced(
		asked: PermissionRequest["toolCall"],
	): PermissionRequest["toolCall"] {
		if (!asked?.toolCallId || asked.title) return asked;
		const known = this.toolCalls.get(asked.toolCallId);
		if (!known) return asked;
		const given = Object.entries(asked).filter(([, v]) => v != null);
		return { ...known, ...Object.fromEntries(given) };
	}

	/** `elicitation/create` (#1024): a question or input ask, declined when nobody may answer. */
	private onElicitation(msg: JsonRpcMessage): void {
		const params = (msg.params ?? {}) as ElicitationParams & {
			toolCallId?: string | null;
		};
		const reply = (result: Record<string, unknown>) => {
			if (!this.closed) this.send({ jsonrpc: "2.0", id: msg.id, result });
		};
		let ask: ReturnType<typeof elicitationAsk> = null;
		try {
			ask = this.config.elicit ? elicitationAsk(params) : null;
		} catch {
			// A form this code cannot read is declined, never thrown out of the listener.
			ask = null;
		}
		if (!ask || !this.config.elicit) {
			reply({ action: "decline" });
			return;
		}
		const askId = newAskId();
		const controller = new AbortController();
		const child = this.childOf(msg.params);
		this.asks.add(controller);
		if (child) this.askSessions.set(controller, child);
		const finish = (closed: HeldOutcome) => {
			this.asks.delete(controller);
			this.askSessions.delete(controller);
			const content =
				"answer" in closed && closed.outcome === "answered"
					? elicitationContent(ask, closed.answer)
					: null;
			reply(
				content
					? { action: "accept", content }
					: closed.outcome === "stopped" || closed.outcome === "restarted"
						? { action: "cancel" }
						: { action: "decline" },
			);
			this.push({ kind: "elicit_closed", askId, closed });
		};
		let held: ReturnType<NonNullable<AcpSessionConfig["elicit"]>>;
		try {
			held = this.config.elicit(ask, { askId, signal: controller.signal });
		} catch {
			// A policy that throws must still answer, or the agent waits out its turn.
			held = { outcome: "unattended" };
		}
		if (!("timeoutMs" in held)) {
			finish(held);
			return;
		}
		this.push({
			kind: "elicit_asked",
			askId,
			ask,
			expiresAt:
				held.timeoutMs > 0 ? new Date(Date.now() + held.timeoutMs) : null,
			...(params.toolCallId ? { toolCallId: params.toolCallId } : {}),
			...(child ? { sessionId: child } : {}),
		});
		held.outcome.then(finish, () => finish({ outcome: "stopped" }));
	}

	private onServerRequest(msg: JsonRpcMessage): void {
		const method = msg.method ?? "";
		if (method === "session/request_permission") {
			const params = msg.params ?? {};
			const child = this.childOf(params);
			qualifyMcpTitle(params.toolCall as Record<string, unknown> | undefined);
			const request: PermissionRequest = {
				options: (params.options as PermissionRequest["options"]) ?? [],
				toolCall: this.withAnnounced(
					params.toolCall as PermissionRequest["toolCall"],
				),
				...(child ? { sessionId: child } : {}),
			};
			const askId = newAskId();
			const controller = new AbortController();
			const window = this.config.askWindow?.();
			const refused = (err: unknown): PermissionDecision => ({
				allow: false,
				why: err instanceof Error ? err.message : String(err),
				outcome: "denied",
			});
			const answer = (decision: PermissionDecision, sync: boolean): void => {
				this.asks.delete(controller);
				this.askSessions.delete(controller);
				if (this.closed) return;
				const optionId =
					decision.outcome === "stopped" || decision.outcome === "restarted"
						? undefined
						: decision.optionId;
				this.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: optionId
						? { outcome: { outcome: "selected", optionId } }
						: { outcome: { outcome: "cancelled" } },
				});
				this.push({
					kind: "permission",
					askId,
					request,
					allowed: decision.allow,
					outcome: decision.outcome,
					...(decision.allow
						? decision.warn
							? { warn: decision.warn }
							: {}
						: { why: decision.why }),
					...("allowanceId" in decision && decision.allowanceId
						? { allowanceId: decision.allowanceId }
						: {}),
					...(sync ? { sync } : {}),
				});
			};
			let verdict: PermissionDecision | Promise<PermissionDecision>;
			this.asks.add(controller);
			if (child) this.askSessions.set(controller, child);
			const askCtx: AskContext = {
				askId,
				signal: controller.signal,
				...(window
					? { timeoutMs: window.timeoutMs, clamped: window.clamped }
					: {}),
			};
			try {
				verdict = this.config.permission(request, askCtx);
			} catch (err) {
				verdict = refused(err);
			}
			// The level answered at once: no ask is shown, so the board never says it waits (#673 w21).
			if (
				!(verdict instanceof Promise) &&
				LEVEL_OUTCOMES.has(verdict.outcome)
			) {
				answer(verdict, true);
				return;
			}
			this.push({
				kind: "permission_asked",
				askId,
				request,
				...(window ? { window } : {}),
				...(askCtx.why ? { why: askCtx.why } : {}),
			});
			Promise.resolve(verdict)
				.catch(refused)
				.then((decision) => answer(decision, false));
			return;
		}
		if (method === "elicitation/create") {
			this.onElicitation(msg);
			return;
		}
		const { code, message } = RequestError.methodNotFound(method);
		this.send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
	}
}
