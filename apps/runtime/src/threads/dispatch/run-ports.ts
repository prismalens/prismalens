// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	LiveTurn,
	RunEndReason,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/wire";
/**
 * What one thread run needs from the API, as functions, so the run is
 * testable without the services. Wired in dispatch.service.ts.
 */
import type {
	AccessLevel,
	HarnessId,
	ModelSource,
} from "@prismalens/wire/config/harness";
import type {
	AgentCommand,
	RunChoice,
	RunCredential,
	RunUsage,
	TurnInputPart,
} from "@prismalens/wire/schemas";
import type {
	GatewayEntry,
	LineListener,
	QueuePort,
	RunThreadOptions,
} from "../../agents/engine/index.js";
import type { SetRun } from "../../agents/harness/agent-setup.service.js";
import type { AgentRuntime } from "../../agents/harness/harness.service.js";
import type {
	RepoSource,
	Snapshot,
} from "../../agents/harness/repo-source.service.js";
import type { HarnessSelection } from "../../host/config/index.js";
import type { HarnessScope } from "../../integrations/harness/index.js";
import type { InternalThreadResultDto } from "../runs/dto/index.js";

export interface TurnInputWrite {
	id: string;
	seq: number;
	attempt: number;
	chars: number;
	parts: TurnInputPart[];
}

export interface RunRepo {
	/** "folder" or "url"; `url` holds the folder path for a folder. */
	sourceKind: RepoSource["kind"];
	url: string;
	defaultBranch: string | null;
	subPath: string | null;
	connectionId: string | null;
	/** A folder with no git: only a thread a person starts runs in it, in place (#1020). */
	plain?: boolean;
	/** A child thread's commit or ref; absent takes the default branch's tip (#1024). */
	at?: string;
	/** Which of its project's repositories it is, in a thread that opens them as a set. */
	root?: {
		memberId: string;
		name: string;
		destination: string;
		checkout?: string;
	};
}

export interface RequestedSecrets {
	redactions: string[];
	deliveries: Record<string, string | { requestId: string; value: string }>;
}

export interface RunPorts {
	/** The thread's stored queue for one job's run (#1334). */
	queue?(run: {
		threadId: string;
		jobId: string;
		signal: AbortSignal;
		again?: { id: string; opens: boolean };
		onTurn?: (turnId: number | null) => void;
		onInterrupt: QueuePort["onInterrupt"];
		onLine?: (listener: LineListener) => () => void;
	}): QueuePort;
	/** The run's agent has exited: its checkout lease goes (#1024). */
	releaseLease?(threadId: string): Promise<void>;
	/** Why one repository stopped the thread's start; null clears every earlier one. */
	rootFailed?(
		id: string,
		failed: { memberId: string; reason: string } | null,
	): Promise<void>;
	/** The worktrees a turn that ended worked in: one missing later was deleted outside PrismaLens. */
	worktreesKept?(id: string, dirs: readonly string[]): Promise<void>;
	/** The turn ended and its folders are still there: keeps the branch each is on. */
	branchesKept?(id: string): Promise<void>;
	/** Those of {@link worktreesKept} that PrismaLens has not removed itself since. */
	keptWorktrees?(id: string): Promise<string[]>;
	/** An ended thread's worktree is gone: it reads Blocked until the person continues or stops. */
	worktreeGone?(id: string, reason: string): Promise<void>;
	findThread(id: string): Promise<{
		id: string;
		status: string;
		harness: string | null;
		/** The isolated instance the thread is bound to; null is its harness's external login (#1398). */
		agentInstance?: string | null;
		model: string | null;
		/** The effort the run asked for; a follow-up asks for it again (#673 w52). */
		effort?: string | null;
		/** The agent's own speed value it asked for; null left it to the agent. */
		speed?: string | null;
		acpSessionId: string | null;
		/** JSON RunWorkspace. */
		workspace: string | null;
		/** A run is a thread (#673); absent on a row from before kinds. */
		kind?: string | null;
		/** Set once Stop was asked for; the run re-reads it to own its end (#673 w59). */
		stopRequestedAt?: Date | string | null;
		/** JSON RunUsage; a compact turn records the context it started from (#1024). */
		usage?: string | null;
		/** JSON: each agent's own session in the thread (#1168). */
		agentSessions?: string | null;
		/** The level the run was started at; a follow-up whose job names none keeps it (#1334). */
		accessLevel?: string | null;
		/** The agent's own mode the thread is in: its level's, or one a person approved a switch to. */
		agentMode?: string | null;
		/** When its first turn last started; null on a thread that never ran. */
		startedAt?: Date | null;
	} | null>;
	/** Every stored event of the run, in order; a handoff is built from them. */
	events(id: string): Promise<CanonicalEvent[]>;
	/**
	 * A handoff moved the thread to another session: the next follow-up loads
	 * that one, and the old session's usage is cleared (ruling 13).
	 */
	recordHandoff(
		id: string,
		to: {
			harness: HarnessId;
			agentInstance?: string | null;
			model: string | null;
			effort: string | null;
			speed?: string | null;
			acpSessionId: string | null;
			/** The level it runs at, where the agent doesn't offer the thread's. */
			accessLevel?: AccessLevel;
		},
	): Promise<void>;
	/**
	 * A return moved the thread back to `harness`'s own session (#1168): its
	 * stored session, model and effort become the thread's; what it saw stays.
	 */
	recordReturn?(
		id: string,
		harness: HarnessId,
		instance?: string | null,
		accessLevel?: AccessLevel,
	): Promise<void>;
	/** What a return's agent accepted (#1168): the thread's and its own session's from now on. */
	recordAccepted?(
		id: string,
		harness: HarnessId,
		accepted: { model?: string; effort?: string | null; speed?: string | null },
		instance?: string | null,
	): Promise<void>;
	/** `sessionId` answered a prompt (#1168): `harness` has seen up to `seq`, while that session is still its own. */
	recordSeen?(
		id: string,
		seen: {
			harness: HarnessId;
			agentInstance?: string | null;
			sessionId: string;
			seq: number;
			checkpoint: string;
		},
	): Promise<void>;
	/** `harness` started work on its own when reopened: it is never returned to again (#1168). */
	recordNoReturn?(
		id: string,
		harness: HarnessId,
		instance?: string | null,
	): Promise<void>;
	/**
	 * A status write. False when the row refused it (cancelled, Stop asked for,
	 * or gone): the caller then writes no timeline entry and delivers nothing.
	 */
	updateStatus(
		id: string,
		dto: {
			status: "running" | "failed" | "completed" | "cancelled";
			error?: string;
			harnessThreadId?: string;
			startedAt?: Date;
			harness?: string;
			/** Written with `harness`; null is its external login (#1398). */
			agentInstance?: string | null;
			model?: string;
			effort?: string;
			speed?: string;
			acpSessionId?: string;
			/** JSON RunWorkspace. */
			workspace?: string;
			/** The agent's own mode id PrismaLens set (#673 w21). */
			agentMode?: string;
			/** The run's level as asked (#673 w21 ruling 2026-10-10). */
			accessLevel?: AccessLevel;
			/** A follow-up `continue` ending: how its message ended (#673 w59). */
			lastTurnOutcome?: TurnOutcome;
			/** On `failed`: the agent hit a usage limit. */
			endReason?: RunEndReason;
		},
	): Promise<boolean>;
	/** A row claimed with no `liveTurn` (queued before the column) gets one (#673 w59). */
	initLiveTurn(id: string, turn: LiveTurn): Promise<void>;
	/** The end of a follow-up that is not a `continue` (#673 w59, DESIGN §3.3); false when refused. */
	settleFollowUp(
		id: string,
		end: {
			status: WorkflowStatus;
			completedAt: Date | null;
			error: string | null;
			lastTurnOutcome: TurnOutcome;
			stoppedBy?: string | null;
		},
		opts: { stopped: boolean },
	): Promise<boolean>;
	/**
	 * A follow-up's own status write: no telemetry, and
	 * `completedAt`/`error` exactly as given, so the row can be put back (#747).
	 */
	followUpStatus(
		id: string,
		state: {
			status?: WorkflowStatus;
			completedAt?: Date | null;
			error?: string | null;
			/** JSON RunWorkspace the follow-up rebuilt, with the credentials it used. */
			workspace?: string;
			/** Set by the first turn of a thread that was made idle. */
			startedAt?: Date;
		},
	): Promise<void>;
	/**
	 * Keep the harness's session id so a follow-up can load it (#747). Its own
	 * write, not `updateStatus`, which would count a second run start.
	 */
	recordSession(id: string, acpSessionId: string): Promise<void>;
	/** A same-agent model switch the session took (#1166); the next follow-up asks for it. */
	recordModel?(id: string, model: string | null): Promise<void>;
	/** The mode the agent is really in, and its level where one sets it; the thread shows them from then on. */
	recordMode?(
		id: string,
		to: { mode: string | null; level: AccessLevel | null },
	): Promise<void>;
	/** Keep the harness's latest `usage_update`. Its own write, like `recordSession`. */
	recordUsage(id: string, usage: RunUsage): Promise<void>;
	/** The oldest ask the agent waits on, or null once none waits (#673 w21). Its own write, like `recordSession`. */
	markAwaitingApproval(id: string, since: Date | null): Promise<void>;
	/** Keep the agent's advertised commands on the row and as its last list in Settings (#1024). */
	recordAgentCommands?(
		id: string,
		harness: HarnessId,
		commands: AgentCommand[],
	): Promise<void>;
	/** The secrets the user gave this thread through `pl_secret_request`, by variable name, decrypted (#1024 spec B). */
	requestedSecrets?(runId: string): Promise<RequestedSecrets>;
	/** The PrismaLens set as one run on `harness` in `cwd` receives it (#1180 §3.3). */
	sharedSet?(
		harness: HarnessId,
		cwd: string,
		run: SetRun,
	): Promise<RunThreadOptions["shared"] | null>;
	/**
	 * The scope's newest run started after this one, with its `Run #N` and
	 * the commits it looked at; null when there is none, or it kept no workspace (#673 w27).
	 */
	newerRun(id: string): Promise<{
		number: number;
		heads: { name: string; head: string }[];
	} | null>;
	/** The highest stored event `seq`, or -1 when none (#747). */
	lastEventSeq(id: string): Promise<number>;
	/** Stores them in order; `onStored` names each one whose row is there, also when a later one fails. */
	appendEvents(
		id: string,
		events: CanonicalEvent[],
		onStored?: (event: CanonicalEvent) => void,
	): Promise<void>;
	/** The event as `appendEvents` stores it: a stopped turn's end names the app or thread that stopped it. */
	signed(id: string, event: CanonicalEvent): Promise<CanonicalEvent>;
	clearEvents(id: string): Promise<void>;
	/** Count events a run could not store, so every reader is told its record is incomplete (#1101). */
	recordLostEvents?(id: string, count: number): Promise<void>;
	/** Store what one prompt sent the agent, redacted (#1166). */
	recordTurnInput?(id: string, input: TurnInputWrite): Promise<void>;
	/** False when the row refused the result; the same rule as `updateStatus`. */
	writeResult(id: string, dto: InternalThreadResultDto): Promise<boolean>;
	/** Detect-and-report verdict plus the model and effort: the run's own, else Settings', per field (#673 w52). */
	resolveHarness(requested?: RunChoice): Promise<{
		selection: HarnessSelection;
		model?: string;
		modelSource?: ModelSource;
		/** The operator's effort for this harness (R4.2); absent means its own default. */
		effort?: string;
		/** The next run's level on this harness: Settings, the agent's own default, else PrismaLens's (#673 w21). */
		accessLevel?: AccessLevel;
		/** The model is one the operator added in Settings, Agent (#673 w57). */
		customModel?: boolean;
	}>;
	/** The agent's env, binary path and arguments from Settings → Agent (#907). */
	/** An explicit instance that is gone throws its refusal; it never falls back (#1398). */
	agentRuntime(
		id: HarnessId,
		instance?: string | null,
		options?: { acceptRating: true },
	): Promise<AgentRuntime>;
	/** Starts a new thread's generated title; never awaited, never throws (#1101). */
	nameThread?(runId: string, harness: HarnessId, firstText: string): void;
	/** The run's MCP gateway bearer (#848): leased before the agent starts, revoked however the run ends. */
	gateway?: {
		lease(
			runId: string,
			serverName: string,
			harness?: string,
			/** What the run is about; its tools follow (#1020). */
			scope?: HarnessScope,
			repos?: import("@prismalens/wire").RunWorkspace["repos"],
			signal?: AbortSignal,
		): Promise<GatewayEntry | null>;
		revoke(runId: string): void;
	};
	/**
	 * The repo's committed HEAD, or commit `at`, at `dest` (a folder's worktree locked for
	 * `runId`, #918), under the credential the resolver picks (#673); `credential` is the one used.
	 */
	snapshotWith(
		ref: RepoRef,
		dest: string,
		signal?: AbortSignal,
		at?: string,
		runId?: string,
		onOutput?: (chunk: string) => void,
	): Promise<{ snap: Snapshot; credential: RunCredential }>;
}

/** A repo as the run knows it; the pick is read from the row by URL. */
export interface RepoRef {
	sourceKind: RepoSource["kind"];
	url: string;
	connectionId: string | null;
	defaultBranch?: string | null;
	/** The branch a deleted worktree stood on, to check out again. */
	branch?: string;
}
