// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	AGENT_REGISTRY,
	AgentHostError,
	authenticateMethod,
	directToThisComputer,
	type LaunchPlan,
	type LaunchPolicy,
	type PlanLaunchInput,
	planLaunch,
	versionOf,
	writeLaunchFiles,
} from "@prismalens/agent-host";
import { compareVersions } from "@prismalens/config";
import {
	type AccessLevel,
	DEFAULT_ACCESS_LEVEL,
	HARNESS_REGISTRY,
	type HarnessDescriptor,
	type HarnessId,
	type HarnessRunEnv,
	levelInForce,
	levelOfAgentMode,
	type ModelSource,
	mergeConfigPatch,
	modeFidelity,
	NO_MODE_KEY,
	resolveAccess,
} from "@prismalens/config/harness";
import {
	type HarnessLaunch,
	harnessLaunch,
	resolveOnPath,
} from "@prismalens/config/harness-selection";
import {
	ACCESS_LEVEL_LABEL,
	type AgentCommand,
	AgentCommandsSchema,
	ASK_TIMEOUT_MS,
	type AskFacts,
	ATTACHMENT_IMAGE_MAX_BYTES,
	ATTACHMENT_TEXT_MAX_BYTES,
	type AttachmentRef,
	attachmentKind,
	type CanonicalEvent,
	type FollowUpKind,
	failureLine,
	type InvestigationContext,
	type InvestigationKind,
	type JobAttachment,
	type JobMessageContext,
	type MessageCause,
	type MessageOrigin,
	type MessagePart,
	type OperatorMessageMode,
	type PendingAsk,
	PROVIDER_RETRY_ATTEMPTS,
	QUESTION_ASK_TIMEOUT_MS,
	type RunFailure,
	type RunFidelity,
	type RunRuntimeNote,
	type RunUsage,
	type SessionCause,
	type SessionOpening,
	type TurnInputPart,
	type TurnUsage,
} from "@prismalens/contracts/schemas";
import {
	AcpAdapter,
	flattenAcpContent,
	type HarnessToolsTurn,
	mapStopReason,
	parentToolUseOf,
} from "../adapter/acp-adapter.js";
import * as clock from "../clock.js";
import { prismalensLaunchPolicy } from "../launch/policy.js";
import type { RunLimits } from "../launch/types.js";
import {
	AcpSession,
	type AcpSessionConfig,
	type AcpStreamItem,
	AcpVersionRefused,
	isKnownUpdate,
	type PromptPart,
	type ReopenPath,
	ULTRA,
} from "../runner/acp-client.js";
import { OpenStopped, ReopenRefused } from "../runner/reopen-refusal.js";
import {
	allowanceOf,
	commandLineOf,
	folderOfCall,
	saidOfCall,
} from "./allowance.js";
import type { ThreadFolder } from "./auto-review.js";
import type { ElicitationAsk } from "./elicitation.js";
import { ATTACHED_IMAGE_GUARD, renderAttachment } from "./fence.js";
import { type GatewayEntry, gatewayOffer } from "./gateway.js";
import {
	checkpointOf,
	RESTART_NOTE,
	replayHolds,
	type SessionSeed,
	sessionOpening,
} from "./handoff.js";
import { leaveOutside } from "./leave-out.js";
import { CLAUDE_SIGNALS, claudeSignal, MidTurn } from "./mid-turn.js";
import {
	commandOf,
	type OutgoingMessage,
	type Said,
	withSender,
} from "./origin.js";
import {
	type Allowed,
	type AutoReviewer,
	abortOutcome,
	askWindow,
	denyAllPolicy,
	type HeldOutcome,
	type LevelState,
	levelPolicy,
	neededAsk,
	newAskId,
	type PermissionPolicy,
	type PermissionRequest,
	type RememberedAsk,
	toolFreePolicy,
} from "./permission.js";
import {
	buildChatPrompt,
	COMMAND_LEAD,
	type NewerRun,
	newerRunNote,
} from "./prompt.js";
import {
	classifyFailure,
	PROVIDER_RETRY_NOTE,
	retriesInTurn,
	retryDelayMs,
} from "./provider-failure.js";
import {
	injectedSecrets,
	keptSchemaValue,
	RecordScrubber,
	redactEvent,
	redactLine,
	requestedSecrets,
	StreamScrubber,
	scrub,
	secretForms,
} from "./redact.js";
import { userServerByOurName } from "./reserved-name.js";
import { checkSandbox } from "./sandbox-check.js";
import {
	CLAUDE_INIT,
	CLAUDE_SDK_MESSAGE,
	initItems,
	initOf,
} from "./sdk-init.js";
import { permissionServer, SessionRules } from "./session-rules.js";
import type { RunShared } from "./shared-set.js";
import { checkStart, type StartRefusal } from "./start-check.js";
import { sessionFolder, threadFolder } from "./thread-folder.js";

const authenticateOf = (
	row: Parameters<typeof authenticateMethod>[0],
	env: Readonly<Record<string, string | undefined>>,
) => {
	const method = authenticateMethod(row, env);
	return method ? { authenticate: method } : {};
};

import { turnInputOf } from "./turn-input.js";
import { parseUsageUpdate, quotaOf } from "./usage.js";

/** What a fresh session is given in place of a session the agent cannot reload (#942). */
export interface FreshSeed {
	text: string;
	/** The agent the run was in; null when it named none. */
	from: string | null;
	carried: string;
	omitted: string | null;
}

export interface RunInvestigationOptions {
	runId: string;
	context: InvestigationContext;
	harness: HarnessId;
	/** Tests and the admission script swap the binary; the registry row is the default. */
	descriptor?: Pick<
		HarnessDescriptor,
		| "binary"
		| "acpArgs"
		| "acpEnv"
		| "configFiles"
		| "sessionMeta"
		| "companionBinary"
	> &
		Partial<Pick<HarnessDescriptor, "authenticate">> &
		Partial<
			Pick<
				HarnessDescriptor,
				| "modelVia"
				| "adapterPackage"
				| "gatewayDelivery"
				| "facts"
				| "fastModeOption"
				| "ultraOption"
			>
		>;
	cwd: string;
	/** Several repos: where to start and what to add when the agent takes extra directories, else `cwd` holds them all (#918). */
	roots?: { cwd: string; additional: string[] };
	/** Per-run directory: harness config and data home; the transcript too unless `transcriptFile` names it. */
	runDir: string;
	/** Where the ACP transcript is appended; its folder is created. */
	transcriptFile?: string;
	/** Model id in the harness's own format; undefined means the harness default. */
	model?: string;
	/** Where `model` came from; recorded in the run's fidelity. */
	modelSource?: ModelSource;
	/** `model` is one the operator added: the row's `customModelEnvKey` lists it at spawn, then the model option takes it (#673 w57). */
	customModel?: boolean;
	/** A value of the harness's `thought_level` option; set before every prompt (R4.2). */
	effort?: string;
	/** The agent's Fast mode on or off; absent leaves it as the agent has it. */
	fast?: boolean;
	/** Files that go with the brief (R4.3). */
	attachments?: JobAttachment[];
	/**
	 * The run's permission level (#673 w21 ruling 2026-10-10): the agent mode it
	 * sets and how asks are answered. Ask always when absent; a follow-up without
	 * one keeps the reopened session's mode and shows every ask.
	 */
	accessLevel?: AccessLevel;
	/** The agent's own mode the composer picked when no level maps to it (#1101); set as is, no fallback. */
	agentMode?: string;
	/** The user's stored values for this agent from Settings (#907); they win over the host's. */
	env?: NodeJS.ProcessEnv;
	/** Which host variables reach the agent; the user's env minus PrismaLens's own secrets by default (#817). */
	policy?: LaunchPolicy;
	/** The host env the floor reads; `process.env` by default. */
	hostEnv?: NodeJS.ProcessEnv;
	/** Settings → Agent → Binary path; for `local`, its command (#907). */
	binaryPath?: string;
	launch?: HarnessLaunch;
	/** `local` only: its command's arguments. */
	launchArgs?: string[];
	/** What Settings set for this run, recorded as `fidelity.runtime`; names only. */
	runtimeNote?: RunRuntimeNote | null;
	/** The isolated instance it launches, recorded on each turn's fidelity (#1398). */
	agentInstance?: string;
	/** That instance's home; the host's credentials never reach it (#1398). */
	instanceHome?: string;
	limits?: RunLimits;
	initTimeoutMs?: number;
	promptTimeoutMs?: number;
	/** Shows an ask to the operator; without one nobody can answer, so each that reaches it is denied (#673 w21). */
	permission?: PermissionPolicy;
	/** How long the policy lets an ask wait; the conversation shows when it lapses. Null waits until answered or stopped (#1334). */
	askTimeoutMs?: number | null;
	/** An alert started the run: past reads, every ask is refused at once (#818 w5-29). */
	unattended?: boolean;
	/** Wait for me: a run nobody watches whose asks still wait for a person (#1020). */
	waitForAsks?: boolean;
	/** A side question: the strictest level and every ask refused, reads and PrismaLens tools too. */
	toolFree?: boolean;
	/** A schedule's asks a person allowed always; allowed again without a card (#1020). */
	alwaysAllow?: readonly RememberedAsk[];
	/** What a person allowed always in this project or thread, read at each ask. */
	allowances?: () => ReturnType<Allowed["now"]>;
	/** Whether the agent's own sandbox holds the run's mode here; the report's `enforced` rests on it (#673 w51). */
	sandboxCheck?: typeof checkSandbox;
	/** Operator messages to the live session (#743). */
	steer?: SteerPort;
	/** The thread's stored queue: each message in it goes alone, in a turn of its own (#1334). */
	queue?: QueuePort;
	/** The run's first message is the queue's next one, picked right before the agent is called. */
	opensFromQueue?: boolean;
	/**
	 * Holds an elicitation for the person (#1024); absent, the run declares no
	 * elicitation and every request is declined. An unattended run declines at once.
	 */
	elicit?: (
		askId: string,
		ask: ElicitationAsk,
		ctx: { signal: AbortSignal; timeoutMs: number },
	) => Promise<HeldOutcome>;
	/** How long a question waits (Settings → Agent); QUESTION_ASK_TIMEOUT_MS when absent, null waits until answered or stopped. */
	questionTimeoutMs?: number | null;
	/** The agent's advertised commands, validated, each time it sends them (#1024). */
	onCommands?: (commands: AgentCommand[]) => void;
	/**
	 * A folder only this run may read, added as an extra directory for an agent that
	 * takes them; a file too big to inline is copied there and linked (#1024).
	 */
	attachmentsDir?: string;
	/** The first message's quotes and references, and the text they add (#1024). */
	messageContext?: JobMessageContext;
	/** The queue's id for the brief; its conversation row has none, which marks it as the thread's first. */
	briefId?: string;
	/** The operator's brief: appended to the first prompt and recorded as its first message. */
	brief?: string;
	/** Who sent `brief`. */
	origin?: MessageOrigin;
	/** `chat`: `brief` is a person's message, the whole first turn; the run ends with no report (#673). */
	kind?: InvestigationKind;
	/** Appended to the prompt. Used by the registry admission script to provoke a write; never by the API. */
	promptSuffix?: string;
	/** Harness stderr, chunk by chunk, for the host's logger (#600). */
	onHarnessStderr?: (chunk: string) => void;
	/** A permission the policy allowed without naming its kind; the host logs it at warn. */
	onPolicyWarning?: (message: string) => void;
	/**
	 * Called right before each prompt goes out and after it completes normally, with one id
	 * for both: the seq the turn's first event takes. The host snapshots the worktree (#1101
	 * category 16); each phase has a deadline, then `signal` aborts it.
	 */
	afterTurn?: (
		turnId: number,
		safeToWrite: boolean,
	) => Promise<
		| Pick<
				Extract<CanonicalEvent, { kind: "turn_reverted" }>,
				"turn" | "repo" | "from" | "result"
		  >
		| undefined
	>;
	onTurn?: (
		phase: "start" | "end",
		turnId: number,
		signal: AbortSignal,
	) => Promise<void>;
	/** Why this session opens (#1166); absent: `follow_up` on a follow-up, else `first`. */
	sessionCause?: SessionCause;
	/** Stores one prompt's redacted body before it goes out (#1166); a throw leaves its event `recorded: false`. */
	onTurnInput?: (input: {
		id: string;
		seq: number;
		attempt: number;
		chars: number;
		parts: TurnInputPart[];
	}) => Promise<void>;
	/** A value the ACP SDK does not know, passed through; the host logs it at warn (#639). */
	onHarnessDrift?: (message: string) => void;
	/** Each ACP `usage_update` the harness sends; never called for a harness that sends none. */
	onUsage?: (usage: RunUsage) => void;
	/** Waits out a short provider retry inside the turn (#1101); injectable so tests need no real wait. */
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
	/** The clock a retry's time is read from; injectable beside `sleep`. */
	now?: () => Date;
	/**
	 * A follow-up on a finished run: reopen its session and send `text` (#747).
	 * `heads` are the commits the workspace was rebuilt at. Without a
	 * `sessionId` a fresh session starts, seeded with `handoff`.
	 */
	resume?: {
		sessionId?: string;
		/** A rewind's native fork of its source session (#1193); `fresh` seeds the fallback. */
		fork?: NonNullable<AcpSessionConfig["resume"]>["fork"];
		/** A rewind that replays: why it is no fork, for the divider (#1193). */
		rewindWhy?: string;
		handoff?: string;
		/** The tool call ids the stored run holds; a reopened load drops any update carrying one (#942). */
		known?: () => Promise<Iterable<string>>;
		/** The stored conversation for a fresh session, when the agent's load is known broken (#942). */
		fresh?: () => Promise<FreshSeed>;
		/** A restart cut the run off; a reopened session is told so too. */
		afterRestart?: boolean;
		/** Recorded on the follow-up's first message. */
		via?: Extract<CanonicalEvent, { kind: "operator_message" }>["via"];
		text: string;
		/** Who sent `text`; the caller reads a job from before #1334 L12 through its envelope. */
		origin?: MessageOrigin;
		parts?: MessagePart[];
		asSent?: boolean;
		mode: OperatorMessageMode;
		heads: { name: string; head: string }[];
		kind?: FollowUpKind;
		attachments?: JobAttachment[];
		/** Its quotes and references, and the text they add (#1024). */
		context?: JobMessageContext;
		/** A newer run on the incident saw other commits; the prompt says so (#673 w27). */
		newer?: NewerRun;
		/**
		 * Compact with the agent's own command first (#1024); `only` sends no
		 * message after it. `before` is the context the row last recorded.
		 */
		compact?: {
			command: string;
			instructions?: string;
			only?: boolean;
			before?: number;
		};
		/** The line's queue id; with `compact` the line is recorded as queued before it (#1024). */
		messageId?: string;
		/** Queued messages the line carries, acknowledged on its `operator_message` (#1024). */
		delivers?: string[];
		/** What `handoff` is (#1166): a summary or the whole handoff; `before` is the context it replaced. */
		seed?: SessionSeed & { before?: number };
		/** Set when the operator asked for another model: the run's before it, null for its default; recorded when the session takes the switch (#1166). */
		modelFrom?: string | null;
		/**
		 * What the reopened session missed (#1168): `delta` once its replay ends with
		 * `checkpoint` and holds `receipts` prompts, else `full`; neither when it missed nothing.
		 */
		back?: {
			from: string | null;
			delta?: {
				text: string;
				since: number;
				carried: string;
				checkpoint: string | null;
				receipts: number;
			};
			full?: { text: string; carried: string };
			/** Another agent was current: a load it refuses opens fresh, and work it starts on its own fails the run. */
			returning?: boolean;
			/** It started work on its own when reopened. */
			onTripped?: () => Promise<void>;
		};
	};
	/** A prompt the agent answered with a stop other than cancelled (#1168): the last event it has seen. */
	onDelivered?: (d: {
		sessionId: string;
		seq: number;
		checkpoint: string;
	}) => Promise<void>;
	/** First event `seq`; a follow-up continues after the stored events. */
	seqStart?: number;
	/** The harness's session id once it is open, and whether it can be loaded again. */
	onSession?: (s: { sessionId: string; loadSession: boolean }) => void;
	/** The harness's pid once spawned (#981). */
	onSpawn?: (pid: number | undefined) => void;
	/** After a follow-up's turn: how it reopened its session, what it dropped as replay, and how long the reopen took (#942). */
	onReopen?: (r: { path: ReopenPath; replayed: number; ms: number }) => void;
	/** PrismaLens's addresses for outside apps; the person's own entries for them stay out of the thread. */
	outsideAddresses?: readonly string[];
	/** PrismaLens's MCP gateway for this run; offered only to an agent that takes HTTP MCP servers (#848). */
	gateway?: GatewayEntry;
	/** Settings → Agent → Advanced: sub-agent depth and concurrency, through the agent's own keys (#1024 spec B). */
	subagentLimits?: {
		depth?: number;
		concurrency?: number;
		onStop?: "stop" | "finish";
	};
	/**
	 * Settings → Agent → Clean profile (#1180 §3.4): the row's `cleanProfile` switches, each found
	 * MCP server off by name; a clean profile that cannot hold refuses the run.
	 */
	cleanProfile?: { version?: string | null; mcp?: readonly string[] };
	/** Stops one sub-agent the agent granted cancel for; the handler answers false otherwise (#1025). */
	subagents?: {
		onCancel(handler: (sessionId: string) => boolean): () => void;
	};
	/**
	 * Values the user gave this thread through `pl_secret_request` (#1024 spec B): redacted
	 * from every event, the transcript and stderr whatever their length or name.
	 */
	secrets?: readonly string[];
	/** The PrismaLens set this run's session gets, resolved by the product (#1180 §3.3). */
	shared?: RunShared;
	signal?: AbortSignal;
}

/**
 * How operator messages reach a live run. Queued messages are drained when the
 * agent's turn ends; a send-now message cancels the current turn first. ACP v1
 * has no mid-turn injection, so a turn boundary is the earliest pause (#743).
 */
export interface SteerPort {
	next(): SteerLine | null;
	onNow(deliver: (line: SteerLine) => void): () => void;
	/** Lines queued since the last call and not yet taken, to record as waiting (#820). */
	queued?(): SteerLine[];
	/** Told when a line is queued, so a turn waiting on an ask records it at once (#820). */
	onQueued?(listener: () => void): () => void;
	/** Queued lines edited (`text`) or withdrawn (`null`) since the last call (#1024). */
	changes?(): { id: string; text: string | null }[];
}

/** How a turn ended for the messages it carried. `sent` false: this run never began to write the prompt. */
export interface QueueTurnEnd {
	sent: boolean;
	outcome: "done" | "stopped" | "failed";
	failure?: RunFailure;
	/** The turn was a slash command, and it ran. */
	commandRan?: boolean;
	/** Stopped: the agent keeps an unread message, and may read it with the next one. */
	kept?: boolean;
}

/** The thread's stored queue, as one run sees it. */
export interface QueuePort {
	/** Commits the next message to this run, or null when none may go. */
	claim(): Promise<SteerLine | null>;
	/** A turn starts, with the queue's messages it carries, stored before the agent is called. */
	started(ids: string[], turnId: number): Promise<void>;
	/** The agent wrote, thought or called a tool since it took these: told once a turn. */
	wentOn?(ids: string[]): void;
	ended(ids: string[], end: QueueTurnEnd): Promise<void>;
	/** `stop` ends that turn, and nothing when another one runs by then; true when it did. */
	onInterrupt(stop: (turnId: number) => boolean): () => void;
	/** Messages for the turn under way; absent, each waits for its own turn. */
	midTurn?: MidTurnPort;
}

/** The messages that may enter a running turn, one at a time. */
export interface MidTurnPort {
	/** `asked` is called when one is to go in, and when {@link waits} changes; it goes once that cuts nothing off, or after the turn. */
	onAsked(asked: () => void, takes: { images: boolean }): () => void;
	/** Whether any message waits that may start a turn: asked while the session is kept open between turns. */
	waits(): boolean;
	/** The agent works on by itself in this turn, which takes no message; null once it is over. */
	ownTurn(turnId: number | null): void;
	/** Commits the next one to this turn, stored before the agent is called; null when none may go in. */
	claim(turnId: number): Promise<SteerLine | null>;
	/** A model request carried it. */
	read(id: string): void;
	/** The agent said something new from a request made after it took it; it can't confirm more. */
	wentOn(id: string): void;
	/** The agent never used it: it waits again, in its old place. */
	unused(id: string): Promise<void>;
}

/** One operator message and the files that go with it (R4.3). */
export interface SteerLine extends OutgoingMessage {
	attachments?: JobAttachment[];
	/** The id the API gave a queued line; its events carry it (#820). */
	id?: string;
	/** Its quotes and references, and the text they add for the agent (#1024). */
	context?: JobMessageContext;
	/** A person's Send now. */
	now?: boolean;
	/** Why PrismaLens itself wrote it: its row is then never the person's. */
	cause?: MessageCause;
}

/** A message's text as the agent receives it: the quotes and references it carries after it. */
export function withAddendum(
	text: string,
	context: JobMessageContext | undefined,
): string {
	return context?.addendum ? `${text}\n\n${context.addendum}` : text;
}

/** The agent's `available_commands_update`, validated; null when it does not fit (#1024). */
export function parseAgentCommands(update: unknown): AgentCommand[] | null {
	const list = (update as { availableCommands?: unknown })?.availableCommands;
	if (!Array.isArray(list)) return null;
	const mapped = list.slice(0, 200).map((c) => {
		const o = (c ?? {}) as Record<string, unknown>;
		const hint = (o.input as { hint?: unknown } | null | undefined)?.hint;
		return {
			name: typeof o.name === "string" ? o.name : "",
			description:
				typeof o.description === "string" ? o.description.slice(0, 200) : "",
			...(typeof hint === "string" && hint
				? { inputHint: hint.slice(0, 200) }
				: {}),
		};
	});
	const parsed = AgentCommandsSchema.safeParse(
		mapped.filter((c) => c.name && c.name.length <= 64),
	);
	return parsed.success ? parsed.data : null;
}

/**
 * The host side of a {@link SteerPort}: `send` answers null once the run has
 * stopped listening, so the caller can refuse instead of dropping the text.
 */
export function createSteerChannel(): {
	port: SteerPort;
	send(
		said: OutgoingMessage,
		mode: OperatorMessageMode,
		attachments?: JobAttachment[],
		id?: string,
		context?: JobMessageContext,
	): "queued" | "sent" | null;
	/**
	 * Edit (`text`) or withdraw (`null`) a queued line before the run claims it (#1024);
	 * null once it was claimed or never queued. Claiming is `next`, on the same tick.
	 */
	change(id: string, text: string | null): "edited" | "withdrawn" | null;
	/** Stops taking messages and hands back those no turn read, for a run that ended before its agent listened. */
	close(): SteerLine[];
} {
	const queue: SteerLine[] = [];
	const unrecorded = new Set<SteerLine>();
	const changed: { id: string; text: string | null }[] = [];
	let deliverNow: ((line: SteerLine) => void) | null = null;
	let onQueued: (() => void) | null = null;
	let open = true;
	return {
		port: {
			next: () => {
				const line = queue.shift() ?? null;
				if (line) unrecorded.delete(line);
				return line;
			},
			onNow(deliver) {
				deliverNow = deliver;
				return () => {
					deliverNow = null;
					open = false;
				};
			},
			queued: () => {
				const lines = queue.filter((l) => unrecorded.has(l));
				unrecorded.clear();
				return lines;
			},
			onQueued(listener) {
				onQueued = listener;
				return () => {
					onQueued = null;
				};
			},
			changes: () => changed.splice(0),
		},
		change(id, text) {
			const at = queue.findIndex((l) => l.id === id);
			if (!open || at < 0) return null;
			const line = queue[at] as SteerLine;
			if (text === null) queue.splice(at, 1);
			else {
				line.text = text;
				delete line.parts;
			}
			// A line not yet recorded as queued is recorded as it now stands, or not at all.
			if (unrecorded.has(line)) {
				if (text === null) unrecorded.delete(line);
			} else {
				changed.push({ id, text });
				onQueued?.();
			}
			return text === null ? "withdrawn" : "edited";
		},
		close() {
			open = false;
			unrecorded.clear();
			return queue.splice(0);
		},
		send({ text, origin, parts }, mode, attachments, id, context) {
			if (!open) return null;
			const line: SteerLine = {
				text,
				origin,
				...(parts?.length ? { parts } : {}),
				...(attachments?.length ? { attachments } : {}),
				...(id ? { id } : {}),
				...(context ? { context } : {}),
			};
			if (mode === "now" && deliverNow) {
				deliverNow(line);
				return "sent";
			}
			queue.push(line);
			if (id) {
				unrecorded.add(line);
				onQueued?.();
			}
			return "queued";
		},
	};
}

export const CANCELLED_MESSAGE = "investigation cancelled";
export function isCancelledError(message: string): boolean {
	return message === CANCELLED_MESSAGE;
}

/** What the conversation shows of a message's files. */
function refsOf(attachments: JobAttachment[] | undefined): AttachmentRef[] {
	return (attachments ?? []).map(({ path: _path, ...ref }) => ref);
}

const PLACE_OPEN = "";
const PLACE_SPLIT = /([0-9a-f-]{36})/i;

/**
 * The message with a mark where each placed file's chip sat (#1101). The mark survives
 * the prompt's framing and joins; `promptParts` cuts the prompt there.
 */
export function markPlaces(
	text: string,
	attachments: readonly JobAttachment[] = [],
): string {
	const placed = attachments
		.map((a, i) => ({ a, i }))
		.filter(({ a }) => a.at !== undefined && a.at <= text.length)
		.sort((x, y) => (y.a.at ?? 0) - (x.a.at ?? 0) || y.i - x.i);
	let out = text.replaceAll(PLACE_OPEN, "");
	for (const { a } of placed)
		out = `${out.slice(0, a.at)}${PLACE_OPEN}${a.id}${out.slice(a.at)}`;
	return out;
}

/** How an agent's adapter takes an interleaved prompt (#1101). */
export interface PromptLink {
	dir: string | null;
	/** The adapter joins every text block once a file goes as a link, so links keep the old layout. */
	regroupsLinks?: boolean;
}

/**
 * A message as ACP content (R4.3): a file placed in the text (#1101) goes where its
 * chip sat: an image as its own block after a short label, a text file fenced in the
 * text, anything else as a link. Unplaced files keep the old layout: text files
 * fenced after the text, images and links as blocks after it. Files are read here.
 */
export function promptParts(
	text: string,
	attachments: JobAttachment[] = [],
	link: PromptLink = { dir: null },
): PromptPart[] {
	const interleave = !(
		link.regroupsLinks && attachments.some((a) => !inlines(a))
	);
	const byId = new Map(attachments.map((a) => [a.id, a]));
	const placed = new Set<string>();
	const parts: PromptPart[] = [];
	let body = "";
	let placedImage = false;
	let placedLink = false;
	const flush = () => {
		if (body.trim()) parts.push({ type: "text", text: body });
		body = "";
	};
	for (const [i, piece] of text.split(PLACE_SPLIT).entries()) {
		if (i % 2 === 0) {
			body += piece;
			continue;
		}
		const a = byId.get(piece);
		if (!a || !interleave || placed.has(a.id)) continue;
		placed.add(a.id);
		if (!inlines(a)) {
			flush();
			parts.push(attachmentLink(a, link.dir));
			placedLink = true;
			continue;
		}
		const bytes = readFileSync(a.path);
		if (a.mimeType.startsWith("image/")) {
			body += `[image: ${a.name}]`;
			flush();
			parts.push({
				type: "image",
				data: bytes.toString("base64"),
				mimeType: a.mimeType,
			});
			placedImage = true;
		} else
			body += `\n\n${renderAttachment(a.name, bytes.toString("utf8"))}\n\n`;
	}
	const fenced: string[] = [];
	const images: PromptPart[] = [];
	const links: PromptPart[] = [];
	for (const a of attachments) {
		if (placed.has(a.id)) continue;
		if (!inlines(a)) {
			links.push(attachmentLink(a, link.dir));
			continue;
		}
		const bytes = readFileSync(a.path);
		if (a.mimeType.startsWith("image/"))
			images.push({
				type: "image",
				data: bytes.toString("base64"),
				mimeType: a.mimeType,
			});
		else fenced.push(renderAttachment(a.name, bytes.toString("utf8")));
	}
	if (images.length || placedImage) fenced.push(ATTACHED_IMAGE_GUARD);
	if (links.length || placedLink) fenced.push(LINKED_FILES_NOTE);
	body = [body, ...fenced].filter(Boolean).join("\n\n");
	if (body || !parts.length) parts.push({ type: "text", text: body });
	return [...parts, ...images, ...links];
}

const LINKED_FILES_NOTE =
	"Some attached files are linked below instead of inlined. A file:// link is in a folder you may read; a prismalens://attachment/<id> link is read with the pl_attachment_read tool, in chunks.";

/** Whether the file goes to the agent as a picture, which it must be able to take; a larger one is linked. */
export function sentAsImage(a: Omit<JobAttachment, "path">): boolean {
	return a.mimeType.startsWith("image/") && inlines(a);
}

/** An image to 4 MB or a text file to 256 KB goes inline; anything else is linked (#1024). */
function inlines(a: Omit<JobAttachment, "path">): boolean {
	const kind = attachmentKind({ name: a.name, type: a.mimeType });
	if (kind === "image") return a.size <= ATTACHMENT_IMAGE_MAX_BYTES;
	if (kind === "text") return a.size <= ATTACHMENT_TEXT_MAX_BYTES;
	return false;
}

/** The run-scoped folder's copy when the agent reads extra directories, else the tool's URI. */
function attachmentLink(a: JobAttachment, dir: string | null): PromptPart {
	const head = { name: a.name, mimeType: a.mimeType, size: a.size };
	if (!dir) {
		return {
			type: "resource_link",
			uri: `prismalens://attachment/${a.id}`,
			...head,
		};
	}
	mkdirSync(dir, { recursive: true });
	const target = join(dir, `${a.id}-${a.name.replace(/[^\w.-]+/g, "_")}`);
	copyFileSync(a.path, target);
	return { type: "resource_link", uri: pathToFileURL(target).href, ...head };
}

/** `mode` is the id the agent reported as current, else the one asked for (#673 w21); `cooperative` until its sandbox is checked. */
export function buildRunFidelity(
	harness: HarnessId,
	model: { id?: string; source?: ModelSource } | undefined,
	mode: string,
	mechanism = "agent",
	runtime?: RunRuntimeNote | null,
): RunFidelity {
	return {
		harness,
		mode,
		fidelity: modeFidelity(undefined),
		...(model?.id ? { model: model.id } : {}),
		...(model?.source ? { modelSource: model.source } : {}),
		mechanism,
		...(runtime ? { runtime } : {}),
	};
}

/**
 * The level a run ran at, from the mode the agent reported: the asked level
 * when it runs that level's mode, else the level whose mode it runs.
 */
export function ranLevel(
	harness: HarnessId,
	asked: AccessLevel | undefined,
	reported: string | null,
): AccessLevel | undefined {
	if (!asked) return levelOfAgentMode(harness, reported) ?? undefined;
	const mode = resolveAccess(harness, asked).mode ?? null;
	if (mode === null || reported === mode) return asked;
	return levelOfAgentMode(harness, reported) ?? undefined;
}

/**
 * The subset `prepareRunEnv` actually reads. Narrower than
 * `RunInvestigationOptions` so a caller with no investigation in hand — the
 * harness doctor probe — can reuse the same config/data-home materialisation
 * without fabricating a `runId` or an `InvestigationContext`.
 */
export type PrepareRunEnvOptions = Pick<
	RunInvestigationOptions,
	| "harness"
	| "descriptor"
	| "cwd"
	| "roots"
	| "outsideAddresses"
	| "runDir"
	| "model"
	| "env"
	| "accessLevel"
	| "unattended"
	| "customModel"
	| "binaryPath"
	| "launch"
	| "launchArgs"
	| "gateway"
	| "shared"
	| "policy"
	| "hostEnv"
	| "subagentLimits"
	| "cleanProfile"
	| "instanceHome"
> & {
	/** Where the agent's own server takes the level's session rules; chosen per run. */
	permissionServer?: { port: number; password: string };
};

/** The clean profile's isolation input to `planLaunch`; none unless asked for. */
function cleanProfileInput(
	opts: PrepareRunEnvOptions,
): Pick<PlanLaunchInput, "isolation" | "agentVersion"> {
	if (!opts.cleanProfile) return {};
	const use = AGENT_REGISTRY[opts.harness]?.cleanProfile;
	if (!use)
		throw new AgentHostError(
			"isolation-unavailable",
			`${AGENT_REGISTRY[opts.harness]?.label ?? opts.harness} has no clean profile`,
		);
	return {
		isolation: [{ use, mcp: opts.cleanProfile.mcp ?? [] }],
		agentVersion: opts.cleanProfile.version ?? null,
	};
}

/** Materialise the per-run config and data dirs, and the child's env, from the agent-host launch plan (#916). */
export function prepareRunEnv(
	opts: PrepareRunEnvOptions & { requireAdapter?: boolean },
): {
	env: Record<string, string>;
	args: string[];
	runEnv: HarnessRunEnv;
	launch: HarnessLaunch;
	adapterPath?: string;
	/** The session `_meta` of a clean profile or a left-out entry, merged over the row's; absent without either. */
	sessionMeta?: Record<string, unknown>;
	sessionRules?: LaunchPlan["sessionRules"];
	refusalEndsTurn?: true;
	startCheck?: LaunchPlan["startCheck"];
} {
	const descriptor = opts.descriptor ?? HARNESS_REGISTRY[opts.harness];
	// A swapped-in binary (tests, admission) runs as given; a row nobody installed fails to start.
	const selected =
		opts.launch ??
		(!opts.descriptor &&
			harnessLaunch(descriptor, {
				...(opts.binaryPath ? { binaryPath: opts.binaryPath } : {}),
				...(opts.launchArgs ? { launchArgs: opts.launchArgs } : {}),
			}));
	if (
		!selected &&
		!opts.descriptor &&
		descriptor.adapterPackage &&
		opts.requireAdapter
	)
		throw new Error(
			`${HARNESS_REGISTRY[opts.harness].label} is no longer installed.`,
		);
	const launch: HarnessLaunch = selected || {
		command: descriptor.companionBinary
			? descriptor.binary
			: (opts.binaryPath ?? descriptor.binary),
		args: descriptor.companionBinary ? [] : (opts.launchArgs ?? []),
		env: {},
		shipped: false,
		source: "own",
		version: null,
		adapter: null,
	};
	const companionPath =
		launch.companionPath ??
		(descriptor.companionBinary
			? (opts.binaryPath ?? resolveOnPath(descriptor.companionBinary))
			: null);
	const host = opts.hostEnv ?? process.env;
	const stored = Object.fromEntries(
		Object.entries(opts.env ?? {}).filter(
			(e): e is [string, string] => e[1] !== undefined,
		),
	);
	const customKey = HARNESS_REGISTRY[opts.harness]?.customModelEnvKey;
	const planned = planLaunch({
		agent: opts.harness,
		...(opts.accessLevel ? { level: opts.accessLevel } : {}),
		policy: opts.policy ?? prismalensLaunchPolicy(),
		launch: {
			command: launch.command,
			args: launch.args,
			env: launch.env,
			pathDirs: launch.pathDirs,
			shipped: launch.shipped || launch.source === "managed",
			...(companionPath ? { companionPath } : {}),
		},
		cwd: opts.cwd,
		runDir: opts.runDir,
		hostEnv: host,
		stored,
		...(opts.customModel && opts.model && customKey
			? { overrides: { [customKey]: opts.model } }
			: {}),
		...(opts.permissionServer
			? { permissionServer: opts.permissionServer }
			: {}),
		...(opts.unattended ? { unattended: true } : {}),
		...(opts.gateway
			? {
					gateway: {
						url: opts.gateway.url,
						token: opts.gateway.token,
						name: opts.gateway.serverName,
					},
				}
			: {}),
		...(opts.subagentLimits ? { subagents: opts.subagentLimits } : {}),
		...(opts.instanceHome ? { instanceHome: opts.instanceHome } : {}),
		agentVersion: launch.version,
		...cleanProfileInput(opts),
		...(opts.shared?.runFile ? { runFile: opts.shared.runFile } : {}),
		descriptor: {
			...AGENT_REGISTRY[opts.harness],
			...descriptor,
			...(launch.source === "managed" && !launch.adapter && launch.args.length
				? { acpArgs: () => [] }
				: {}),
		},
	});
	const plan = leaveOutside(planned, {
		agent: opts.harness,
		cwd: opts.roots?.cwd ?? opts.cwd,
		runDir: opts.runDir,
		...(opts.outsideAddresses ? { addresses: opts.outsideAddresses } : {}),
		...(opts.gateway ? { ours: [opts.gateway.serverName] } : {}),
	});
	writeLaunchFiles(plan);
	return {
		env: opts.gateway
			? directToThisComputer(plan.env, [
					new URL(opts.gateway.url).hostname.replace(/^\[|\]$/g, ""),
				])
			: plan.env,
		args: plan.args,
		runEnv: plan.runEnv,
		launch,
		...(descriptor.adapterPackage && !launch.shipped
			? { adapterPath: launch.command }
			: {}),
		...((opts.cleanProfile || plan !== planned) && plan.sessionMeta
			? { sessionMeta: plan.sessionMeta }
			: {}),
		...(plan.sessionRules ? { sessionRules: plan.sessionRules } : {}),
		...(plan.refusalEndsTurn ? { refusalEndsTurn: true as const } : {}),
		...(plan.startCheck ? { startCheck: plan.startCheck } : {}),
	};
}

/** A return waits this long for work the reopened agent starts on its own, before it sends anything. */
const RETURN_SETTLE_MS = 1_000;
/** A start snapshot must capture the worktree before the agent can edit it (#1101). */
const TURN_START_SNAPSHOT_MS = 2_000;
const TURN_END_SNAPSHOT_MS = 15_000;
/** A prompt's body is stored within this, or it goes out unrecorded: a hung store never holds the run or its Stop (#1166). */
const TURN_INPUT_MS = 5_000;
/** A `message_received` names only uuid message ids, as its schema holds. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a run waits after `session/new` for the agent's first gateway request. */
const GATEWAY_CONFIRM_MS = 5_000;

/**
 * The session `_meta`: the row's own, each system-prompt text appended, and, when the run
 * reads them, Claude's own messages by name (#1180 §3.1).
 */
function sessionMetaOf(
	row: Record<string, unknown> | undefined,
	append: readonly string[],
	raw: readonly { type: string; subtype?: string }[],
): Record<string, unknown> | undefined {
	let meta = (row ?? {}) as Parameters<typeof mergeConfigPatch>[0];
	if (append.length)
		meta = { ...meta, systemPrompt: { append: append.join("\n\n") } };
	if (raw.length)
		meta = mergeConfigPatch(meta, {
			claudeCode: { emitRawSDKMessages: raw.map((r) => ({ ...r })) },
		});
	return Object.keys(meta).length ? meta : row;
}

/** Whether the agent's CLI reads its MCP servers over stdin; false when it is older or its version can't be read. */
async function takesServersOverStdin(
	facts: HarnessDescriptor["facts"],
	cli: { path?: string; version: string | null; env: Record<string, string> },
): Promise<boolean> {
	const since = facts?.serversOverStdin?.value.since;
	return !!since && cliReaches(since, cli);
}

async function cliReaches(
	since: string,
	cli: { path?: string; version: string | null; env: Record<string, string> },
): Promise<boolean> {
	if (!cli.path) return false;
	const version =
		cli.version ?? (await versionOf(cli.path, undefined, cli.env));
	return !!version && (compareVersions(version, since) ?? -1) >= 0;
}

/** A session-opening request with each `pl-*` server reduced to its name and type (§3.3 sinks). */
function withoutSharedDefs(line: string): string {
	if (!line.includes('"pl-')) return line;
	try {
		const msg = JSON.parse(line) as { params?: { mcpServers?: unknown } };
		const servers = msg.params?.mcpServers;
		if (!Array.isArray(servers)) return line;
		msg.params = {
			...msg.params,
			mcpServers: servers.map((s) =>
				s &&
				typeof s === "object" &&
				String((s as { name?: unknown }).name).startsWith("pl-")
					? {
							name: (s as { name: string }).name,
							type: (s as { type?: string }).type ?? "stdio",
						}
					: s,
			),
		};
		return JSON.stringify(msg);
	} catch {
		return line;
	}
}

/** `turn` after its first step, which is what sends the prompt. */
async function* resumed<T>(
	turn: AsyncGenerator<T>,
	first: IteratorResult<T>,
): AsyncGenerator<T> {
	if (first.done) return;
	yield first.value;
	yield* turn;
}

export async function* runInvestigation(
	opts: RunInvestigationOptions,
): AsyncGenerator<CanonicalEvent> {
	const secrets = requestedSecrets([
		...(opts.secrets ?? []),
		...(opts.shared?.hidden ?? []),
	]);
	if (!secrets.length) {
		for await (const ev of runSession(opts)) yield shortRaw(ev);
		return;
	}
	// A requested or shared secret never reaches an event or the host log, even split across chunks.
	const stderr = opts.onHarnessStderr;
	const chunks = new StreamScrubber(secrets);
	const scrubbed: RunInvestigationOptions = {
		...opts,
		...(stderr
			? {
					onHarnessStderr: (c) => {
						for (const [out] of chunks.push([c])) stderr(out ?? "");
					},
				}
			: {}),
	};
	const events = new RecordScrubber<CanonicalEvent>(secrets, eventChannel);
	try {
		for await (const ev of runSession(scrubbed)) {
			const out = events.push(shortRaw(redactEvent(ev, secrets)));
			// Anything else may wait on the person, so it goes out with all before it.
			yield* CARRIED_EVENTS.has(ev.kind) ? out : [...out, ...events.flush()];
		}
		yield* events.end();
	} finally {
		if (stderr) for (const [out] of chunks.end()) stderr(out ?? "");
	}
}

/** The streamed kinds a split value can span; any other releases every event held (§3.3). */
const CARRIED_EVENTS: ReadonlySet<CanonicalEvent["kind"]> = new Set([
	"agent_step",
	"thought",
	"harness_tool_call",
	"tool_result",
]);

/** An event's values, with the agent's words and its thoughts each read as one text; its schema values are kept. */
function eventChannel(
	e: CanonicalEvent,
	path: readonly (string | number)[],
): string | null {
	const v = path.reduce<unknown>(
		(o, k) => (o as Record<string | number, unknown> | null)?.[k],
		e,
	);
	if (typeof v === "string" && keptSchemaValue(path, v)) return null;
	if (path.length === 1 && path[0] === "text")
		return e.kind === "agent_step"
			? "message"
			: e.kind === "thought"
				? "thought"
				: "";
	return "";
}

/** One transcript line; `held` is `parsed` as the scrubber released it. */
interface WireRecord {
	t: number;
	d: "in" | "out";
	m: string;
	parsed: unknown;
	held: unknown;
}

function parseWire(line: string): unknown {
	try {
		return JSON.parse(line) as unknown;
	} catch {
		return line;
	}
}

function hasNonTextContent(chunk: unknown): boolean {
	if (Array.isArray(chunk)) return chunk.some(hasNonTextContent);
	if (!chunk || typeof chunk !== "object") return false;
	const block = chunk as Record<string, unknown>;
	return block.type !== "text" && !!(block.data || block.uri || block.resource);
}

/** An inbound record's values, with message and thought chunks each read as one text. */
function wireChannel(
	r: WireRecord,
	path: readonly (string | number)[],
): string | null {
	if (r.d === "out" || path[0] !== "held") return null;
	const update = (
		r.parsed as {
			params?: { update?: { sessionUpdate?: unknown; toolCallId?: string } };
		} | null
	)?.params?.update;
	const kind = update?.sessionUpdate;
	const text = path.slice(-2).join(".") === "content.text";
	if (text && kind === "agent_message_chunk") return "message";
	if (text && kind === "agent_thought_chunk") return "thought";
	// Content blocks can span calls. Terminal streams interleave, so join their chunks by call id.
	if (kind === "tool_call" || kind === "tool_call_update") {
		if (text) return "tool";
		const field = path.slice(-3).join(".");
		if (
			field === "_meta.terminal_output_delta.data" ||
			field === "_meta.terminal_output.data"
		)
			return `tool:${update?.toolCallId ?? ""}`;
	}
	return "";
}

type FirstMessage = Pick<
	RunInvestigationOptions,
	"brief" | "origin" | "attachments" | "messageContext"
> & { messageId?: string; sentNow?: boolean };

function openingMessage(
	adapter: AcpAdapter,
	opts: FirstMessage,
	via?: Extract<CanonicalEvent, { kind: "operator_message" }>["via"],
) {
	return adapter.operatorMessage(
		opts.brief?.trim() ?? "",
		opts.sentNow ? "now" : "queue",
		false,
		undefined,
		refsOf(opts.attachments),
		undefined,
		opts.messageId,
		via,
		opts.messageContext,
		undefined,
		opts,
	);
}

async function* runSession(
	opts: RunInvestigationOptions,
): AsyncGenerator<CanonicalEvent> {
	const ends: (() => void)[] = [];
	try {
		yield* sessionRun(opts, ends);
	} finally {
		for (const end of ends) end();
	}
}

async function* sessionRun(
	opts: RunInvestigationOptions,
	/** Run once the session is over, however it ended. */
	ends: (() => void)[],
): AsyncGenerator<CanonicalEvent> {
	const descriptor = opts.descriptor ?? HARNESS_REGISTRY[opts.harness];
	/** A turn's error as its event: the provider stop it was, or a refusal no rule names (#1334 L3-03). */
	const stopError = (
		end: Extract<TurnEnd, { error: string }>,
		agent: string,
	) => {
		const [message, failure] = plainStop(end.error, end.failure, agent);
		// A refusal some rule classified after all (a rejected key) keeps that stop's route.
		return adapter.error(message, failure, undefined, !failure && end.refused);
	};
	const level = opts.toolFree
		? "supervised"
		: (opts.accessLevel ?? DEFAULT_ACCESS_LEVEL);
	const access = resolveAccess(opts.harness, level);
	// A follow-up on a run from before permission levels keeps the session's mode and shows every ask (#673 w21).
	// A level the registry sets in launch config lives outside the session: a launch without it asks nothing (#1334).
	let keepMode =
		!!opts.resume?.sessionId &&
		!opts.accessLevel &&
		!opts.agentMode &&
		!opts.toolFree &&
		!access.sessionRules;
	// The level asks are answered at: a run lowered to a narrower level answers at that one.
	let answerLevel: AccessLevel = keepMode ? "supervised" : level;
	let ranAt = level;
	const standing: Allowed | undefined = opts.allowances && {
		cwd: opts.cwd,
		now: opts.allowances,
	};
	const policies = new Map<AccessLevel, PermissionPolicy>();
	const answerAt = (at: AccessLevel): PermissionPolicy => {
		const known = policies.get(at);
		if (known) return known;
		const made = levelPolicy(
			at,
			{ policy: opts.permission ?? denyAllPolicy },
			{
				unattended: !!opts.unattended,
				reviewer: autoReviewer,
				folder: (): ThreadFolder =>
					sessionFolder(opts, session.takesDirectories),
				...(opts.waitForAsks ? { waitForAsks: true } : {}),
				...(opts.gateway ? { gateway: opts.gateway } : {}),
				...(opts.alwaysAllow?.length ? { remembered: opts.alwaysAllow } : {}),
				...(standing ? { allowed: standing } : {}),
			},
		);
		policies.set(at, made);
		return made;
	};
	const askedMode = opts.agentMode ?? access.mode ?? null;
	let fidelity = buildRunFidelity(
		opts.harness,
		{ id: opts.model, source: opts.modelSource },
		askedMode ?? NO_MODE_KEY,
		access.mechanism,
		opts.runtimeNote,
	);
	let prepared: ReturnType<typeof prepareRunEnv>;
	try {
		prepared = prepareRunEnv({
			...opts,
			...(access.sessionRules && !keepMode
				? { permissionServer: await permissionServer() }
				: {}),
			requireAdapter: true,
			...(keepMode ? { accessLevel: undefined } : { accessLevel: level }),
		});
	} catch (error) {
		if (!opts.resume)
			yield openingMessage(
				new AcpAdapter({
					runId: opts.runId,
					branchId: "run",
					seqStart: opts.seqStart,
				}),
				opts,
			);
		throw error;
	}
	const {
		env,
		args,
		launch,
		runEnv,
		adapterPath,
		sessionMeta: cleanMeta,
		sessionRules: rulesPlan,
		refusalEndsTurn,
		startCheck,
	} = prepared;
	const keyed = apiKeyIn(env, HARNESS_REGISTRY[opts.harness]?.providerKeys);
	const reservedBy = opts.gateway
		? userServerByOurName(opts.harness, opts.hostEnv ?? process.env, opts.cwd)
		: null;
	const transcript =
		opts.transcriptFile ?? join(opts.runDir, "transcript.jsonl");
	mkdirSync(dirname(transcript), { recursive: true });
	// session/new carries the gateway bearer; the transcript never stores it (#848).
	// Nor the GitHub token values the agent's env holds (#1020).
	const hidden = requestedSecrets([
		...injectedSecrets(env, [opts.gateway?.token]),
		...(opts.secrets ?? []),
		...(opts.shared?.hidden ?? []),
	]);
	const adapter = new AcpAdapter({
		runId: opts.runId,
		branchId: "run",
		outputSecrets: secretForms(hidden),
		...(opts.seqStart !== undefined ? { seqStart: opts.seqStart } : {}),
	});
	const write = (r: WireRecord): void => {
		const m = r.held === r.parsed ? r.m : JSON.stringify(r.held);
		try {
			appendFileSync(transcript, `${JSON.stringify({ t: r.t, d: r.d, m })}\n`);
		} catch {}
	};
	// Inbound records are scrubbed as one stream, so a value split across lines is caught (§3.3).
	const inbound = new RecordScrubber<WireRecord>(hidden, wireChannel);
	ends.push(() => {
		for (const r of inbound.end()) write(r);
	});
	const wire = (direction: "in" | "out", line: string): void => {
		const m = redactLine(
			direction === "out" ? withoutSharedDefs(line) : line,
			hidden,
		);
		// Parsed after redactLine, so the scrubber only has values split across records left.
		const parsed = direction === "in" ? parseWire(m) : null;
		for (const r of inbound.push({
			t: Date.now(),
			d: direction,
			m,
			parsed,
			held: parsed,
		}))
			write(r);
	};

	const offer = opts.gateway
		? gatewayOffer(opts.gateway, descriptor.gatewayDelivery)
		: null;
	const sharedServers = opts.shared?.servers ?? [];
	const sharedNames = new Set(sharedServers.map((s) => s.name));
	// A run-file row reads every shared server from its file (`prepareRunEnv`), never from ACP.
	const fromFile = descriptor.gatewayDelivery === "mcp-config-file";
	/** The shared servers the session was handed; history records these. */
	let sharedSent: string[] | null = fromFile
		? Object.keys(opts.shared?.runFile?.servers ?? {})
		: null;
	const sentOf = <T extends { name: string }>(picked: T[]): T[] => {
		if (!fromFile)
			sharedSent = picked.map((s) => s.name).filter((n) => sharedNames.has(n));
		return picked;
	};
	const mcpServers = offer
		? (caps: Parameters<typeof offer.pick>[0]) =>
				sentOf(offer.pick(caps, sharedServers))
		: sharedServers.length && !fromFile
			? (caps: Parameters<ReturnType<typeof gatewayOffer>["pick"]>[0]) =>
					sentOf(
						sharedServers.filter((s) => caps?.http === true || !("type" in s)),
					)
			: null;
	// Read while the agent starts, so an own install's version adds no wait.
	const serversOverStdin = mcpServers
		? takesServersOverStdin(descriptor.facts, {
				path: runEnv.companionPath,
				version: launch.version,
				env,
			})
		: Promise.resolve(false);
	const row = HARNESS_REGISTRY[opts.harness];
	const takesMidTurn =
		opts.queue?.midTurn && row?.facts?.midTurn
			? cliReaches(row.facts.midTurn.value.since, {
					path: runEnv.companionPath ?? launch.command,
					version: launch.version,
					env,
				})
			: Promise.resolve(false);
	const inSystemPrompt = row?.facts?.systemPromptVia?.value === "claude-meta";
	const reportsInit = row?.loadoutReport === "claude-sdk-init";
	// An agent with a system-prompt slot takes the set's instructions there; any other, in its first prompt.
	const sharedText = opts.shared?.instructions ?? null;
	let sharedTextOwed = !!sharedText && !inSystemPrompt;
	const sentRevision = sharedText && opts.shared ? opts.shared.revision : "";
	// A compaction rebuilds Claude's system prompt from the set this session was given (§3.3).
	const compactedTo = () =>
		inSystemPrompt && opts.shared ? { sharedRevision: sentRevision } : {};
	let midTurn: MidTurn | null = null;
	let loadout: Parameters<typeof adapter.agentLoadout>[0] | null = null;
	let loadoutSent = false;
	/** The session's `agent_loadout`, once, as soon as Claude's init has arrived; its seq is taken here. */
	const loadoutDue = (): CanonicalEvent | null => {
		if (!loadout || loadoutSent) return null;
		loadoutSent = true;
		return adapter.agentLoadout(loadout);
	};
	// The run's ask policy decides: an unattended run declines at once (#1024).
	const elicit = (
		ask: ElicitationAsk,
		ctx: { askId: string; signal: AbortSignal },
	): { timeoutMs: number; outcome: Promise<HeldOutcome> } | HeldOutcome => {
		if ((opts.unattended && !opts.waitForAsks) || !opts.elicit)
			return { outcome: "unattended" };
		// A held ask's 0 is no window.
		const timeoutMs =
			askWindow(
				opts.questionTimeoutMs === undefined
					? QUESTION_ASK_TIMEOUT_MS
					: opts.questionTimeoutMs,
				opts.limits?.wallClockMs,
				Date.now() - spawnedAt,
			).timeoutMs ?? 0;
		return {
			timeoutMs,
			outcome: opts.elicit(ctx.askId, ask, { signal: ctx.signal, timeoutMs }),
		};
	};
	const linkOpts = (): PromptLink => ({
		dir:
			opts.attachmentsDir && session.takesDirectories
				? opts.attachmentsDir
				: null,
		regroupsLinks: !!descriptor.facts?.regroupsLinks?.value,
	});
	// Auto can fall back to a mode with no reviewer, so this reads the mode the session is in.
	const autoReviewer = (): AutoReviewer => {
		const own = HARNESS_REGISTRY[opts.harness]?.autoReviewer;
		return own && session.currentMode === own.mode
			? { by: "agent" }
			: {
					by: "rules",
					folder: threadFolder(
						opts.cwd,
						(session.takesDirectories && opts.roots?.cwd) || opts.cwd,
					),
				};
	};
	/** The calls this run asked about, and what each open one said it does. */
	const askedCalls = new Set<string>();
	const openCalls = new Map<
		string,
		NonNullable<PermissionRequest["toolCall"]>
	>();
	/** Notes a call; returns it once it ran though the level needed an ask. */
	const ranUnasked = (
		u: Record<string, unknown>,
	): NonNullable<PermissionRequest["toolCall"]> | null => {
		const id = u.toolCallId;
		if (typeof id !== "string") return null;
		const call: Record<string, unknown> = openCalls.get(id) ?? {
			toolCallId: id,
		};
		for (const key of ["title", "kind", "rawInput", "locations", "content"])
			if (u[key] != null) call[key] = u[key];
		openCalls.set(id, call);
		if (u.status !== "completed" && u.status !== "failed") return null;
		openCalls.delete(id);
		if (u.status === "failed" || askedCalls.has(id)) return null;
		const state: LevelState = {
			level: answerLevel,
			reviewer: autoReviewer(),
			folder: sessionFolder(opts, session.takesDirectories),
			unattended: !!opts.unattended,
			...(opts.waitForAsks ? { waitForAsks: true } : {}),
		};
		return neededAsk(state, call, opts.alwaysAllow, standing) ? call : null;
	};
	// The launcher's wall clock starts at spawn, in open().
	let spawnedAt = Date.now();
	const session = new AcpSession({
		sessionFailure: descriptor.facts?.sessionFailure?.value,
		promptsJoin: row?.facts?.midTurn?.value.by === "prompt",
		terminalOutputDelta: descriptor.facts?.terminalOutputDelta?.value,
		...(refusalEndsTurn ? { backgroundSubagents: true } : {}),
		command: launch.command,
		args,
		cwd: opts.cwd,
		...(opts.roots || opts.attachmentsDir
			? {
					roots: {
						cwd: opts.roots?.cwd ?? opts.cwd,
						additional: [
							...(opts.roots?.additional ?? []),
							...(opts.attachmentsDir ? [opts.attachmentsDir] : []),
						],
					},
				}
			: {}),
		...(opts.elicit ? { elicit } : {}),
		env,
		limits: opts.limits,
		...(opts.onSpawn ? { onSpawn: opts.onSpawn } : {}),
		permission: opts.toolFree
			? toolFreePolicy
			: (req, ctx) => {
					if (req.toolCall?.toolCallId) askedCalls.add(req.toolCall.toolCallId);
					return answerAt(answerLevel)(req, ctx);
				},
		// An ask never outlives the launcher's kill: its window ends a minute before (#673 w21).
		askWindow: () =>
			askWindow(
				opts.askTimeoutMs === undefined ? ASK_TIMEOUT_MS : opts.askTimeoutMs,
				opts.limits?.wallClockMs,
				Date.now() - spawnedAt,
			),
		sessionMeta: serversOverStdin.then(async (overStdin) => {
			const onStop = opts.subagentLimits?.onStop;
			const rowMeta = descriptor.sessionMeta?.({
				...(onStop ? { subagentsOnStop: onStop } : {}),
				...(overStdin ? { serversOverStdin: true } : {}),
			});
			return sessionMetaOf(
				cleanMeta
					? mergeConfigPatch(
							(rowMeta ?? {}) as Parameters<typeof mergeConfigPatch>[0],
							cleanMeta as Parameters<typeof mergeConfigPatch>[1],
						)
					: rowMeta,
				inSystemPrompt && sharedText ? [sharedText] : [],
				[
					...(reportsInit && opts.shared ? [CLAUDE_INIT] : []),
					...(reportsInit && (await takesMidTurn) ? CLAUDE_SIGNALS : []),
				],
			);
		}),
		...authenticateOf(descriptor, env),
		initTimeoutMs: opts.initTimeoutMs,
		promptTimeoutMs: opts.promptTimeoutMs,
		onWire: wire,
		onStderr: opts.onHarnessStderr,
		...(opts.resume?.sessionId
			? {
					resume: {
						sessionId: opts.resume.sessionId,
						...(opts.resume.known ? { known: opts.resume.known } : {}),
						fresh: !!opts.resume.fresh,
						needReplay: !!opts.resume.back?.delta,
					},
				}
			: opts.resume?.fork
				? { resume: { fork: opts.resume.fork, fresh: !!opts.resume.fresh } }
				: {}),
		...(mcpServers ? { mcpServers } : {}),
		onMainUpdate: (u) => {
			if (!parentToolUseOf(u._meta)) midTurn?.note(u);
		},
		onExtNotification: (method: string, params: unknown) => {
			if (method !== CLAUDE_SDK_MESSAGE) return;
			const init = !loadout && reportsInit ? initOf(params) : null;
			if (init && opts.shared)
				loadout = {
					profile: opts.shared.profile,
					cwd: opts.cwd,
					fingerprint: opts.shared.fingerprint,
					items: initItems(init),
				};
			const signal = claudeSignal(params);
			if (signal) midTurn?.signal(signal);
		},
		onDrift: (drift) => {
			wire("in", JSON.stringify({ drift }));
			opts.onHarnessDrift?.(
				`harness drift: ${drift.method} ${drift.field}=${JSON.stringify(drift.value)} (unknown to ACP SDK 1.9.0; passed through)`,
			);
		},
	});

	const label = HARNESS_REGISTRY[opts.harness]?.label ?? descriptor.binary;
	// A sub-agent left without the level's rules, a lost event stream or a call that ran unasked ends the run.
	let levelFailed: Error | null = null;
	const failLevel = (error: Error): void => {
		levelFailed ??= error;
		session.stop(error);
	};
	let responded = false;
	/** The messages of the turn that runs, until the agent shows it goes on after them. */
	let unshown: string[] = [];
	const wentOn = (): void => {
		// What the last turn's agent still sends before this prompt goes out says nothing about it.
		if (!unshown.length || !promptWent) return;
		opts.queue?.wentOn?.(unshown);
		unshown = [];
	};
	/** The context the agent last reported, and whether PrismaLens's own compact turn runs (#1024). */
	let lastUsed: number | undefined = opts.resume?.compact?.before;
	/** The session's cumulative cost and model, as the agent last reported them (#1101). */
	let lastCost: RunUsage["cost"];
	let lastModel: string | undefined;
	let lastQuota: string | null = null;
	let compacting = false;
	let autoCompactFrom: number | undefined;
	/** The run's mode once set; the agent may not leave it (#673 w7-4). */
	let heldMode: string | null = null;
	let lastCall: { title?: string; toolCallId?: string } | null = null;
	/** Update kinds unknown to the SDK already shown once this run. */
	const unknownSeen = new Set<string>();
	/** A mode the agent would not leave: refused once, not again on every update. */
	let stuckIn: string | null = null;
	/** Asks the agent back into the run's mode and shows the refusal; the run goes on either way. */
	const holdMode = async function* (
		held: string,
	): AsyncGenerator<CanonicalEvent> {
		const left = session.currentMode;
		for (const flushed of adapter.flush()) yield flushed;
		const back = (await session.setMode(held)) && session.currentMode === held;
		stuckIn = back ? null : left;
		wire("in", JSON.stringify({ modeHeld: held, left, back }));
		yield adapter.permissionAnswer(newAskId(), "mode_kept", {
			title: lastCall?.title ?? `Switch to ${left}`,
			...(lastCall?.toolCallId ? { toolCallId: lastCall.toolCallId } : {}),
			kind: "switch_mode",
		});
	};
	const consume = async function* (
		items: AsyncGenerator<AcpStreamItem>,
	): AsyncGenerator<CanonicalEvent, TurnEnd> {
		for await (const item of items) {
			if (opts.signal?.aborted) session.stop(opts.signal.reason);
			const due = loadoutDue();
			if (due) yield due;
			if (item.kind === "update") {
				const u = item.update;
				// A sub-agent's words and state are its own: never the report's text, the run's usage or mode (#1025).
				const main = !item.sessionId && !parentToolUseOf(u._meta);
				if (
					main &&
					(u.sessionUpdate === "tool_call" ||
						u.sessionUpdate === "tool_call_update")
				) {
					responded = true;
					wentOn();
				}
				if (
					main &&
					(u.sessionUpdate === "agent_message_chunk" ||
						u.sessionUpdate === "agent_thought_chunk")
				) {
					const chunk = u.content;
					const says =
						!!flattenAcpContent(chunk).trim() || hasNonTextContent(chunk);
					if (says) wentOn();
					if (u.sessionUpdate === "agent_message_chunk") responded ||= says;
				}
				if (main && u.sessionUpdate === "usage_update") {
					const usage = parseUsageUpdate(u);
					if (usage) {
						lastUsed = usage.used;
						if (usage.cost) lastCost = usage.cost;
						opts.onUsage?.(usage);
					}
					const model = (u._meta as Record<string, unknown> | undefined)?.[
						"_claude/model"
					];
					if (typeof model === "string" && model) lastModel = model;
					// A window's state is recorded only when it changes (#1101).
					const read = quotaOf(u._meta);
					const quota = read
						? { ...read, ...(item.account ? { account: item.account } : {}) }
						: null;
					const key = quota ? JSON.stringify(quota) : null;
					if (quota && key !== lastQuota) {
						lastQuota = key;
						yield adapter.agentQuota(quota);
					}
				}
				// The agent compacted on its own; PrismaLens's own compact turn records itself.
				if (u.sessionUpdate === "compaction_update" && !compacting) {
					const status = (u as { status?: unknown }).status;
					const flushed = adapter.flushText();
					if (flushed) yield flushed;
					if (status === "in_progress") {
						autoCompactFrom = lastUsed;
						yield adapter.compaction("started", "agent_auto", {
							...(lastUsed !== undefined ? { before: lastUsed } : {}),
						});
					} else if (status === "completed" || status === "failed") {
						yield adapter.compaction(
							status === "completed" ? "completed" : "failed",
							"agent_auto",
							{
								...(autoCompactFrom !== undefined
									? { before: autoCompactFrom }
									: {}),
								...(lastUsed !== undefined && lastUsed !== autoCompactFrom
									? { after: lastUsed }
									: {}),
								// A sub-agent's compaction rebuilds no system prompt of this session.
								...(status === "completed" && main ? compactedTo() : {}),
							},
						);
						autoCompactFrom = undefined;
					}
				}
				const unasked =
					startCheck &&
					!levelFailed &&
					(u.sessionUpdate === "tool_call" ||
						u.sessionUpdate === "tool_call_update")
						? ranUnasked({ ...u })
						: null;
				if (unasked)
					failLevel(
						new Error(
							`${label} ran "${unasked.title ?? unasked.kind}" without asking, though this thread is at ${ACCESS_LEVEL_LABEL[answerLevel]}. PrismaLens stopped the run; the work so far is kept. Continue to go on.`,
						),
					);
				if (u.sessionUpdate === "tool_call")
					lastCall = { title: u.title, toolCallId: u.toolCallId };
				if (
					main &&
					u.sessionUpdate === "available_commands_update" &&
					opts.onCommands
				) {
					const commands = parseAgentCommands(u);
					if (commands) opts.onCommands(commands);
				}
				// An update kind the SDK does not know is a plain row: its first, and any with words.
				if (
					typeof u.sessionUpdate === "string" &&
					!isKnownUpdate(u.sessionUpdate)
				) {
					const said = flattenAcpContent((u as { content?: unknown }).content);
					if (said || !unknownSeen.has(u.sessionUpdate)) {
						unknownSeen.add(u.sessionUpdate);
						for (const flushed of adapter.flush()) yield flushed;
						yield adapter.agentDrift({
							update: u.sessionUpdate.slice(0, 100),
							...(said ? { text: said.slice(0, 4000) } : {}),
						});
					}
				}
				for (const ev of adapter.events(u, item.sessionId)) {
					yield ev;
				}
				// An agent can switch with no ask, so the mode update is the only sign (#673 w7-4).
				if (
					heldMode &&
					!item.sessionId &&
					(u.sessionUpdate === "current_mode_update" ||
						u.sessionUpdate === "config_option_update") &&
					session.currentMode !== heldMode &&
					session.currentMode !== stuckIn
				)
					yield* holdMode(heldMode);
			} else if (item.kind === "permission_asked") {
				openAsks.add(item.askId);
				for (const flushed of adapter.flush()) yield flushed;
				const window = item.window ?? {
					timeoutMs:
						opts.askTimeoutMs === undefined
							? ASK_TIMEOUT_MS
							: opts.askTimeoutMs,
					clamped: false,
				};
				const facts = factsOfAsk(item.request.toolCall, opts);
				yield adapter.permissionAsk(
					item.askId,
					item.request.toolCall,
					window.timeoutMs === null
						? null
						: new Date(Date.now() + window.timeoutMs),
					window.clamped,
					item.request.sessionId,
					item.request.options,
					item.why,
					facts,
				);
			} else if (item.kind === "permission") {
				wire(
					"in",
					JSON.stringify({
						permission: item.request.toolCall,
						askId: item.askId,
						allowed: item.allowed,
						outcome: item.outcome,
						why: item.why,
						warn: item.warn,
					}),
				);
				if (item.warn) opts.onPolicyWarning?.(item.warn);
				if (item.sync) {
					for (const flushed of adapter.flush()) yield flushed;
				}
				openAsks.delete(item.askId);
				midTurn?.look();
				if (!item.allowed && REFUSALS.has(item.outcome))
					lastRefusal = item.outcome;
				// ACP's refusal carries no words. The turn stops here, before the agent can answer a
				// bare no, and goes on with the refusal and the reason in one message.
				if (item.reason) {
					sendNow.push(declinedLine(item.reason, item.request.toolCall));
					session.cancel();
				}
				yield adapter.permissionAnswer(
					item.askId,
					item.outcome,
					item.sync ? item.request.toolCall : undefined,
					{ reason: item.reason, allowanceId: item.allowanceId },
				);
			} else if (item.kind === "elicit_asked") {
				const flushed = adapter.flushText();
				if (flushed) yield flushed;
				openElicits.add(item.askId);
				yield adapter.askOpened(elicitedAsk(item));
			} else if (item.kind === "elicit_closed") {
				openElicits.delete(item.askId);
				if (
					item.closed.outcome === "declined" ||
					item.closed.outcome === "expired"
				)
					lastRefusal = "skipped";
				midTurn?.look();
				yield adapter.askClosed(
					item.askId,
					item.closed.outcome,
					"answer" in item.closed ? item.closed.answer : undefined,
				);
			} else if (item.kind === "nudge") {
				yield* joinedRows();
				yield* recordQueued();
			} else if (item.kind === "harness_tool_call") {
				responded = true;
				wentOn();
				if (opts.gateway && shown(`call:${item.call.callId ?? item.call.at}`))
					yield adapter.harnessToolCall(
						opts.gateway.serverName,
						item.call,
						toolsTurn,
					);
			} else if (item.kind === "harness_artifact") {
				if (!shownPages.has(item.artifact.id)) {
					shownPages.add(item.artifact.id);
					yield adapter.artifactPublished(item.artifact);
				}
			} else if (item.kind === "done") {
				for (const flushed of adapter.flush()) yield flushed;
				return {
					stop: item.stopReason,
					...(item.forced ? { forced: true as const } : {}),
					...(item.usage ? { usage: item.usage } : {}),
				};
			} else {
				for (const flushed of adapter.flush()) yield flushed;
				return {
					error: item.message,
					...(item.failure ? { failure: item.failure } : {}),
					...(item.refused ? { refused: true as const } : {}),
					...(item.forced ? { forced: true as const } : {}),
				};
			}
		}
		return { error: "harness stream ended without a stop reason" };
	};

	const sendNow: SteerLine[] = [];
	/** How the last ask this turn was refused; a person's stop is not a refusal. */
	let lastRefusal: string | null = null;
	const openAsks = new Set<string>();
	const openElicits = new Set<string>();
	/** The messages the next prompt carries: recorded once it went out, or once it never will. */
	let unsentRows: OperatorRow[] = [];
	const settleRows = function* (sent: boolean): Generator<CanonicalEvent> {
		const rows = unsentRows;
		unsentRows = [];
		for (const row of rows) {
			// The queue has it again: it isn't said until it goes.
			if (!sent && row.messageId && row.messageId === claimed) continue;
			if (sent) adapter.turnIsFor(row.messageId);
			yield { ...row, delivered: sent };
		}
	};
	// Ids of the delivered lines the next turn carries; its non-cancelled stop is their receipt (#1179).
	let carried: string[] = [];
	/** The message the queue gave this run, until a turn that carried it has ended. */
	let claimed: string | null = null;
	const claimNext = async (): Promise<SteerLine | null> => {
		const line = (await opts.queue?.claim()) ?? null;
		claimed = line?.id ?? null;
		return line;
	};
	const turnEndOf = (
		end: TurnEnd,
		sent: boolean,
		command = false,
	): QueueTurnEnd => ({
		sent,
		outcome:
			"error" in end ? "failed" : end.stop === "cancelled" ? "stopped" : "done",
		// Known of a prompt its program ended itself: not of a command, nor of a program that was killed.
		...(sent &&
		"stop" in end &&
		end.stop === "cancelled" &&
		!end.forced &&
		!command &&
		row?.facts?.midTurn?.value.kept
			? { kept: true }
			: {}),
		...("error" in end && end.failure ? { failure: end.failure } : {}),
	});
	/** A claimed message no turn carried after all goes back. */
	const settleClaim = async (end: TurnEnd): Promise<void> => {
		if (!claimed) return;
		const ids = [claimed];
		carried = carried.filter((id) => id !== claimed);
		claimed = null;
		await opts.queue?.ended(ids, turnEndOf(end, false));
	};
	/** The rows of messages that went into the running turn, once the agent read them or can't say. */
	const joinedRows = function* (): Generator<CanonicalEvent> {
		const lines = midTurn?.rows() ?? [];
		if (lines.length) yield* adapter.flush();
		for (const line of lines)
			yield adapter.midTurnMessage(
				line.text,
				line.id,
				refsOf(line.attachments),
				line.context,
				line,
				line.wentOn,
			);
	};
	const recordQueued = function* (): Generator<CanonicalEvent> {
		for (const line of opts.steer?.queued?.() ?? [])
			if (line.id)
				yield adapter.messageQueued(
					line.id,
					line.text,
					refsOf(line.attachments),
					line.context,
					undefined,
					line,
				);
		for (const c of opts.steer?.changes?.() ?? [])
			yield adapter.messageChanged(c.id, c.text);
	};
	const elicitedAsk = (
		item: Extract<AcpStreamItem, { kind: "elicit_asked" }>,
	): PendingAsk => ({
		askId: item.askId,
		threadId: opts.runId,
		kind: item.ask.kind,
		requiresHost: false,
		source: adapter.askSource(item.sessionId),
		title: item.ask.title,
		openedAt: new Date().toISOString(),
		...(item.expiresAt ? { expiresAt: item.expiresAt.toISOString() } : {}),
		...(item.ask.kind === "question"
			? { questions: item.ask.questions }
			: { input: { schema: item.ask.schema } }),
	});
	/**
	 * What the run leaves behind on any end (#820): an ask it never heard back on
	 * reads stopped, and a message it never read, not delivered.
	 */
	const shownPages = new Set<string>();
	const seen = new Set<string>();
	/** True the first time `key` is seen this run. */
	const shown = (key: string): boolean => !seen.has(key) && !!seen.add(key);
	const toolsSummary = function* (): Generator<CanonicalEvent> {
		unCalled?.();
		unPublished?.();
		opts.gateway?.closeRecording?.();
		// What was acknowledged after the turn's last item was read is still recorded, once.
		const gw = opts.gateway;
		for (const call of gw?.callLog?.() ?? [])
			if (gw && call.callId && shown(`call:${call.callId}`))
				yield adapter.harnessToolCall(gw.serverName, call, toolsTurn);
		for (const page of gw?.artifacts?.() ?? [])
			if (!shownPages.has(page.id)) {
				shownPages.add(page.id);
				yield adapter.artifactPublished(page);
			}
		if (offer && opts.gateway && !summarized) {
			summarized = true;
			yield adapter.harnessTools(
				opts.gateway.serverName,
				toolsTurn,
				opts.gateway.connected(),
				opts.gateway.calls(),
				reservedBy,
			);
		}
	};
	let first: FirstMessage = opts;
	let firstPending = !opts.resume && !opts.opensFromQueue;
	// A recovery's text is PrismaLens's or already in the conversation, and a lone compaction has none.
	let resumePending =
		!!opts.resume &&
		!opts.opensFromQueue &&
		!opts.resume.via?.restart &&
		!opts.resume.compact?.only;
	const leftovers = function* (tools = true): Generator<CanonicalEvent> {
		if (firstPending) {
			firstPending = false;
			if (!claimed) yield openingMessage(adapter, first);
		}
		if (resumePending && opts.resume) {
			resumePending = false;
			const { text, mode, attachments, messageId, context, delivers } =
				opts.resume;
			yield adapter.operatorMessage(
				text,
				mode,
				false,
				undefined,
				refsOf(attachments),
				undefined,
				messageId,
				undefined,
				context,
				delivers,
				opts.resume,
			);
		}
		yield* settleRows(false);
		yield* joinedRows();
		for (const askId of openAsks)
			yield adapter.permissionAnswer(askId, abortOutcome(opts.signal));
		openAsks.clear();
		for (const askId of openElicits)
			yield adapter.askClosed(askId, abortOutcome(opts.signal));
		openElicits.clear();
		unsubscribe?.();
		unInterrupt?.();
		unQueued?.();
		midTurn?.close();
		unCancel?.();
		yield* adapter.endSubagents(!!opts.signal?.aborted);
		if (tools) yield* toolsSummary();
		for (const line of [...sendNow.splice(0), ...drain(opts.steer)])
			yield adapter.operatorMessage(
				line.text,
				"queue",
				false,
				undefined,
				refsOf(line.attachments),
				undefined,
				line.id,
				line.cause && {
					harness: opts.harness,
					model: lastModel ?? null,
					accessLevel: keepMode ? null : level,
					cause: line.cause,
				},
				line.context,
				undefined,
				line,
			);
	};
	const unsubscribe = opts.steer?.onNow((line) => {
		sendNow.push(line);
		session.cancel();
	});
	/** The turn the agent works on, or null between turns. */
	let working: number | null = null;
	/** Whether the turn under way sent its prompt. */
	let promptWent = false;
	/** A turn stopped before its prompt went out, when the agent has nothing to cancel yet. */
	let cutEarly = false;
	const unInterrupt = opts.queue?.onInterrupt((turnId) => {
		if (working !== turnId) return false;
		if (promptWent) session.cancel();
		else cutEarly = true;
		return true;
	});
	const unQueued = opts.steer?.onQueued?.(() => session.nudge());
	const unCancel = opts.subagents?.onCancel((sessionId) =>
		session.cancelSubagent(sessionId),
	);
	const toolsTurn: HarnessToolsTurn = opts.resume ? "follow-up" : "first";
	let summarized = false;
	const unCalled = opts.gateway?.onCall((c) =>
		session.inject({ kind: "harness_tool_call", call: c }),
	);
	const unPublished = opts.gateway?.onArtifact?.((artifact) =>
		session.inject({ kind: "harness_artifact", artifact }),
	);
	const onAbort = (): void => session.stop(opts.signal?.reason);
	if (opts.signal?.aborted) onAbort();
	else opts.signal?.addEventListener("abort", onAbort, { once: true });
	const modelVia =
		descriptor.modelVia ?? HARNESS_REGISTRY[opts.harness]?.modelVia;

	const rules = rulesPlan
		? new SessionRules(
				rulesPlan,
				opts.cwd,
				(error) => {
					const cause = new Error(`${label}: ${error.message}`);
					// An agent that exits on a provider stop takes its event stream with it.
					if (session.failing) levelFailed ??= cause;
					else failLevel(cause);
				},
				opts.signal,
				({ message, limit, seconds, at }) =>
					session.failTurn(message, {
						mode: limit
							? "usage_limit"
							: (classifyFailure(message)?.mode ?? "rate_limited"),
						retryAfterSeconds: seconds,
						...(at ? { retryAt: at.toISOString() } : {}),
					}),
			)
		: null;
	const startStop = new AbortController();
	const started: Promise<StartRefusal | null> = startCheck
		? checkStart(startCheck, {
				command: launch.command,
				args: launch.args,
				env,
				dir: join(opts.runDir, "start-check"),
				signal: opts.signal
					? AbortSignal.any([opts.signal, startStop.signal])
					: startStop.signal,
			})
		: Promise.resolve(null);
	try {
		spawnedAt = Date.now();
		await session.open();
		const enters = row?.facts?.midTurn?.value;
		if (
			enters &&
			opts.queue?.midTurn &&
			session.steerable &&
			(await takesMidTurn)
		)
			midTurn = new MidTurn(opts.queue.midTurn, {
				tells: enters.tells,
				keeps: (tool) =>
					enters.keeps.some((m) =>
						m.endsWith("*") ? tool.startsWith(m.slice(0, -1)) : tool === m,
					),
				images: session.takesImages,
				parts: (line) =>
					promptParts(
						withAddendum(
							withSender(markPlaces(line.text, line.attachments), line, true),
							line.context,
						),
						line.attachments,
						linkOpts(),
					),
				steer: (parts) => session.steer(parts),
				changed: () => session.nudge(),
				free: () =>
					session.takesMessage && !session.asking && !opts.signal?.aborted,
				stopped: () => session.stopping,
			});
		if (session.sessionId) {
			opts.onSession?.({
				sessionId: session.sessionId,
				loadSession: session.loadSession,
			});
		}
		const fresh: FreshSeed | null =
			session.reopen === "fresh" && opts.resume?.fresh
				? await opts.resume.fresh()
				: null;
		// A fresh session has no mode to keep: it takes the run's level, supervised when it named none.
		if (session.reopen === "fresh") keepMode = false;
		// Only a request with the run's token proves the agent loaded our server (OBJ-011).
		const connected =
			opts.gateway && offer?.offered()
				? await opts.gateway.waitConnected(GATEWAY_CONFIRM_MS)
				: false;
		const toolsLine =
			connected && opts.gateway ? `\n\n${opts.gateway.promptLine}` : "";
		// The level's mode; a reopened session already in the stored mode, or that lists none, is sent nothing (#747).
		if (
			!keepMode &&
			!(opts.resume?.sessionId && session.offeredModes.length === 0)
		) {
			// A level the agent does not offer runs as the nearest narrower one it does, never wider.
			const held = opts.agentMode
				? null
				: levelInForce(opts.harness, level, session.offeredModes);
			const runs = held?.lowered
				? resolveAccess(opts.harness, held.level)
				: access;
			const refused = await applyMode(session, {
				label,
				target: opts.agentMode ?? runs.mode ?? null,
				fallback: opts.agentMode ? undefined : runs.fallbackMode,
			});
			if (refused) {
				yield* leftovers();
				yield adapter.error(refused);
				return;
			}
			if (held?.lowered) {
				answerLevel = held.level;
				ranAt = held.level;
			}
		}
		const refusal = await started;
		if (refusal) {
			yield* leftovers();
			yield adapter.error(
				opts.signal?.aborted
					? CANCELLED_MESSAGE
					: startRefused(label, refusal, level),
			);
			return;
		}
		// The level lives in the session's own rules; none is prompted before they hold.
		if (rules && session.sessionId) {
			try {
				await rules.follow();
				await rules.set(session.sessionId);
				if (levelFailed) throw levelFailed;
			} catch (error) {
				const { message } = error as Error;
				yield* leftovers();
				yield adapter.error(
					opts.signal?.aborted
						? CANCELLED_MESSAGE
						: error === levelFailed
							? message
							: `${label}: ${message}`,
				);
				return;
			}
		}
		if (!keepMode) heldMode = session.currentMode;
		const ranMode = session.currentMode ?? askedMode ?? NO_MODE_KEY;
		const sandbox = await (opts.sandboxCheck ?? checkSandbox)(
			opts.harness,
			[ranMode],
			{ env, companionPath: runEnv.companionPath },
		);
		const ran = ranLevel(
			opts.harness,
			keepMode ? undefined : ranAt,
			session.currentMode ?? askedMode,
		);
		fidelity = {
			...fidelity,
			mode: ranMode,
			fidelity: modeFidelity(sandbox[ranMode]),
			...(keepMode ? {} : { access: level }),
			...(ran ? { ranAccess: ran } : {}),
			...(opts.unattended ? { unattended: true } : {}),
		};
		const noNetwork = fidelity.fidelity === "enforced";
		const modeName =
			session.offeredModes.find((m) => m.id === ranMode)?.name ??
			(ranMode === NO_MODE_KEY ? "no agent mode" : ranMode);
		if (session.agent.version) {
			fidelity = { ...fidelity, harnessVersion: session.agent.version };
		}
		if (opts.agentInstance)
			fidelity = { ...fidelity, agentInstance: opts.agentInstance };
		// A chosen model goes over the session's own option and must come back as asked,
		// a reopened session included (R4.2); an env-named one the harness read itself (walk f18).
		const chosenModel =
			opts.model && modelVia === "acp" && opts.modelSource !== "env"
				? opts.model
				: null;
		let switchedFrom: string | null = null;
		if (chosenModel) {
			const via = session.modelVia;
			if (via && session.servedModel !== chosenModel)
				switchedFrom = session.servedModel ?? "";
			const took = via ? await session.setModel(chosenModel) : null;
			yield adapter.sessionConfig("model", chosenModel, took === chosenModel);
			if (took !== chosenModel) {
				const offered = session.models.map((m) => m.id).join(", ");
				yield* leftovers();
				yield adapter.error(
					via
						? `${label} would not switch to ${chosenModel}; it offered ${offered || "no models"}`
						: `${label} offers no model option, so it cannot take ${chosenModel}`,
				);
				return;
			}
		}
		if (session.servedModel && opts.modelSource !== "env") {
			fidelity = { ...fidelity, servedModel: session.servedModel };
		}
		const effortId = opts.effort ? (session.effort?.id ?? null) : null;
		const ultra = descriptor.ultraOption;
		// Ultra is the agent's own level where it lists one, else its option beside the row's level.
		const viaUltra =
			opts.effort === ULTRA && !session.effort?.values.includes(ULTRA)
				? ultra
				: undefined;
		const ownEffort = viaUltra?.effort ?? opts.effort;
		const sendEffort = async (): Promise<boolean> => {
			if (!ownEffort) return true;
			if (!effortId || (viaUltra && session.switchedOn(viaUltra.id) === null))
				return false;
			if ((await session.setConfigOption(effortId, ownEffort)) !== ownEffort)
				return false;
			// Any other level turns a standing Ultra off, or the level shown is not what runs.
			if (ultra && (viaUltra || session.switchedOn(ultra.id)))
				return session.switchOption(ultra.id, !!viaUltra);
			return true;
		};
		const fastId = descriptor.fastModeOption;
		/** Null when there is nothing to say: none asked, or standard speed on a model with no Fast. */
		const sendFast = async (): Promise<boolean | null> => {
			if (opts.fast === undefined) return null;
			const now = fastId ? session.switchedOn(fastId) : null;
			if (!fastId || now === null) return opts.fast ? false : null;
			return now === opts.fast || session.switchOption(fastId, opts.fast);
		};
		if (opts.effort) {
			const ok = await sendEffort();
			yield adapter.sessionConfig("effort", opts.effort, ok);
			if (!ok) {
				yield* leftovers();
				yield adapter.error(
					`${label} would not take ${opts.effort} effort; it offered ${session.effort?.values.join(", ") || "none"}`,
				);
				return;
			}
			fidelity = { ...fidelity, effort: opts.effort };
		}
		// A model with no Fast still answers, so the refusal is a line and never ends the run.
		const hasFast = !!fastId && session.switchedOn(fastId) !== null;
		const fastTook = await sendFast();
		if (fastTook !== null)
			yield adapter.sessionConfig(
				"speed",
				opts.fast ? "fast" : "standard",
				fastTook,
				hasFast,
			);
		const seed = opts.resume?.seed;
		const back = opts.resume?.back;
		const got =
			!back || !session.reopen || session.reopen === "fresh"
				? null
				: back.delta
					? replayHolds(
							session.replayedPrompts,
							back.delta.checkpoint,
							back.delta.receipts,
						)
						? "delta"
						: back.full
							? "stale"
							: null
					: back.full
						? "unsent"
						: null;
		const missed = got === "delta" ? back?.delta : got ? back?.full : undefined;
		const opening: SessionOpening = {
			...sessionOpening({
				reopen: session.reopen,
				replayed: session.replayed,
				fresh,
				lost: session.lost,
				seed: opts.resume?.sessionId ? null : seed,
				back: back
					? {
							got,
							...(got === "delta" && back.delta
								? { since: back.delta.since }
								: {}),
							from: back.from,
							carried: missed?.carried ?? "",
							returnFailed: session.reopenFailed,
						}
					: null,
				forkFailed: opts.resume?.fork
					? session.reopenFailed
					: (opts.resume?.rewindWhy ?? null),
				modelFrom:
					switchedFrom !== null && opts.resume && "modelFrom" in opts.resume
						? (opts.resume.modelFrom ?? switchedFrom)
						: null,
			}),
			cause: opts.sessionCause ?? (opts.resume ? "follow_up" : "first"),
			harness: opts.harness,
			model: session.servedModel ?? opts.model ?? null,
		};
		// The run's first message carries the opening; a run that sends none first, or compacts first, draws it here.
		const carrier = (opts.resume ? !opts.resume.compact : true)
			? "message"
			: "event";
		// A reopened session keeps what it holds: Claude its first system prompt, any other agent
		// the instructions an earlier prompt carried, sent again only once they change (§3.3).
		const reopened = !!session.reopen && session.reopen !== "fresh";
		const held = opts.shared?.held ?? "";
		if (reopened && held === sentRevision) sharedTextOwed = false;
		yield adapter.sessionOpened(
			opts.shared
				? {
						...opening,
						sharedSet: {
							// What the session holds now: another agent takes new instructions at its
							// first turn's receipt, which records them.
							revision: reopened ? held : inSystemPrompt ? sentRevision : "",
							servers: sharedSent ?? sharedServers.map((s) => s.name),
						},
					}
				: opening,
			carrier,
		);
		const loadoutAtOpen = loadoutDue();
		if (loadoutAtOpen) yield loadoutAtOpen;
		// A return must not run work the agent started before PrismaLens set its level (#1168).
		// Watched until its first prompt goes out: the turn's awaited setup is no blind spot.
		let watching = !!back?.returning && session.reopen !== "fresh";
		const tripped = async (): Promise<string | null> => {
			if (!watching || session.prelude === 0) return null;
			watching = false;
			session.cancel();
			await back
				?.onTripped?.()
				.catch((e: unknown) =>
					opts.onPolicyWarning?.(
						`Could not record the return's refusal: ${String(e)}`,
					),
				);
			return `${label} started work on its own when its session reopened`;
		};
		if (watching)
			await new Promise((r) => clock.setTimeout(r, RETURN_SETTLE_MS));
		const early = await tripped();
		if (early) {
			yield* toolsSummary();
			yield adapter.error(early);
			yield* leftovers();
			return;
		}
		// Missed context is acknowledged only by the receipt of a prompt that carried it (#1168).
		let owed = !!missed;
		let carrying = false;
		const opened = (
			via: Extract<CanonicalEvent, { kind: "operator_message" }>["via"],
		): Extract<CanonicalEvent, { kind: "operator_message" }>["via"] =>
			carrier === "message"
				? {
						...(via ?? {
							harness: opts.harness,
							model: opening.model,
							accessLevel: keepMode ? null : level,
						}),
						session: opening,
					}
				: via;
		if (opening.how === "summary" && opts.resume?.handoff)
			yield adapter.compaction("completed", "summary", {
				...(seed?.before !== undefined ? { before: seed.before } : {}),
				summary: scrub(opts.resume.handoff, hidden),
			});
		const recordInput = async function* (
			sent: PromptPart[],
			attempt: number,
		): AsyncGenerator<CanonicalEvent> {
			const body = turnInputOf(sent, hidden);
			const id = randomUUID();
			let recorded = false;
			const store = opts.onTurnInput;
			if (store) {
				const stop = new AbortController();
				const timer = clock.setTimeout(() => stop.abort(), TURN_INPUT_MS);
				if (opts.signal?.aborted) stop.abort();
				else
					opts.signal?.addEventListener("abort", () => stop.abort(), {
						once: true,
					});
				try {
					recorded = await Promise.race([
						Promise.resolve()
							.then(() =>
								store({ id, seq: adapter.peekSeq(), attempt, ...body }),
							)
							.then(
								() => true,
								(e: unknown) => {
									opts.onPolicyWarning?.(
										`Could not store a prompt's body: ${String(e)}`,
									);
									return false;
								},
							),
						new Promise<boolean>((r) =>
							stop.signal.aborted
								? r(false)
								: stop.signal.addEventListener("abort", () => r(false), {
										once: true,
									}),
						),
					]);
				} finally {
					clock.clearTimeout(timer);
				}
			}
			yield adapter.turnInput({
				inputId: id,
				attempt,
				chars: body.chars,
				partKinds: body.parts.map((p) => p.type),
				recorded,
			});
		};
		const turnHook = async (phase: "start" | "end", turnId: number) => {
			const hook = opts.onTurn;
			if (!hook) return;
			const stop = new AbortController();
			const timer = clock.setTimeout(
				() => stop.abort(),
				phase === "start" ? TURN_START_SNAPSHOT_MS : TURN_END_SNAPSHOT_MS,
			);
			try {
				await Promise.race([
					Promise.resolve()
						.then(() => hook(phase, turnId, stop.signal))
						.catch((e: unknown) =>
							opts.onPolicyWarning?.(
								`Turn ${phase} snapshot failed: ${String(e)}`,
							),
						),
					new Promise<void>((r) =>
						stop.signal.addEventListener("abort", () => r(), { once: true }),
					),
				]);
			} finally {
				clock.clearTimeout(timer);
				stop.abort();
			}
		};
		const delivered = async (sessionId: string, sent: PromptPart[]) => {
			const last = [...sent].reverse().find((p) => p.type === "text");
			await opts
				.onDelivered?.({
					sessionId,
					seq: adapter.peekSeq() - 1,
					checkpoint: checkpointOf(
						scrub(last?.type === "text" ? last.text : "", hidden),
					),
				})
				.catch((e: unknown) =>
					opts.onPolicyWarning?.(
						`Could not record what the agent saw: ${String(e)}`,
					),
				);
		};
		// codex-acp drops the effort after a turn (codex-acp#336), so it is sent again before each later one.
		let turns = 0;
		const carry = (e: OperatorRow): void => {
			for (const id of [e.messageId, ...(e.delivers ?? [])])
				if (id && UUID.test(id) && !carried.includes(id)) carried.push(id);
		};
		/** Queues a message's row for the next turn, which records whether it was sent. */
		const sending = (e: CanonicalEvent): void => {
			if (e.kind !== "operator_message") return;
			unsentRows.push(e);
			carry(e);
		};
		const turn = async function* (
			parts: PromptPart[],
			command = false,
		): AsyncGenerator<CanonicalEvent, TurnEnd> {
			// Its own copy: the turn empties `carried` when it writes the receipt.
			const ids = [...carried];
			unshown = ids;
			promptWent = false;
			cutEarly = false;
			const joined: string[] = [];
			let end: TurnEnd = { error: "the turn did not end" };
			try {
				end = yield* runTurn(parts, command);
				yield* settleRows(false);
			} finally {
				working = null;
				joined.push(...((await midTurn?.turnEnded()) ?? []));
				if (ids.length || joined.length) {
					if (claimed && ids.includes(claimed)) {
						// It goes back to the queue: no opening row says it was never sent.
						if (!promptWent) {
							firstPending = false;
							unsentRows = unsentRows.filter((r) => r.messageId !== claimed);
						}
						claimed = null;
					}
					unshown = [];
					const commandRan =
						command && "stop" in end && end.stop !== "cancelled";
					await opts.queue?.ended([...ids, ...joined], {
						...turnEndOf(end, promptWent, command),
						...(commandRan ? { commandRan } : {}),
					});
				}
			}
			yield* joinedRows();
			return end;
		};
		const runTurn = async function* (
			parts: PromptPart[],
			command: boolean,
		): AsyncGenerator<CanonicalEvent, TurnEnd> {
			responded = false;
			const receipt = carried;
			carried = [];
			// A stop during startup found no turn to cancel; prompting now would wait out the prompt timeout.
			if (opts.signal?.aborted) return { stop: "cancelled" };
			// A line queued while the run started is recorded before the turn that may read it (#820).
			yield* recordQueued();
			if (turns++ > 0 && opts.effort && !(await sendEffort()))
				opts.onPolicyWarning?.(`${label} did not keep ${opts.effort} effort`);
			if (turns > 1 && fastTook && !(await sendFast()))
				opts.onPolicyWarning?.(`${label} did not keep its speed`);
			// The set's instructions open the first prompt after the session opens (§3.3, `first-message`);
			// a command keeps its turn to itself.
			// Owed until a turn is received: a `cancelled` stop may mean the prompt never went in.
			const carriesShared = sharedTextOwed && !!sharedText && !command;
			if (carriesShared && sharedText)
				parts = [{ type: "text", text: sharedText }, ...parts];
			// One turn for the hooks however many tries it takes: a retry takes no second snapshot.
			// Reserve the opening row before its input; it is stored once the prompt went out or can't.
			const openingRow = firstPending
				? openingMessage(adapter, first, opened(undefined))
				: null;
			const turnId = adapter.peekSeq();
			await opts.queue?.started([...receipt], turnId);
			working = turnId;
			await turnHook("start", turnId);
			if (opts.signal?.aborted) return { stop: "cancelled" };
			// An unclassified error may leave the agent still writing, so it gets no end snapshot.
			const ended = async function* (
				out: TurnEnd,
				safeToWrite = !("forced" in out && out.forced),
			): AsyncGenerator<CanonicalEvent, TurnEnd> {
				if (safeToWrite) await turnHook("end", turnId);
				const result = await opts.afterTurn?.(turnId, safeToWrite);
				if (result) yield adapter.turnReverted(result);
				return out;
			};
			// A short provider wait is sat out here and the message sent again, up to five tries (#1101).
			let attempt = 1;
			let retried: "rate_limited" | "overloaded" | undefined;
			let said = parts;
			let sent = said;
			/** Why PrismaLens itself wrote what goes out next, until it went out. */
			let noted = null as MessageCause | null;
			// Taken once: a failed attempt's reported cost still belongs to this turn.
			// A reopened session's first cumulative cost holds earlier turns: unknown, so no cost.
			let costBefore = lastCost ?? (opts.resume ? null : undefined);
			/** Goes on in the same turn with a message of PrismaLens's own, after booking what the last one spent. */
			const goOn = function* (
				text: string,
				cause: MessageCause,
				spent: TurnUsage | undefined,
			): Generator<CanonicalEvent> {
				const usage = turnUsage(spent, costBefore, lastCost, lastModel);
				if (usage) yield adapter.turnUsage(usage);
				costBefore = lastCost ?? costBefore;
				said = [{ type: "text", text }];
				sent = said;
				noted = cause;
			};
			for (;;) {
				const late = await tripped();
				if (late) return yield* ended({ error: late }, false);
				// attempt 1's seq is the turn snapshot id (TurnEnd.tsx:46) (#1166)
				const note =
					noted && said[0]?.type === "text"
						? adapter.operatorMessage(
								said[0].text,
								"queue",
								true,
								undefined,
								undefined,
								undefined,
								undefined,
								{
									harness: opts.harness,
									model: opening.model,
									accessLevel: keepMode ? null : level,
									cause: noted,
								},
								undefined,
								undefined,
								{ origin: { kind: "system" } },
							)
						: null;
				// The input line is written only after the prompt went out, so a report's recovery
				// that sees it never drops an undelivered brief; a crash between may repeat it.
				const input: CanonicalEvent[] = [];
				for await (const e of recordInput(sent, attempt)) input.push(e);
				if (opts.signal?.aborted || cutEarly)
					return yield* ended({ stop: "cancelled" });
				const last = await tripped();
				if (cutEarly) return yield* ended({ stop: "cancelled" });
				if (last) return yield* ended({ error: last }, false);
				watching = false;
				lastRefusal = null;
				let went = false;
				const turn = session.prompt(sent, () => {
					went = true;
					promptWent = true;
					// PrismaLens's own turns and a slash command take no message.
					if (!command && !compacting) midTurn?.turnStarted(turnId);
				});
				// Runs up to the send. The rows are stored before the agent's first answer, so a
				// kill while it thinks keeps the person's message.
				const answer = turn.next();
				// A prompt refused or never sent (an unread image, an exited agent) writes no line.
				if (!went) {
					const first = await answer;
					went =
						first.done || first.value.kind !== "error" || !first.value.unsent;
				}
				if (went) promptWent = true;
				if (firstPending && openingRow?.kind === "operator_message") {
					firstPending = false;
					if (went) adapter.turnIsFor(openingRow.messageId);
					if (went || !claimed) yield { ...openingRow, delivered: went };
				}
				yield* settleRows(went);
				if (note && went) {
					noted = null;
					yield note;
				}
				if (went) for (const e of input) yield e;
				const end = yield* consume(resumed(turn, await answer));
				// A stop other than cancelled is the receipt; claude-agent-acp's `cancelled` may mean the
				// prompt never went in. A compact carries no missed context (#1168, #1179).
				if ("stop" in end && end.stop !== "cancelled") {
					if (carriesShared) sharedTextOwed = false;
					// One receipt holds at most 50 ids, so a larger turn sends several; the first
					// records the instructions the turn carried.
					const shown = carriesShared ? sentRevision : undefined;
					const ids = receipt.splice(0);
					for (let i = 0; i < Math.max(ids.length, shown ? 1 : 0); i += 50)
						yield adapter.messagesReceived(
							ids.slice(i, i + 50),
							i === 0 ? shown : undefined,
						);
					if (!compacting && (!owed || carrying)) {
						owed = false;
						if (session.sessionId) await delivered(session.sessionId, sent);
					}
				}
				// A turn that already failed keeps its own cause; the agent exiting also ends the stream.
				if (levelFailed && "stop" in end)
					return yield* ended({ error: (levelFailed as Error).message });
				if (
					lastRefusal &&
					(refusalEndsTurn || lastRefusal === "skipped") &&
					"stop" in end &&
					end.stop === "cancelled" &&
					!end.forced &&
					!opts.signal?.aborted &&
					!sendNow.length
				) {
					yield* goOn(refusedNote(lastRefusal), "action_refused", end.usage);
					continue;
				}
				// Closing the agent now would end its sub-agents and lose what they found.
				if (
					"stop" in end &&
					end.stop === "end_turn" &&
					!opts.signal?.aborted &&
					!sendNow.length &&
					session.awaitsSubagents
				) {
					const rest = yield* consume(session.followSubagents());
					if (levelFailed)
						return yield* ended({ error: (levelFailed as Error).message });
					if (!("stop" in rest) || rest.stop === "cancelled")
						return yield* ended(rest);
					yield* goOn(SUBAGENTS_DONE_NOTE, "subagents_done", end.usage);
					continue;
				}
				if ("stop" in end) {
					if (
						end.stop === "end_turn" &&
						!command &&
						!opts.signal?.aborted &&
						!responded
					)
						return yield* ended({
							error: "The agent stopped without an answer",
						});
					if (attempt > 1 && retried)
						yield adapter.providerRetry(
							retried,
							attempt,
							PROVIDER_RETRY_ATTEMPTS,
							opts.now?.() ?? new Date(),
							"succeeded",
						);
					const usage = turnUsage(end.usage, costBefore, lastCost, lastModel);
					if (usage) yield adapter.turnUsage(usage);
					return yield* ended(end);
				}
				// Claude Code and Codex answer a provider 401 with ACP's auth-required: with a key set, the key was rejected.
				if (!end.failure && keyed && AUTH_REQUIRED.test(end.error))
					end.failure = { mode: "key_rejected" };
				if (!end.failure) return yield* ended(end, false);
				const failure: RunFailure = { ...end.failure, attempt };
				const next = attempt + 1;
				if (opts.signal?.aborted || !retriesInTurn(failure, next))
					return yield* ended({ ...end, failure });
				const wait = retryDelayMs(failure, next);
				retried = failure.mode as "rate_limited" | "overloaded";
				yield adapter.providerRetry(
					retried,
					next,
					PROVIDER_RETRY_ATTEMPTS,
					new Date((opts.now?.() ?? new Date()).getTime() + wait),
				);
				await (opts.sleep ?? abortableSleep)(wait, opts.signal);
				if (opts.signal?.aborted) return yield* ended({ stop: "cancelled" });
				attempt = next;
				// A command turn is its own only text block; a note before it would break it.
				const retryCommand =
					said[0]?.type === "text" && said[0].text.trimStart().startsWith("/");
				sent = retryCommand
					? said
					: [{ type: "text", text: PROVIDER_RETRY_NOTE }, ...said];
			}
		};

		/**
		 * One message as one turn, unless it is a command (#1024): then what PrismaLens adds
		 * (`before`, the addendum, `after`, the `wrap` prompt, the files) goes in a turn just
		 * before, and the command line is its own turn's only text block.
		 */
		const say = async function* (
			said: Said,
			context: JobMessageContext | undefined,
			attachments: JobAttachment[] | undefined,
			frame: {
				before?: string[];
				after?: string[];
				wrap?: (message: string) => string;
				/** Called once only the command's own turn is left to send. */
				beforeCommand?: () => void;
			} = {},
		): AsyncGenerator<CanonicalEvent, TurnEnd> {
			const before = frame.before ?? [];
			const after = frame.after ?? [];
			const wrap = frame.wrap ?? ((m: string) => m);
			const command = commandOf(said);
			if (!command)
				return yield* turn(
					promptParts(
						wrap(
							[
								...before,
								withAddendum(
									withSender(markPlaces(said.text, attachments), said),
									context,
								),
								...after,
							].join("\n\n"),
						),
						attachments,
						linkOpts(),
					),
				);
			const extra = [
				...(context?.addendum ? [context.addendum] : []),
				...after,
			];
			if (
				frame.wrap ||
				before.length ||
				extra.length ||
				attachments?.length ||
				sharedTextOwed
			) {
				const lead = yield* turn(
					promptParts(
						wrap([...before, COMMAND_LEAD, ...extra].join("\n\n")),
						attachments,
						linkOpts(),
					),
				);
				if (!("stop" in lead) || lead.stop === "cancelled") return lead;
			}
			frame.beforeCommand?.();
			return yield* turn([{ type: "text", text: command }], true);
		};

		/** The agent's own compact command as a turn, between two boundary events (#1024). */
		const compactTurn = async function* (
			c: NonNullable<NonNullable<RunInvestigationOptions["resume"]>["compact"]>,
		): AsyncGenerator<CanonicalEvent, TurnEnd> {
			const before = lastUsed;
			// Codex's compact takes no input: focus words would reach it as a malformed command.
			const instructions = HARNESS_REGISTRY[opts.harness].compactTakesFocus
				? c.instructions?.trim()
				: undefined;
			yield adapter.compaction("started", "agent_command", {
				...(before !== undefined ? { before } : {}),
				...(instructions ? { instructions } : {}),
			});
			compacting = true;
			let r: TurnEnd;
			try {
				r = yield* turn(
					[
						{
							type: "text",
							text: `/${c.command}${instructions ? ` ${instructions}` : ""}`,
						},
					],
					true,
				);
			} finally {
				compacting = false;
			}
			const flushed = adapter.flushText();
			if (flushed) yield flushed;
			const ok = "stop" in r && r.stop !== "cancelled";
			// The divider shows the end event, so the focus it kept rides it too (#1101 cat 11.3).
			yield adapter.compaction(ok ? "completed" : "failed", "agent_command", {
				...(before !== undefined ? { before } : {}),
				...(ok && lastUsed !== undefined && lastUsed !== before
					? { after: lastUsed }
					: {}),
				...(instructions ? { instructions } : {}),
				...(ok ? compactedTo() : {}),
			});
			return r;
		};

		/** Lines sent together: one turn, or each command turn after the lines before it. */
		const sayLines = async function* (
			lines: SteerLine[],
			nowLine: SteerLine | null,
		): AsyncGenerator<CanonicalEvent, TurnEnd> {
			let r: TurnEnd = { stop: "end_turn" };
			let held: SteerLine[] = [];
			const record = (line: SteerLine) =>
				adapter.operatorMessage(
					line.text,
					line === nowLine ? "now" : "queue",
					false,
					undefined,
					refsOf(line.attachments),
					undefined,
					line.id,
					line.cause && {
						harness: opts.harness,
						model: opening.model,
						accessLevel: keepMode ? null : level,
						cause: line.cause,
					},
					line.context,
					undefined,
					line,
				);
			let commandSent = false;
			const flush = async function* (command: SteerLine | null) {
				for (const l of held) sending(record(l));
				const said = held.map((l) =>
					withAddendum(
						withSender(markPlaces(l.text, l.attachments), l),
						l.context,
					),
				);
				const files = [...held, ...(command ? [command] : [])].flatMap(
					(l) => l.attachments ?? [],
				);
				held = [];
				return command
					? yield* say(command, command.context, files, {
							before: said,
							beforeCommand: () => {
								commandSent = true;
								sending(record(command));
							},
						})
					: yield* turn(promptParts(said.join("\n\n"), files, linkOpts()));
			};
			for (const [at, line] of lines.entries()) {
				if (!commandOf(line)) {
					held.push(line);
					continue;
				}
				commandSent = false;
				// What a failed turn left unsent, the command included, stays queued for a later resume.
				const unsent = function* (): Generator<CanonicalEvent> {
					yield* settleRows(false);
					if (!commandSent && line.id !== claimed) yield record(line);
					for (const rest of lines.slice(at + 1)) yield record(rest);
				};
				try {
					r = yield* flush(line);
				} catch (e) {
					yield* unsent();
					throw e;
				}
				if (!("stop" in r) || r.stop === "cancelled") {
					yield* unsent();
					return r;
				}
			}
			return held.length ? yield* flush(null) : r;
		};

		/**
		 * Keeps the session open while a command that a message moved to the background runs, and for
		 * what the agent says once it ends. Null: nothing keeps it open, or no longer. `end_turn`: a
		 * message waits.
		 */
		const awaitMoved = async function* (): AsyncGenerator<
			CanonicalEvent,
			TurnEnd | null
		> {
			while (midTurn?.keepsOpen && !opts.signal?.aborted) {
				const m = midTurn;
				const called = () => !m.atWork && !!opts.queue?.midTurn?.waits();
				const quiet = yield* consume(
					session.follow(() => m.atWork || called() || !m.keepsOpen),
				);
				if (!("stop" in quiet) || quiet.stop === "cancelled") return quiet;
				if (!m.atWork) {
					if (called()) return quiet;
					continue;
				}
				// The agent goes on by itself, in a turn no message started.
				const turnId = adapter.peekSeq();
				working = turnId;
				promptWent = true;
				opts.queue?.midTurn?.ownTurn(turnId);
				let own: TurnEnd;
				try {
					await turnHook("start", turnId);
					own = yield* consume(session.follow(() => !m.atWork));
					await turnHook("end", turnId);
				} finally {
					working = null;
					opts.queue?.midTurn?.ownTurn(null);
				}
				if (levelFailed) return { error: (levelFailed as Error).message };
				if (!("stop" in own)) return own;
				if (own.stop === "cancelled")
					// Send now stopped it for a message; a Stop ends the run.
					return !opts.signal?.aborted && opts.queue?.midTurn?.waits()
						? { stop: "end_turn" }
						: own;
			}
			return null;
		};

		let outcome: TurnEnd;
		// Another thread's brief already opens with who started this one (`startedByLine`).
		const briefSender = () =>
			first.origin?.kind === "thread" ? undefined : first.origin;
		// A compaction can fail on a usage limit: the line waits as queued, so a later resume still sends it.
		const lineId =
			opts.resume?.messageId ??
			(opts.resume?.compact && !opts.resume.compact.only
				? randomUUID()
				: undefined);
		// From here its own row or its queued one records it.
		resumePending = false;
		if (opts.resume?.compact && !opts.resume.compact.only && lineId)
			yield adapter.messageQueued(
				lineId,
				opts.resume.text,
				refsOf(opts.resume.attachments),
				opts.resume.context,
				opts.resume.delivers,
				opts.resume,
			);
		const compacted = opts.resume?.compact
			? yield* compactTurn(opts.resume.compact)
			: null;
		const onlyCompacts =
			!!compacted && ("error" in compacted || !!opts.resume?.compact?.only);
		const queued =
			opts.opensFromQueue && !onlyCompacts ? await claimNext() : null;
		if (compacted && onlyCompacts) {
			outcome = compacted;
		} else if (opts.opensFromQueue && !queued) {
			// Taken back, paused or held since the run was asked for: nothing to say.
			outcome = { stop: "end_turn" };
		} else if (opts.resume) {
			const resume = queued
				? {
						...opts.resume,
						text: queued.text,
						origin: queued.origin,
						parts: queued.parts,
						nowBy: queued.nowBy,
						waited: queued.waited,
						hidden: queued.hidden,
						attachments: queued.attachments,
						// The job's own notes go after what the message carries.
						context: opts.resume.context?.addendum
							? {
									...queued.context,
									addendum: [
										queued.context?.addendum,
										opts.resume.context.addendum,
									]
										.filter(Boolean)
										.join("\n\n"),
								}
							: queued.context,
						mode: queued.now ? ("now" as const) : opts.resume.mode,
					}
				: opts.resume;
			const { text: line, mode, heads, attachments, kind, newer } = resume;
			const { context, delivers } = resume;
			const sender = resume;
			const handoff = fresh?.text ?? opts.resume.handoff;
			const via = opts.resume.via;
			const resumedRow = () =>
				adapter.operatorMessage(
					line,
					mode,
					false,
					heads,
					refsOf(attachments),
					kind ?? "chat",
					queued?.id ?? lineId,
					opened(
						fresh && via
							? {
									...via,
									handoff: {
										from: fresh.from,
										carried: fresh.carried,
										omitted: fresh.omitted,
									},
								}
							: via,
					),
					context,
					delivers,
					sender,
				);
			// A resumed command's row, its sequence included, and its receipt are its own turn's,
			// never a lead prompt's before it.
			let commandWaits = !!commandOf(resume);
			if (commandWaits) adapter.turnIsFor(queued?.id ?? lineId);
			else sending(resumedRow());
			const seed = (said: string) =>
				buildChatPrompt(opts.context, `${handoff}\n\n${said}`, {
					noNetwork,
					level,
					modeName,
				});
			carrying = !!missed;
			const sayResumed = say(resume, context, attachments, {
				before: [
					...(opts.resume.afterRestart && !handoff ? [RESTART_NOTE] : []),
					...(missed ? [missed.text] : []),
				],
				after: newer ? [newerRunNote(newer)] : [],
				...(handoff ? { wrap: seed } : {}),
				beforeCommand: () => {
					commandWaits = false;
					sending(resumedRow());
				},
			});
			try {
				outcome = yield* sayResumed;
			} finally {
				// The lead turn failed, so the command never had its own.
				if (commandWaits) sending(resumedRow());
			}
			yield* settleRows(false);
			carrying = false;
			// After the turn, so history an agent streams late is counted too.
			if (session.reopen) {
				const reopen = {
					path: session.reopen,
					replayed: session.replayed,
					ms: session.reopenMs,
				};
				wire("in", JSON.stringify({ reopen }));
				opts.onReopen?.(reopen);
			}
		} else {
			// A command's row and hand-over belong to its own turn, never to the lead prompt before it.
			const queuedCommand = !!queued && !!commandOf(queued);
			const openQueued = () => {
				firstPending = true;
				if (queued?.id) carried = [queued.id];
			};
			if (queued) {
				first = {
					brief: queued.text,
					origin: queued.origin,
					attachments: queued.attachments,
					messageContext: queued.context,
					messageId: queued.id,
					sentNow: queued.now,
				};
				if (!queuedCommand) openQueued();
			}
			const opening = {
				text: first.brief?.trim() ?? "",
				origin: queued ? queued.origin : briefSender(),
			};
			if (!opts.opensFromQueue && opts.briefId) carried = [opts.briefId];
			outcome = yield* say(opening, first.messageContext, first.attachments, {
				wrap: (said) =>
					buildChatPrompt(opts.context, said, {
						noNetwork,
						level,
						modeName,
						tools: toolsLine,
					}),
				...(queuedCommand ? { beforeCommand: openQueued } : {}),
			});
		}

		await settleClaim(outcome);
		while ("stop" in outcome && !opts.signal?.aborted) {
			const now = sendNow.shift();
			// Send now carries what was queued before it, in order, in one turn (#673 w33).
			const held = now ? drain(opts.steer) : [opts.steer?.next() ?? null];
			const lines = [...held, now ?? null].filter(
				(l): l is SteerLine => l !== null,
			);
			// A run whose opening claim found nothing ends; what comes later opens the next one.
			const dry = !!opts.opensFromQueue && !onlyCompacts && !queued;
			const next = lines.length || dry ? null : await claimNext();
			if (next) lines.push(next);
			if (lines.length === 0) {
				const rest = dry ? null : yield* awaitMoved();
				if (!rest) break;
				if ("stop" in rest && rest.stop !== "cancelled") continue;
				outcome = rest;
				break;
			}
			outcome = yield* sayLines(lines, now ?? (next?.now ? next : null));
			await settleClaim(outcome);
		}
		yield* leftovers(false);

		if ("error" in outcome) {
			yield* toolsSummary();
			yield opts.signal?.aborted
				? adapter.error(CANCELLED_MESSAGE)
				: stopError(outcome, label);
			return;
		}
		if (opts.signal?.aborted || outcome.stop === "cancelled") {
			yield* toolsSummary();
			yield adapter.error(CANCELLED_MESSAGE);
			return;
		}
		yield* toolsSummary();
		yield adapter.branchDone(mapStopReason(outcome.stop));
	} catch (err) {
		yield* leftovers();
		await settleClaim({ error: String(err) });
		if (opts.signal?.aborted || err instanceof OpenStopped) {
			yield adapter.error(CANCELLED_MESSAGE);
			return;
		}
		if (err instanceof AcpVersionRefused) {
			yield {
				...adapter.error(err.message),
				acpRefusal: {
					...(adapterPath ? { adapterPath } : {}),
					...(err.version ? { version: err.version } : {}),
				},
			};
			return;
		}
		yield err instanceof ReopenRefused
			? adapter.error(err.message, reopenFailure(err.refusal, keyed), {
					kind: err.refusal.kind,
					said: err.refusal.said,
				})
			: adapter.error(err instanceof Error ? err.message : String(err));
	} finally {
		unsubscribe?.();
		unInterrupt?.();
		unQueued?.();
		midTurn?.close();
		unCancel?.();
		opts.signal?.removeEventListener("abort", onAbort);
		rules?.close();
		startStop.abort();
		await Promise.all([session.close(), started]);
	}
}

/**
 * Sets the run's agent mode, or its fallback when the agent does not offer or
 * refuses it (#673 w21 ruling 2026-10-10). Returns why the run cannot start, or null.
 */
async function applyMode(
	session: AcpSession,
	run: { label: string; target: string | null; fallback: string | undefined },
): Promise<string | null> {
	if (!run.target) return null;
	const took =
		(await session.setMode(run.target)) ||
		(!!run.fallback && (await session.setMode(run.fallback)));
	return took
		? null
		: `${run.label} did not offer mode "${run.target}"; run a check in Settings, Agent`;
}

function drain(steer: SteerPort | undefined): SteerLine[] {
	const left: SteerLine[] = [];
	for (let line = steer?.next(); line; line = steer?.next()) left.push(line);
	return left;
}

type OperatorRow = Extract<CanonicalEvent, { kind: "operator_message" }>;

/** How a turn ended: its stop reason and reported usage, or its error and the provider stop it was. */
type TurnEnd =
	| { stop: string; forced?: true; usage?: TurnUsage }
	| { error: string; failure?: RunFailure; refused?: true; forced?: true };

/** Refusals an agent should go on without; a stop, a restart or a kept mode is none. */
const REFUSALS: ReadonlySet<string> = new Set([
	"denied",
	"unattended",
	"timed_out",
]);

function factsOfAsk(
	call: PermissionRequest["toolCall"],
	opts: Pick<RunInvestigationOptions, "cwd" | "allowances">,
): AskFacts {
	const says = saidOfCall(call);
	const allow = opts.allowances && allowanceOf(call, opts.cwd);
	return { ...(says ? { says } : {}), ...(allow ? { allow } : {}) };
}

/** A refusal and the person's words as one message; the ask's own receipt shows the words. */
const declinedLine = (
	reason: string,
	call: PermissionRequest["toolCall"],
): SteerLine => {
	const { command } = (call?.rawInput ?? {}) as { command?: unknown };
	const what = (typeof command === "string" ? command : call?.title)?.trim();
	return {
		// The person's words lead, named as theirs: an agent repeats what a refusal opens with.
		text: `Declined. The person's reason: "${reason}"\n\nThis did not run${
			what ? `: ${what.length > 500 ? `${what.slice(0, 500)}…` : what}` : "."
		}`,
		origin: { kind: "system" },
		asSent: true,
		cause: "action_refused",
		id: randomUUID(),
	};
};

/** Sent when a refused ask ended the agent's turn, so it goes on without the action. */
const refusedNote = (outcome: string): string =>
	outcome === "skipped"
		? "[PrismaLens] The person skipped your question and gave no answer. Go on without one."
		: `[PrismaLens] That action was refused: ${
				outcome === "denied"
					? "the person said no"
					: outcome === "timed_out"
						? "nobody answered in time"
						: "nobody is watching this run"
			}. It did not run. Go on without it.`;

/** Sent once background sub-agents ended after the agent's turn did. */
const SUBAGENTS_DONE_NOTE =
	"[PrismaLens] Your sub-agents have finished. Go on with their results.";

/** Why the run did not start at its level, and what the person can do. */
const startRefused = (
	label: string,
	refusal: StartRefusal,
	level: AccessLevel,
): string =>
	refusal.reason === "lifted"
		? `${label}: your own ${label} settings let tools run without asking ("${refusal.rule}" in ${refusal.file}), so ${ACCESS_LEVEL_LABEL[level]} can't hold. Change that rule, or run this thread at Full access.`
		: `${label}: PrismaLens couldn't confirm that ${label} asks before it acts, so nothing was started (${refusal.detail}). Try again.`;

const AUTH_REQUIRED = /authentication required|auth_required/i;

/** A refused reopen's failure; with a key set, auth-required means the key was rejected, as on a prompt. */
function reopenFailure(
	refusal: ReopenRefused["refusal"],
	keyed: boolean,
): ReopenRefused["refusal"]["failure"] {
	if (refusal.failure) return refusal.failure;
	return refusal.kind === "auth" && keyed && AUTH_REQUIRED.test(refusal.said)
		? { mode: "key_rejected" }
		: undefined;
}

/**
 * A provider stop's error says it in plain words, its own words kept as `raw`, so
 * every surface that shows the message shows no code (#1101 category 23 item 4).
 */
export function plainStop(
	message: string,
	failure: RunFailure | undefined,
	agent: string,
): [string, RunFailure?] {
	if (!failure) return [message];
	return [
		`${failureLine(failure, agent)}.`,
		{ ...failure, raw: failure.raw ?? message },
	];
}

/** Cuts a stop's `raw` to what is stored. After redaction, which can't match a secret the cut split. */
function shortRaw(ev: CanonicalEvent): CanonicalEvent {
	if (ev.kind !== "error" || !ev.failure?.raw) return ev;
	return {
		...ev,
		failure: { ...ev.failure, raw: ev.failure.raw.slice(0, 500) },
	};
}

/** The agent runs on an API key: one of its key variables (not a base URL or model) is set. */
export function apiKeyIn(
	env: Record<string, string | undefined>,
	keys: readonly string[] | undefined,
): boolean {
	return (keys ?? []).some(
		(k) => /(_API_KEY|_AUTH_TOKEN)$/.test(k) && !!env[k]?.trim(),
	);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const t = clock.setTimeout(done, ms);
		function done() {
			clock.clearTimeout(t);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		signal?.addEventListener("abort", done, { once: true });
	});
}

/**
 * One turn's usage: the tokens the prompt response reported, and the cost as the
 * change in the session's cumulative cost; null when the agent reported neither.
 */
export function turnUsage(
	reported: TurnUsage | undefined,
	/** Undefined: a fresh session, from zero; null: unknown. */
	costBefore: RunUsage["cost"] | null,
	costAfter: RunUsage["cost"],
	model: string | undefined,
): TurnUsage | null {
	const spent =
		costAfter &&
		costBefore !== null &&
		(!costBefore || costBefore.currency === costAfter.currency) &&
		costAfter.amount - (costBefore?.amount ?? 0) >= 0
			? {
					amount:
						Math.round((costAfter.amount - (costBefore?.amount ?? 0)) * 1e6) /
						1e6,
					currency: costAfter.currency,
				}
			: undefined;
	if (!reported && (!spent || costAfter === costBefore)) return null;
	return {
		...(reported?.model || model ? { model: reported?.model ?? model } : {}),
		...(reported ?? {}),
		...(spent && costAfter !== costBefore ? { cost: spent } : {}),
	};
}
