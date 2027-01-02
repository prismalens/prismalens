// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One ACP `session/request_permission` option, as an agent offers it. */
export interface PermissionOption {
	optionId: string;
	name: string;
	kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface ToolStep {
	/** `{{call}}` is filled with an id unique to this process's call. */
	id: string;
	title: string;
	kind?: string;
	rawInput: Record<string, unknown>;
	/**
	 * true: send a permission request first; the run waits on the operator's answer (#673 w21).
	 * "config": ask only when the launch's opencode.json rule for the tool asks, as OpenCode does.
	 */
	ask?: boolean | "config";
	/** With `ask`: the options offered instead of the default three; an answer naming none of them fails the call. */
	permissionOptions?: PermissionOption[];
	/** With `ask`: says `Permission reply: <optionId>.` (or `cancelled`, or `<id> was not offered`) once answered. */
	permissionReceipt?: boolean;
	/** With `ask`: the agent exits this many ms into the wait, so the run ends with its ask open. */
	exitWhileAsking?: number;
	output?: string;
	/** An allowed call runs `rawInput.command` in a shell in the session's cwd. */
	run?: boolean;
	/** Ends the call failed with this text, unasked: a refusal stored before #673 w21. */
	fail?: string;
}

/** A JSON-RPC error the prompt answers with (#1024). */
export interface RpcErrorStep {
	code: number;
	message: string;
	data?: unknown;
}

/** Calls one of PrismaLens's gateway tools over MCP; needs `--mcp` (#1024). */
export interface CallStep {
	tool: string;
	/** `{{prompt}}`, `{{result}}`, `{{send-to}}`, `{{from}}` and `{{seq}}` are filled in its strings. */
	arguments?: Record<string, unknown>;
}

/** A sub-agent the step starts (#1025): its own session when the client declares sub-agents. */
export interface SubagentStep {
	/** Its ACP session id; with no sub-agent sessions, the parentToolUseId its steps carry. */
	id: string;
	title: string;
	description?: string;
	/** Grants the client `capabilities.cancel` for it. */
	cancel?: boolean;
	steps: Step[];
	/** Its stopReason when its steps end on their own. */
	end?: "end_turn" | "error";
}

export interface Step {
	/** A number, or a string filled from the prompt such as "{{delay-ms}}" (`delay-ms:<n>`). */
	delayMs?: number | string;
	/** Plays the steps the prompt carries as `pl-steps:<base64url JSON>`. */
	fromPrompt?: boolean;
	/** Stamps the step's updates with `_meta.claudeCode.parentToolUseId` (#1025). */
	parent?: string;
	subagent?: SubagentStep;
	say?: string;
	think?: string;
	/** `parts` sent one chunk each, `everyMs` apart, as one message; `think` sends them as thinking. A cancel stops it. */
	chunks?: { parts: string[]; everyMs?: number; think?: boolean };
	update?: Record<string, unknown>;
	/** The next model request: it is given every message steered into the turn (capability `steering`). */
	readSteered?: boolean;
	tool?: ToolStep;
	call?: CallStep;
	/** Writes `content` to `path`, relative to the agent's cwd. */
	write?: { path: string; content: string };
	report?: Record<string, unknown>;
	stderr?: string;
	exit?: number;
	waitForCancel?: boolean;
	/** With `waitForCancel`: the steps after it play on, so the cancelled turn can end `end_turn`. */
	keepGoing?: boolean;
	/** Publishes OpenCode's `session.status` on the `--port` server's event streams. */
	sessionStatus?: {
		/** Absent: the session being prompted. */
		sessionID?: string;
		type: "busy" | "retry";
		attempt?: number;
		message?: string;
		action?: Record<string, string>;
		/** Sent as `next`, this many ms after the event is published. */
		retryInMs?: number;
	};
	/** Removes the file the named env variable points at, as a consumer acknowledging it (#1365). */
	unlinkEnvFile?: string;
	/** Hold until `releaseRun(key)` names a key the first prompt contains. */
	waitForRelease?: boolean;
	stop?: string;
	/** Sends `elicitation/create` (form mode) and says the answer back (#1024). */
	elicit?: { message: string; requestedSchema: Record<string, unknown> };
	/** Says each linked file's first 4,000 characters: a file:// one read from disk, any other named (#1024). */
	readLinks?: boolean;
	/** Ends the turn with this JSON-RPC error instead of a stop reason. */
	error?: RpcErrorStep;
	/** With `error`: only the first arrival of this exact prompt is refused; steps after it play on a repeat. */
	onlyOnce?: boolean;
	/** Fields the prompt's answer carries beside its stop reason, such as `usage` (#1101). */
	respond?: Record<string, unknown>;
	/** Plays `steps` up to `times` times, `{{i}}` filled with the pass; a cancel stops it (#1101). */
	repeat?: { times: number; steps: Step[] };
	/** Step lists played at once, as parallel tool calls (#1193). */
	parallel?: Step[][];
	/** Leaves a process running in the agent's cwd and says `say` with its pid (#1101). */
	spawn?: { say: string };
}

export interface FakeSession {
	/** A first prompt a person would type; a thread started with it plays this session. */
	prompt?: string;
	/** Why a hand-authored script stays (#914). */
	description?: string;
	agent?: { name: string; version: string };
	loadSession?: boolean;
	/** Advertised after session/new and session/load; absent: agent-commands.json's list for the binary; false: none. */
	commands?:
		| { name: string; description: string; input?: { hint: string } }[]
		| false;
	configOptions?: unknown[];
	/** `session/new`'s `modes`; absent advertises Claude Code's modes and OpenCode's agents (#673 w21); null, none. */
	modes?: {
		currentModeId: string;
		availableModes: { id: string; name: string; description?: string }[];
	} | null;
	turns?: Step[][];
	followUp?: Step[];
	/** A follow-up whose prompt contains `match` plays `steps` instead of `followUp` (#1024). */
	followUpWhen?: { match: string; steps: Step[] }[];
	/** Any turn, a fresh process's first too: the `match` latest in the prompt's last paragraph plays its `steps`. */
	promptWhen?: { match: string; steps: Step[] }[];
	/** A prompt holding this text (the agent's own earlier reply, restated by a handoff) skips `turns`. */
	resumedWhen?: string;
	load?: Step[];
	/** Answers a message to the run still in this process; `followUp` answers one after session/load. */
	steer?: Step[];
	/** Answers a `/compact` prompt; not counted as one of `turns` (#1024). */
	compact?: Step[];
	/** Answers the host's report retry ("Your final message did not …"). */
	retry?: Step[];
	/** Advertised as `promptCapabilities.image` at initialize. */
	images?: boolean;
	/** `session/set_config_option` keeps the old value. */
	refuseConfig?: boolean;
	/** Advertised as `sessionCapabilities.additionalDirectories` at initialize (#1024). */
	additionalDirectories?: boolean;
	/** Offers `session/fork` and stamps agent messages with ids, for a rewind's fork (#1193). */
	fork?: boolean;
}

export const SESSIONS_DIR: string;
export const FAKE_AGENT_PATH: string;
export function loadSession(nameOrPath: string): FakeSession;
export function mcpReplyJson(body: string, contentType: string): string;
export function releaseDir(stateDir?: string): string;
export function releaseRun(key: string, stateDir?: string): void;
/** How the fakes answer `session/load` and `session/resume`: an error, no answer, or as usual (#1334 L3-04). */
export function setFakeOpenError(
	err: { code: number; message: string; data?: unknown } | "hang" | null,
	stateDir?: string,
): void;
export function setFakeCapability(
	name:
		| "additionalDirectories"
		| "resume"
		| "replayComplete"
		| "brokenLoad"
		| "noLoad"
		| "emptyReload"
		| "staleReload"
		| "loadFails"
		| "autoTurn"
		| "refuseEffort"
		| "holdSetMode"
		| "refuseAuto"
		| "refusePlan"
		| "fork"
		| "ignoreForkPoint"
		| "exitOnOpen"
		| "exitOnEveryOpen"
		| "steering"
		| "steerNoTurn"
		| "steerSilent",
	on: boolean,
	stateDir?: string,
): void;
export function setFakeAgentVersion(
	version: string | null,
	stateDir?: string,
): void;
export function fakeForks(stateDir?: string): {
	from: string;
	to: string;
	messageId: string | null;
	ignored: boolean;
	kept: number;
	at: number;
}[];
export function fakeEffects(stateDir?: string): {
	toolCallId: string;
	sessionId: string;
	at: number;
}[];
export function installFakeAgent(
	binDir: string,
	opts?: {
		session?: string;
		binaries?: string[];
		stateDir?: string;
		/** Advertise HTTP MCP, so runs offer the gateway and `call` steps work. */
		mcp?: boolean;
		/** Printed by `<bin> --version` and reported at initialize; absent, `--version` starts the agent as before. */
		version?: string;
	},
): string[];
