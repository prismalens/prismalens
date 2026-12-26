// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import type {
	Artifact,
	AskTime,
	CanonicalEvent,
	MessageCause,
	MessageOrigin,
	OutcomeVerdict,
	PendingAsk,
	Quote,
	ReferenceRef,
	RunCredential,
	SaidMessage,
	SessionOpening,
	StoppedBy,
	StreamToolResult,
	ThreadLine,
} from "@prismalens/contracts";
import {
	ACCESS_LEVEL_LABEL,
	askTime,
	authorOf,
	type FileVerb,
	fileVerb,
	HARNESS_DATA_NOTE,
	INTERRUPT_CAUSES,
	interruptedAt,
	isOwnStop,
	originOf,
	outcomeOf,
	plToolName,
	rowKey,
	splitReportDraft,
	stopReasonOf,
	systemWritten,
	timesTurn,
	withEditedText,
	withoutReadWholeLine,
} from "@prismalens/contracts";
import { defineClosed } from "@prismalens/registry";
import { replaceEqualDeep } from "@tanstack/react-query";
import { stopReasons } from "@/registry/closed/stop-reason";
import { formatClock, formatDayClock, formatElapsed } from "./format-time";
import { handoffRecord } from "./handoff-line";
/**
 * CanonicalEvent → view-model (architecture-review #5).
 *
 * A PURE transform from a canonical investigation event to a renderable row. Kept
 * presentation-agnostic (returns data, not JSX) so the terminal CLI renderer and a
 * future desktop view can share it — for now the web panel is the only consumer.
 * TODO(#5): lift this into a shared package once the CLI's `liveTimelineEntry`
 * adopts it, so all three runtimes render the canonical stream identically.
 */
import { addRetry, foldInbound, type InboundRow } from "./inbound-rows";
import { isQuietCall, plToolOf } from "./pl-tools";
import { NOT_RESUMED, type RestartVia } from "./restart";
import {
	endHint,
	isStopMessage,
	messageEndLine,
	stopLine,
} from "./run-end-line";
import { STALE_AFTER_S } from "./run-staleness";
import { appSenders, type MessageSender, senderName } from "./sender";
import { sessionNotice, startsOver } from "./session-boundary";
import { gatewayNode, matchGateway, type NodeKind, outcomeLine } from "./spine";
import { stillHere, stoppedWords } from "./stopped-by";
import {
	deriveSubagents,
	isSubagentStep,
	laneOf,
	type SubagentView,
} from "./subagents";

export type EventIcon =
	"activity" | "brain" | "tool" | "lightbulb" | "warning" | "check";

export interface EventRow {
	key: string;
	icon: EventIcon;
	message: string;
	/** Optional secondary line (thinking text, result preview). */
	detail?: string;
	ok?: boolean;
	/** The tool call a row belongs to, so a call and its result read as one. */
	callId?: string;
}

/** The agent's text without a retired report's JSON, which old transcripts may still hold. */
export function agentStepMessage(text: string): string {
	return splitAgentText(text).text;
}

/** The end of the JSON value starting at `at`, or -1 when it does not close. */
function jsonEnd(text: string, at: number): number {
	let depth = 0;
	let quoted = false;
	for (let i = at; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === "\\") i++;
			else if (c === '"') quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === "{" || c === "[") depth++;
		else if (c === "}" || c === "]") {
			depth--;
			if (depth === 0) return i + 1;
		}
	}
	return -1;
}

const ECHO_LABEL = /(?:^|\s)[A-Za-z][\w ]{0,30}:\s*$/;
const CHANGED_NOTE = /^\s*Threads you started, changed: [^\n]*?\.(?=\s|$)/;

/**
 * Agent words without a PrismaLens tool result it pasted back (#1101 cat 9): the data note,
 * its JSON, the label before it and the changed-threads note after. The tool's own row says it.
 */
export function withoutDataEcho(text: string): string {
	let out = text;
	for (
		let at = out.indexOf(HARNESS_DATA_NOTE);
		at >= 0;
		at = out.indexOf(HARNESS_DATA_NOTE, at)
	) {
		let end = at + HARNESS_DATA_NOTE.length;
		const json = out.slice(end).search(/\S/);
		if (json < 0 || !"{[".includes(out[end + json] ?? "")) {
			at = end;
			continue;
		}
		const close = jsonEnd(out, end + json);
		if (close < 0) break;
		end = close;
		const note = CHANGED_NOTE.exec(out.slice(end));
		if (note) end += note[0].length;
		const label = ECHO_LABEL.exec(out.slice(0, at));
		const from = label ? at - label[0].length : at;
		const gap = from > 0 && end < out.length ? " " : "";
		out = out.slice(0, from) + gap + out.slice(end).replace(/^\s+/, "");
		at = from;
	}
	return out === text ? text : out.trim();
}

export function splitAgentText(raw: string): {
	text: string;
	draft?: string;
} {
	const text = withoutDataEcho(raw);
	return splitReportDraft(text);
}

export type EventKind = CanonicalEvent["kind"];
type EventOf<K extends EventKind> = Extract<CanonicalEvent, { kind: K }>;

/**
 * How the transcript draws a kind: its own branch in `deriveTranscript`, a lane's node
 * (`transcript/registry.ts`, which must then have one), or nothing.
 */
export type TranscriptView = "built-in" | "node" | "hidden";

export interface EventView<E extends CanonicalEvent = CanonicalEvent> {
	transcript: TranscriptView;
	/** The run log's line; null when the log shows nothing for it. */
	row: ((event: E) => EventRow | null) | null;
}

const at = (e: { branchId: string; seq: number }) => `${e.branchId}-${e.seq}`;
const builtIn = { transcript: "built-in", row: null } as const;
const node = { transcript: "node", row: null } as const;
const hidden = { transcript: "hidden", row: null } as const;

/** Every event kind's view (#1125): a new kind fails typecheck until it has one. */
export const EVENT_VIEWS = {
	agent_step: {
		transcript: "built-in",
		row: (event) => {
			const key = at(event);
			const text = agentStepMessage(event.text.trim());
			if (event.toolCalls.length > 0) {
				const names = event.toolCalls.map((t) => t.name).join(", ");
				return {
					key,
					icon: "tool",
					message: `Running ${names}`,
					detail: text || undefined,
				};
			}
			return text ? { key, icon: "brain", message: text } : null;
		},
	},
	tool_result: {
		transcript: "built-in",
		row: (event) => ({
			key: at(event),
			icon: event.result.ok ? "check" : "warning",
			message: event.result.source,
			detail: event.result.preview?.slice(0, 240) || undefined,
			ok: event.result.ok,
			callId: event.result.toolCallId,
		}),
	},
	branch_done: {
		transcript: "built-in",
		row: (event) => ({
			key: at(event),
			icon: "activity",
			message: `Run ${event.reason}`,
		}),
	},
	error: {
		transcript: "built-in",
		row: (event) => ({
			key: at(event),
			icon: "warning",
			message: `Error: ${event.message}`,
		}),
	},
	operator_message: {
		transcript: "built-in",
		row: (event) => ({
			key: at(event),
			icon: "activity",
			message: event.delivered ? "Your message" : "Your message, not delivered",
			detail: event.text,
		}),
	},
	session_config: {
		transcript: "built-in",
		row: (event) => ({
			key: at(event),
			icon: event.accepted ? "check" : "warning",
			message: sessionConfigLine(event),
		}),
	},
	subagent: builtIn,
	session_opened: builtIn,
	turn_input: builtIn,
	artifact_published: builtIn,
	harness_tools: builtIn,
	harness_tool_call: builtIn,
	message_queued: builtIn,
	permission_ask: builtIn,
	permission_answer: builtIn,
	message_inbound: builtIn,
	thread_started: node,
	thread_message: node,
	thread_message_changed: node,
	threads_stopped: node,
	action_proposed: node,
	action_resolved: node,
	compaction: node,
	usage_limit: node,
	provider_blocked: node,
	provider_retry: node,
	resume_scheduled: node,
	resumed: node,
	run_interrupted: node,
	agent_drift: node,
	pr_status: node,
	thread_rewound: {
		transcript: "node",
		row: (event) => ({
			key: at(event),
			icon: "activity",
			message: `Edited a message: ${event.turns ?? 0} turns folded, ${event.reverted.length} files set back, ${event.kept.length} kept`,
		}),
	},
	turn_reverted: node,
	rewind_undone: {
		transcript: "node",
		row: (event) => ({
			key: at(event),
			icon: "activity",
			message: `Undid an edit: ${event.restored.length} files restored, ${event.kept.length} kept`,
		}),
	},
	rewind_interrupted: {
		transcript: "node",
		row: (event) => ({
			key: at(event),
			icon: "warning",
			message: `Rewind interrupted: ${event.written.length} files may have changed`,
		}),
	},
	rewind_restored: {
		transcript: "node",
		row: (event) => ({
			key: at(event),
			icon: "check",
			message: `Restored an interrupted rewind: ${event.restored.length} files`,
		}),
	},
	pr_subscription: node,
	message_edited: hidden,
	message_withdrawn: hidden,
	ask_opened: hidden,
	ask_closed: hidden,
	agent_quota: hidden,
	turn_set_aside: hidden,
	turn_usage: hidden,
	wake_scheduled: hidden,
	pr_watch: hidden,
	message_received: hidden,
	plan: hidden,
	thought: builtIn,
	jobs_ended: builtIn,
	auto_paused: hidden,
	pull_request_linked: hidden,
	agent_loadout: hidden,
} as const satisfies { [K in EventKind]: EventView<EventOf<K>> };

/** Kinds a lane's transcript node draws; `transcript/registry.ts` must cover each. */
export type NodeEventKind = {
	[K in EventKind]: (typeof EVENT_VIEWS)[K]["transcript"] extends "node"
		? K
		: never;
}[EventKind];

/** Map one canonical event to a row, or null when it shouldn't be shown. */
export function canonicalEventToRow(event: CanonicalEvent): EventRow | null {
	const row = EVENT_VIEWS[event.kind].row as EventView["row"];
	return row ? row(event) : null;
}

export interface BranchGroup {
	branchId: string;
	focus: string | null;
	rows: EventRow[];
}

export interface GroupedEventRows {
	/** Per-branch rows, in first-seen branch order. */
	branches: BranchGroup[];
}

/**
 * Group canonical events by `branchId` for the branch-aware investigation stream.
 * PURE, same contract as {@link canonicalEventToRow}.
 *
 * Upserts by each row's `(branchId, seq)` key (see `EventRow.key`) so a replayed
 * or duplicated event overwrites its prior row in place rather than appending a
 * second copy — grouping stays idempotent under replay.
 */
export function groupEventsByBranch(
	events: CanonicalEvent[],
): GroupedEventRows {
	const branchOrder: string[] = [];
	const branchRows = new Map<string, Map<string, EventRow>>();
	const branchFocus = new Map<string, string>();

	for (const event of events) {
		const row = canonicalEventToRow(event);
		if (!row) continue;

		let rows = branchRows.get(event.branchId);
		if (!rows) {
			rows = new Map();
			branchRows.set(event.branchId, rows);
			branchOrder.push(event.branchId);
		}
		rows.set(row.key, row);

		if (
			!branchFocus.has(event.branchId) &&
			event.kind === "agent_step" &&
			event.label
		) {
			branchFocus.set(event.branchId, event.label);
		}
	}

	return {
		branches: branchOrder.map((branchId) => ({
			branchId,
			focus: branchFocus.get(branchId) ?? null,
			rows: Array.from(branchRows.get(branchId)?.values() ?? []),
		})),
	};
}

export interface StreamView extends GroupedEventRows {
	/** True only when the run really fanned out. */
	isMultiBranch: boolean;
	/** Single-branch rendering: one flat list. Empty otherwise. */
	flatRows: EventRow[];
}

/**
 * The stream panel's whole render decision, PURE and testable apart from React.
 *
 * A branch id is not a fan-out signal: a live fan-out shows `[b0]` before `b1`
 * arrives, and a cancelled run's terminal event is stamped `supervisor`
 * (`engine/src/supervisor/investigate.ts`). Only the branch COUNT is (#280).
 */
export function deriveStreamView(events: CanonicalEvent[]): StreamView {
	const grouped = groupEventsByBranch(events);
	const isMultiBranch = grouped.branches.length > 1;

	return {
		...grouped,
		isMultiBranch,
		flatRows: isMultiBranch ? [] : (grouped.branches[0]?.rows ?? []),
	};
}

// =============================================================================
// Transcript (#743): the conversation read like chat
// =============================================================================

/** Events that draw nothing: the Thinking line keeps counting across them (#1167). */
const HIDDEN_EVENTS: ReadonlySet<string> = new Set([
	"turn_usage",
	"harness_tools",
	"agent_quota",
	"turn_set_aside",
	"branch_done",
	"message_received",
]);

/** Gap before an agent step that earns a `Thought for Ns` line. */
export const THOUGHT_GAP_S = 20;
export { STALE_AFTER_S } from "./run-staleness";

export type OperatorState =
	| "started"
	| "resumed"
	| "asked"
	| "queued"
	| "sent_now"
	| "delivered"
	| "answered"
	| "not_delivered";

/** The ruling's words for an operator message's delivery (#743 §3c). */
export const OPERATOR_STATE_LABEL: Record<OperatorState, string> = {
	started: "Started the run",
	resumed: "Continued the run",
	asked: "Asked",
	queued: "Queued",
	sent_now: "Sent now",
	delivered: "Delivered",
	answered: "Answered",
	not_delivered: "Not delivered",
};

/** What the harness answered when the run set its model or effort (R4.2). */
export function sessionConfigLine(e: {
	option: "model" | "effort" | "speed";
	value: string;
	accepted: boolean;
	offered?: false;
}): string {
	if (e.option === "speed") {
		if (e.value !== "fast")
			return e.accepted ? "Standard speed" : "The agent kept its own speed";
		if (e.accepted) return "Fast is on";
		return e.offered === false
			? "This model has no Fast, so it runs at standard speed"
			: "The agent did not confirm Fast";
	}
	const what = e.option === "model" ? `model ${e.value}` : `${e.value} effort`;
	return e.accepted
		? `The agent took ${what}`
		: `The agent would not take ${what}`;
}

/** What the conversation shows of a file that went with a message (R4.3). */
export interface AttachmentView {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	/** Its offset into the message text, where its chip sat (#1101). */
	at?: number;
	/** A picture's own size, as it is shown upright. */
	width?: number;
	height?: number;
}

/** A message the API accepted that has not come back as an event yet. */
export interface PendingMessage {
	id: string;
	/** The id the API gave a queued message; its events carry it (#820). */
	messageId?: string;
	text: string;
	mode: "queue" | "now";
	at: string;
	undelivered?: boolean;
	/** The thread was idle: it starts a turn, so it never waits in the line. */
	startsTurn?: boolean;
	attachments?: AttachmentView[];
	quotes?: Quote[];
	references?: ReferenceRef[];
}

export interface TranscriptRun {
	status: string;
	live: boolean;
	/** A thread's kind and what it can do next decide its end line (#673 w59). */
	kind?: string | null;
	continuable?: boolean;
	/** How the last follow-up ended; read when its own events were dropped (#804 OBJ-028). */
	lastTurnOutcome?: string | null;
	/** Who stopped its last turn, from its status: a stop in the queue leaves no event. */
	stoppedBy?: StoppedBy;
	stopRequested?: boolean;
	error?: string | null;
	startedAt?: string | null;
	completedAt?: string | null;
	id?: string;
	/** The level the run's asks were answered at (#673 w21). */
	accessLevel?: AccessLevel | null;
	/** `interrupted`: a restart cut the run off (#981). */
	endReason?: string | null;
	/** The turn an interruption cut, until Resume continues it (#1334 L3). */
	cut?: { cause: string } | null;
	/** When a usage limit resets, for a Limited run's one plain line (sheet §10). */
	resetsAt?: string | null;
}

export type { AskState } from "./run-asks";

export type TranscriptItem =
	| {
			kind: "prose";
			key: string;
			text: string;
			at?: string;
			/** A retired report's JSON in an old transcript, folded under the text (#673 w8-14). */
			draft?: string;
	  }
	/** Where an ask was; it shows only when no step of the run carries it (#820). */
	| { kind: "ask"; key: string; askId: string }
	| { kind: "line"; key: string; text: string }
	/** A question you answered, collapsed to your choice and what happens next (#1101). */
	| { kind: "choice"; key: string; choice: string }
	/** An ask the run's level answered: allowed, or a mode switch refused (#673 w21). */
	| {
			kind: "level";
			key: string;
			outcome: "allowed" | "mode_kept" | "unattended";
			text: string;
	  }
	| {
			kind: "tools";
			key: string;
			count: number;
			summary: string;
			failed: number;
			running: number;
			/** The turn ended with calls unanswered: they read "not finished", never "running". */
			unfinished?: boolean;
			/** The counts behind `summary`, so neighbouring groups can be said as one. */
			tally?: ToolTally;
			rows: EventRow[];
			/** The tool calls in the group, so their steps can be found. */
			callIds: string[];
			/** When the group opened and its last call or result came, for a turn's duration. */
			at?: string;
			until?: string;
	  }
	/** A PrismaLens tool call no ordinary call carries, with its outcome line (#1020). */
	| {
			kind: "gateway";
			key: string;
			node: NodeKind;
			name: string;
			input?: unknown;
			outcome: string | null;
			failed: boolean;
			at: string;
	  }
	/** Thinking before the next step; `text` when the agent sent its words. */
	| { kind: "thought"; key: string; seconds: number; text?: string }
	/** One node where a sub-agent started; its own steps live in its view (#1025). */
	| { kind: "subagent"; key: string; at: string; agent: SubagentView }
	/** A page the agent published, drawn where it was published (#871). */
	| {
			kind: "artifact";
			key: string;
			/** The publishing event's `branch:seq`, the page's stable address. */
			at: string;
			artifact: Artifact;
	  }
	| {
			kind: "divider";
			key: string;
			text: string;
			/** PrismaLens's restart gap, announced as a separator (#981). */
			separator?: boolean;
			/** A session boundary (#1166); `input` is the key of the item whose `inputs` show what a new session got. */
			session?: SessionOpening;
			input?: string;
	  }
	/** What PrismaLens sent the agent in a turn no message started, such as an alert's first. */
	| { kind: "input"; key: string; inputs: TurnInputRef[] }
	/** Counts up from `since`, the last event that drew something, on the shared clock in its own leaf (#874). */
	| {
			kind: "thinking";
			key: string;
			since: string;
			/** The agent's own question it stopped for, answered in the dock. */
			question?: { askId: string; title: string };
			/** The thread status's quiet start, the header's one source; null when it is not quiet. */
			quiet?: string | null;
	  }
	| {
			kind: "operator";
			waits?: AskTime[];
			key: string;
			text: string;
			at: string;
			state: OperatorState;
			mode: "queue" | "now";
			attachments: AttachmentView[];
			/** What the message quoted and referenced, as its chips sat in the box (#1024). */
			quotes?: Quote[];
			references?: ReferenceRef[];
			/** Queued behind a usage limit rather than the agent's next pause (#1101 §10). */
			waitingOn?: "limit";
			/** PrismaLens wrote it after a restart; never labelled "You" (#981). */
			restart?: RestartVia;
			/** With `restart`: the end line above says the stop, so this row says only when it resumed. */
			stopSaid?: boolean;
			/** PrismaLens wrote it to resume (a limit's reset, a wake); never labelled "You" (#1193). */
			system?: MessageCause;
			/** With `restart`: what was unusual about the session it resumed in, in words (#1166). */
			session?: string;
			/** The code a reopened session continued at. */
			code?: string;
			/** What the agent got for this message, one per try (#1166). */
			inputs?: TurnInputRef[];
			/** A wake, schedule, PR or thread delivered it: drawn as that source, never "You". */
			inbound?: InboundRow;
			/** Set when a connected app wrote any of it: never labelled "You" or edited as yours. */
			senders?: MessageSender[];
			/** Who else sent it before the others while it waited: "you" or a name. */
			nowBy?: string;
			/** The queued message it was, when its agent went on after taking it and can't say it read it. */
			unproven?: string;
			/** The agent got it while it worked, and went on. */
			steered?: true;
			/** The id it was sent under. */
			messageId?: string;
			/** Its event's seq: where its turn starts, for the turn's snapshot (#1110). */
			seq?: number;
			/** When its turn's last work came, once the turn is over: the server times a folded turn so too. */
			ended?: string;
	  }
	| {
			kind: "end";
			key: string;
			tone: "done" | "failed" | "stale";
			text: string;
			/** A failed run's raw error, for the one failure sentence (failure-sentence.ts). */
			error?: string | null;
			at?: string | null;
			/** The app or thread that stopped it: `text` starts with its `stoppedWords`. */
			stoppedBy?: StoppedBy;
			detail?: string;
			path?: string;

			/** What the box can do next, under the line (run-end-line.ts). */
			hint?: string | null;
			/** A restart cut the run off and nothing took it up: the card offers Resume (#981). */
			interrupted?: boolean;
	  }
	| { kind: "empty"; key: string; text: string }
	/** An event kind no branch here handles, drawn by a lane's registry entry (transcript/registry.ts). */
	| {
			kind: "node";
			key: string;
			event: CanonicalEvent;
			/** On a received message: who else sent it before the others, "you" or a name. */
			nowBy?: string;
			/** On a received message its agent got while it worked: `wentOn` when it can't say it read it. */
			steered?: "read" | "wentOn";
			/** What you did to a thread's message while it waited. */
			changed?: "edited" | "removed";
			inputs?: TurnInputRef[];
	  }
	/** An incoming message, its states and provider retries folded into one row (#1101 cat 17 item 9). */
	| { kind: "inbound"; key: string; row: InboundRow }
	/** What became of a call that waited on your approval, never drawn as your message (#1101 cat 9). */
	| {
			kind: "outcome";
			key: string;
			at: string;
			verdict: OutcomeVerdict;
			title: string;
			text: string;
			inputs?: TurnInputRef[];
	  };

/** A `turn_input` event as the transcript needs it (#1166). */
export interface TurnInputRef {
	runId: string;
	inputId: string;
	attempt: number;
	chars: number;
	recorded: boolean;
}

const DELEGATE_TOOL = /^(task|agent|delegate)/i;

/** How another thread's message reaches this one's agent (`treeMessageText`); older rows used the tree form. */
const THREAD_DELIVERY = /^\[Message from (.+?) \((\/[^)\s]+)\)\] ([\s\S]*)$/;
const TREE_DELIVERY = /^\[FROM (.+?) #(\d+)\] ([a-z_]+): ([\s\S]*)$/;

/** How sure it is that a message given while the agent worked was read. */
const steeredBy = (e: { wentOn?: true }) =>
	e.wentOn ? ("wentOn" as const) : ("read" as const);

/** Who sent a waiting message before the others, when that was not its own sender. */
function cutInBy(
	e: Extract<CanonicalEvent, { kind: "operator_message" }>,
): string | undefined {
	const by = e.nowBy;
	if (!by) return undefined;
	const own = originOf(e);
	if (by.id ? by.id === own.id : by.kind === own.kind) return undefined;
	return by.kind === "person" ? "you" : senderName({ text: "", origin: by });
}

/** What stands at the conversation's end: each waiting, handed or unread message's id, and the opening one's `seq`. */
export interface ShownBelow {
	ids: ReadonlySet<string>;
	opening?: number;
}

/**
 * One message, one place (#1334): at the conversation's end while it is listed there; else its
 * arrival row until the agent has it, and its card or bubble from then on.
 */
export function onceEach(
	items: TranscriptItem[],
	events: ReadonlyArray<CanonicalEvent>,
	below: ShownBelow = { ids: new Set() },
): TranscriptItem[] {
	const read = new Set<string>();
	const readText = new Set<string>();
	const cards = new Set<string>();
	for (const e of events) {
		if (e.kind === "thread_message" && e.messageId) cards.add(e.messageId);
		if (e.kind !== "operator_message") continue;
		if (e.messageId) read.add(e.messageId);
		else {
			// A reopen's message carries no id; its text names it.
			const text = threadDelivery(e)?.text;
			if (text) readText.add(text);
		}
	}
	const arrived = new Map(
		items.flatMap((i) =>
			i.kind === "inbound" ? [[i.row.messageId, i.row.state] as const] : [],
		),
	);
	const text = (i: TranscriptItem) =>
		i.kind === "node" && i.event.kind === "thread_message" ? i.event.text : "";
	const done = new Set(
		items.flatMap((i) => {
			const id = idOf(i);
			if (!id) return [];
			return read.has(id) ||
				readText.has(text(i)) ||
				(arrived.get(id) === "delivered" && cards.has(id))
				? [id]
				: [];
		}),
	);
	return items.filter((i) => {
		if (i.kind === "operator" && i.seq !== undefined && i.seq === below.opening)
			return false;
		const id = idOf(i);
		if (!id) return true;
		if (below.ids.has(id)) return false;
		if (!arrived.has(id)) return true;
		return i.kind === "inbound" ? !done.has(id) : done.has(id);
	});
}

/** The message a row draws; a row for the agent's own message to another thread draws none. */
function idOf(i: TranscriptItem): string | undefined {
	if (i.kind === "inbound") return i.row.messageId;
	if (i.kind === "operator")
		return i.messageId ?? /^(?:queued|pending)-(.+)$/.exec(i.key)?.[1];
	if (i.kind === "node" && i.event.kind === "thread_message")
		return i.event.direction === "received" ? i.event.messageId : undefined;
	return undefined;
}

/**
 * A message another thread sent, by its recorded origin; null for any other message. One from
 * before messages recorded an origin is read from the text it was delivered as (#1101).
 */
export function threadDelivery(e: {
	runId: string;
	branchId: string;
	path: string[];
	seq: number;
	ts: string;
	text: string;
	origin?: MessageOrigin;
}): Extract<CanonicalEvent, { kind: "thread_message" }> | null {
	if (e.origin) {
		const { kind, id, name, link } = e.origin;
		if (kind !== "thread" && kind !== "child") return null;
		return {
			kind: "thread_message",
			runId: e.runId,
			branchId: e.branchId,
			path: e.path,
			seq: e.seq,
			ts: e.ts,
			direction: "received",
			peerId: id ?? "",
			peerTitle: name ?? "A thread",
			peerLink: link ?? "",
			text: e.text.trim(),
			mode: "queue",
		};
	}
	const now = THREAD_DELIVERY.exec(e.text);
	if (now)
		return {
			kind: "thread_message",
			runId: e.runId,
			branchId: e.branchId,
			path: e.path,
			seq: e.seq,
			ts: e.ts,
			direction: "received",
			peerId: (now[2] as string).split("/").pop() ?? "",
			peerTitle: now[1] as string,
			peerLink: now[2] as string,
			text: (now[3] as string).trim(),
			mode: "queue",
		};
	const m = TREE_DELIVERY.exec(e.text);
	if (!m) return null;
	return {
		kind: "thread_message",
		runId: e.runId,
		branchId: e.branchId,
		path: e.path,
		seq: e.seq,
		ts: e.ts,
		direction: "received",
		peerId: `#${m[2]}`,
		peerRole: m[1] as string,
		peerLink: "",
		type: m[3] as Extract<CanonicalEvent, { kind: "thread_message" }>["type"],
		text: (m[4] as string).trim(),
		mode: "queue",
	};
}

export function seconds(from: string, to: number): number {
	return Math.max(0, Math.round((to - new Date(from).getTime()) / 1000));
}

function plural(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

interface OpenGroup {
	item: Extract<TranscriptItem, { kind: "tools" }>;
	calls: Map<string, StreamToolResult | null>;
}

export { type FileVerb, fileVerb };

const FILE_PAST: Record<FileVerb, string> = {
	read: "read",
	write: "wrote",
	edit: "edited",
	delete: "deleted",
	move: "moved",
};

/** A tool group's calls counted by what they did. */
export interface ToolTally {
	files: Partial<Record<FileVerb, number>>;
	search: number;
	source: number;
	other: number;
	running: number;
	refused: number;
	failedFiles: number;
}

export function tallyTools(
	results: (StreamToolResult | null)[],
	refused?: ReadonlySet<string>,
): ToolTally {
	const t: ToolTally = {
		files: {},
		search: 0,
		source: 0,
		other: 0,
		running: 0,
		refused: 0,
		failedFiles: 0,
	};
	for (const r of results) {
		if (!r) t.running++;
		// A refused call never ran: "wrote 1 file" would say it did (#1101 cat 9).
		else if (refused?.has(r.toolCallId)) t.refused++;
		else if (r.toolCategory === "file") {
			if (!r.ok) {
				t.failedFiles++;
				continue;
			}
			const verb = fileVerb(r.name);
			t.files[verb] = (t.files[verb] ?? 0) + 1;
		} else if (r.toolCategory === "search") t.search++;
		else if (r.toolCategory) t.source++;
		else t.other++;
	}
	return t;
}

/** `read 2 files, searched 1 pattern`: a tally in words. */
export function sayTally(t: ToolTally, ended = false): string {
	const parts: string[] = [];
	for (const verb of Object.keys(FILE_PAST) as FileVerb[]) {
		const n = t.files[verb];
		if (n) parts.push(`${FILE_PAST[verb]} ${plural(n, "file", "files")}`);
	}
	if (t.search)
		parts.push(`searched ${plural(t.search, "pattern", "patterns")}`);
	if (t.source) parts.push(`queried ${plural(t.source, "source", "sources")}`);
	if (t.other) parts.push(`ran ${plural(t.other, "command", "commands")}`);
	if (t.running)
		parts.push(`${t.running} ${ended ? "not finished" : "running"}`);
	if (!parts.length && t.failedFiles)
		parts.push(
			`${plural(t.failedFiles, "file operation", "file operations")} failed`,
		);
	else if (!parts.length && t.refused) parts.push("nothing ran");
	return parts.join(", ");
}

/** What a tool group did, by category. */
export function summarizeTools(
	results: (StreamToolResult | null)[],
	opts: { ended?: boolean; refused?: ReadonlySet<string> } = {},
): string {
	return sayTally(tallyTools(results, opts.refused), opts.ended);
}

function delegateTitle(call: { name: string; args: Record<string, unknown> }) {
	const d = call.args.description;
	return typeof d === "string" && d.trim() ? d.trim() : call.name;
}

/** `api@1a2b3c4, worker@5d6e7f8`, or the lone short sha for one repo (#747). */
export function pinnedTo(
	workspace: { repos: { name: string; head: string }[] } | null | undefined,
): string | undefined {
	const repos = workspace?.repos ?? [];
	if (repos.length === 0) return undefined;
	if (repos.length === 1) return repos[0]?.head.slice(0, 7);
	return repos.map((r) => `${r.name}@${r.head.slice(0, 7)}`).join(", ");
}

/** `token A`, `machine git (gh, sumit)`, `public`; a fallback says the machine's own git was refused (#673). */
export function credentialLabel(c: RunCredential): string {
	return c.fallback ? `${c.label} (your machine's git was refused)` : c.label;
}

/**
 * The `Code:` clause of a run (UI placement, #673): which credential cloned each
 * repository, with the full source and fingerprint for the tooltip. Null on a run
 * from before credentials were recorded, or one that read no code.
 */
export function runCodeClause(
	workspace:
		| { repos: { name: string; credential?: RunCredential }[] }
		| null
		| undefined,
): { text: string; title: string } | null {
	const repos = (workspace?.repos ?? []).flatMap((r) =>
		r.credential ? [{ name: r.name, credential: r.credential }] : [],
	);
	if (repos.length === 0) return null;
	const labels = repos
		.map((r) => credentialLabel(r.credential))
		.filter((label, i, all) => all.indexOf(label) === i);
	const title = repos
		.map((r) => {
			const detail = `${credentialLabel(r.credential)}, via ${r.credential.via}`;
			return repos.length > 1 ? `${r.name}: ${detail}` : detail;
		})
		.join("\n");
	return { text: `Code: ${labels.join(", ")}`, title };
}

/** The line before a follow-up's first message: the same session, and the code it reopened at. */
export function resumedLine(resumed: { name: string; head: string }[]): string {
	const at = pinnedTo({ repos: resumed });
	return at
		? `Resumed in the same session, code at ${at}`
		: "Resumed in the same session";
}

/** A follow-up's first message: an Ask, or the run continued to its report (#673 walk 4). */
function followUpState(
	followUp: "chat" | "continue" | undefined,
	kind: string | null | undefined,
): OperatorState {
	if (followUp === "chat" || (!followUp && kind === "chat")) return "asked";
	return "resumed";
}

function transcriptPath(runId?: string): string {
	return `data/runs/${runId ?? "<id>"}/transcript.jsonl`;
}

/** A stopped run's standing line: when, and after how long (walk f26). */
/** "us-east-2", or "eu-west-1, Other: later" across a question's parts; null for any other ask. */
function chosenWords(
	ask: PendingAsk,
	answer: Extract<CanonicalEvent, { kind: "ask_closed" }>["answer"],
): string | null {
	if (ask.kind !== "question" || answer?.kind !== "question") return null;
	const words = (ask.questions ?? []).flatMap((q) => {
		const a = answer.answers[q.id];
		const picked = (a?.options ?? []).map(
			(id) => q.options.find((o) => o.id === id)?.label ?? id,
		);
		return a?.other ? [...picked, `Other: ${a.other}`] : picked;
	});
	return words.length ? words.join(", ") : null;
}

/**
 * A provider or host stop is Limited or Blocked, never Failed: the state the header and the row
 * read, once; the dock says the cause and offers its fix (sheet §10, #1193).
 */
function providerStopEnd(
	run: TranscriptRun | undefined,
): Extract<TranscriptItem, { kind: "end" }> | null {
	if (!run || run.status !== "failed") return null;
	const reason = stopReasonOf({
		status: run.status,
		endReason: run.endReason ?? null,
		error: run.error ?? null,
	});
	const state = reason ? stopReasons.get(reason).status : null;
	if (state !== "limited" && state !== "blocked") return null;
	return {
		kind: "end",
		key: "provider-stop",
		tone: "stale",
		text:
			state === "blocked"
				? run.completedAt
					? `Blocked at ${formatClock(run.completedAt)}`
					: "Blocked"
				: run.resetsAt
					? `Usage limit reached. Resumes ${formatClock(run.resetsAt)}`
					: "Usage limit reached",
	};
}

function stoppedLine(
	run: TranscriptRun,
	fallback: string | null,
	by?: StoppedBy,
): Extract<TranscriptItem, { kind: "end" }> {
	const at = run.completedAt ?? fallback;
	const took =
		run.startedAt && run.completedAt
			? seconds(run.startedAt, new Date(run.completedAt).getTime())
			: null;
	return {
		kind: "end",
		key: "stopped",
		tone: "stale",
		text: stopLine(at, by),
		...(by ? { stoppedBy: by } : {}),
		detail: took !== null ? `after ${formatElapsed(took)}` : undefined,
	};
}

const LEVEL_OUTCOMES = new Set(["allowed", "mode_kept", "unattended"]);
const REFUSED = new Set([
	"denied",
	"timed_out",
	"unattended",
	"stopped",
	"restarted",
]);
const READS = new Set(["read", "search"]);

/** The one line an ask the level answered leaves; reads, searches and housekeeping leave none (#673 w21). */
function levelLine(
	event: Extract<CanonicalEvent, { kind: "permission_answer" }>,
	level: AccessLevel | null | undefined,
): Omit<Extract<TranscriptItem, { kind: "level" }>, "key"> | null {
	if (!LEVEL_OUTCOMES.has(event.outcome)) return null;
	const outcome = event.outcome as "allowed" | "mode_kept" | "unattended";
	const title = event.title ?? "A tool call";
	if (outcome === "allowed") {
		if (event.toolKind && READS.has(event.toolKind)) return null;
		if (isQuietCall(title)) return null;
		return {
			kind: "level",
			outcome,
			text: level
				? `Allowed at ${ACCESS_LEVEL_LABEL[level]}: ${title}`
				: `Allowed: ${title}`,
		};
	}
	if (outcome === "unattended")
		return {
			kind: "level",
			outcome,
			text: `Refused, nobody was there to approve: ${title}`,
		};
	return {
		kind: "level",
		outcome,
		text: `Mode switch refused: ${title}`,
	};
}

/**
 * The conversation as chat (#743 §3c): the agent's prose, tool calls folded to
 * one line per group, `Thought for Ns` for gaps, operator blocks with their
 * delivery state, and one end line. PURE, and blind to the time: a live
 * counter reads the clock where it is drawn.
 */
export function deriveTranscript(
	events: CanonicalEvent[],
	opts: {
		run?: TranscriptRun;
		pending?: PendingMessage[];
		/** The picker's name for a model id (`haiku` reads `Haiku 5.5`, #673 w5-3). */
		modelName?: (id: string) => string;
		/** An agent's label for its id, for the handoff record. */
		agentName?: (id: string) => string;
		/** Kinds a lane draws (`hasTranscriptNode`); only events no branch handles reach it. */
		nodes?: (kind: string) => boolean;
		/** What the record held before a window's first event, so mid-record rows read the same (#1101). */
		prior?: { agent: boolean; ended: boolean; operators: number };
		/** False when the window stops before the record's end: no end, queue or live lines. */
		atTail?: boolean;
	} = {},
): TranscriptItem[] {
	const { run, pending = [], prior, atTail = true } = opts;
	const items: TranscriptItem[] = [];
	// Each incoming message is one row, found again by its id as later states arrive.
	const inboundAt = new Map<string, number>();
	// An in-loop cut moves later rows up one; their stored indexes follow.
	const cutItem = (i: number) => {
		items.splice(i, 1);
		for (const [id, at] of Array.from(inboundAt))
			if (at > i) inboundAt.set(id, at - 1);
		if (standingAt > i) standingAt--;
		if (lastFollowUpAt > i) lastFollowUpAt--;
	};
	// The PR a watch last met or let go, for the incoming row its wake brings.
	let watchedPr: string | undefined;
	// A usage limit holds until a resume: queued messages wait on it, not on a pause.
	let limited = false;
	const gateway = matchGateway(events);
	/** Rename calls, said as one "Named" line and kept out of every group. */
	const named = new Set<string>();
	// A stop event says the stop for its own turn, which starts at each operator message.
	const turnOf = new Map<CanonicalEvent, number>();
	const stopTurns = new Set<number>();
	let turn = 0;
	for (const e of events) {
		if (e.kind === "operator_message") turn++;
		turnOf.set(e, turn);
		if (e.kind === "usage_limit" || e.kind === "provider_blocked")
			stopTurns.add(turn);
	}
	const stoppedIn = (e: CanonicalEvent | undefined) =>
		e !== undefined && stopTurns.has(turnOf.get(e) ?? 0);
	// The run's stop classifies its last error only: an earlier one, before a resume, keeps its own message.
	const lastError = events.findLast((e) => e.kind === "error");
	let group: OpenGroup | null = null;
	let lastTs: string | null = null;
	let visibleTs: string | null = null;
	/** The last event that times the turn: what opens the next one is not its work. */
	let workedTs: string | null = null;
	let sawAgent = prior?.agent ?? false;
	let sawError = false;
	/** PrismaLens tool asks by id, so a closed one names the options you picked. */
	const toolAsks = new Map<string, PendingAsk>();
	const openAsks = new Set<string>();
	// A provider stop's own event draws its line; without one the run's end reason does.
	const stopRecorded = events.some(
		(e) => e.kind === "usage_limit" || e.kind === "provider_blocked",
	);
	/** Accepted model config lines since the last opening; its divider says the model instead. */
	const modelLines = new Set<string>();
	/** An opening its own event drew since the last message: that message draws no legacy divider. */
	let openedByEvent = false;
	/** The last opening drawn or passed over; the next one is unusual only against it. */
	let opening: SessionOpening | null = null;
	/** What started the turn, which holds what the agent got; undefined before the window's first. */
	let turnOwner: { inputs?: TurnInputRef[] } | null | undefined;
	/** A carried message whose received row is recorded after its turn starts, and the row holding its input meanwhile. */
	let awaiting: {
		messageId?: string;
		text?: string;
		row?: Extract<TranscriptItem, { kind: "input" }>;
		nowBy?: string;
		steered?: "read" | "wentOn";
	} | null = null;
	// The run's first end (stop, failure) is its standing; any later end is a follow-up's.
	let sawEnd = prior?.ended ?? false;
	/** PrismaLens stopped during the turn being read. */
	let cutThisTurn = false;
	let standingAt = -1;
	let lastFollowUpAt = -1;
	const operators: {
		item: Extract<TranscriptItem, { kind: "operator" }>;
		brief: boolean;
		/** Its run ended in an error, or PrismaLens stopped during it. */
		cutOff?: boolean;
	}[] = [];
	const asks = new Map<string, boolean>();
	/** Which group lists each call: a late result or a re-announced call joins it (#673 w5-1). */
	const callGroup = new Map<string, OpenGroup>();
	const delegated = new Set<string>();
	// A tree message's own line says it; the operator message that carried it is not drawn twice (#1024).
	const carried = new Set(
		events.flatMap((e) =>
			e.kind === "thread_message" && e.messageId ? [e.messageId] : [],
		),
	);
	const editedMessages = new Set<string>();
	// A reopen's operator message carries no message id; the received card's text names it.
	const carriedText = new Set(
		events.flatMap((e) =>
			e.kind === "thread_message" && e.direction === "received" ? [e.text] : [],
		),
	);
	const queued = new Map<
		string,
		Extract<CanonicalEvent, { kind: "message_queued" }>
	>();
	// Calls a person or the run's level refused: they never ran.
	const askCall = new Map<string, string>();
	const refused = new Set<string>();
	for (const e of events) {
		if (e.kind === "permission_ask" && e.toolCallId)
			askCall.set(e.askId, e.toolCallId);
		else if (e.kind === "permission_answer" && REFUSED.has(e.outcome)) {
			const call = askCall.get(e.askId);
			if (call) refused.add(call);
		}
	}
	const subagents = new Map(
		deriveSubagents(events, { ended: run ? !run.live : false }).map((s) => [
			s.sessionId,
			s,
		]),
	);
	// An agent that sends sub-agent sessions draws each where it started, not where it was delegated.
	const sessions = Array.from(subagents.values()).some((s) => !s.fallback);
	const placed = new Set<string>();
	const placeSubagent = (id: string, key: string) => {
		const agent = subagents.get(id);
		if (!agent || placed.has(id)) return;
		placed.add(id);
		closeGroup();
		items.push({ kind: "subagent", key, at: agent.startedAt, agent });
	};

	const groups: OpenGroup[] = [];
	const closeGroup = () => {
		group = null;
	};
	const openGroup = (key: string, at?: string): OpenGroup => {
		if (group) return group;
		const item: Extract<TranscriptItem, { kind: "tools" }> = {
			kind: "tools",
			key: `tools-${key}`,
			...(at ? { at, until: at } : {}),
			count: 0,
			summary: "",
			failed: 0,
			running: 0,
			rows: [],
			callIds: [],
		};
		items.push(item);
		group = { item, calls: new Map() };
		groups.push(group);
		return group;
	};
	const refresh = (g: OpenGroup) => {
		const results = Array.from(g.calls.values());
		g.item.count = g.calls.size;
		g.item.callIds = Array.from(g.calls.keys());
		g.item.failed = results.filter((r) => r && !r.ok).length;
		g.item.running = results.filter((r) => !r).length;
		g.item.tally = tallyTools(results, refused);
		g.item.summary = sayTally(g.item.tally, g.item.unfinished);
	};
	// A stopped or resumed turn left its open calls behind; none of them still runs (#673 walk 4, QA-07).
	const endOpenCalls = () => {
		for (const g of groups)
			if (g.item.running > 0 && !g.item.unfinished) {
				g.item.unfinished = true;
				refresh(g);
			}
	};
	const answerPending = () => {
		for (const o of operators) {
			if (
				!o.brief &&
				(o.item.state === "delivered" || o.item.state === "sent_now")
			) {
				o.item.state = "answered";
			}
		}
	};

	for (const event of events) {
		const wait = askTime(event);
		const owner = operators.at(-1)?.item;
		if (wait && owner) {
			owner.waits ??= [];
			owner.waits.push(wait);
		}
		if (event.kind === "operator_message" && owner && workedTs)
			owner.ended = workedTs;
		if (timesTurn(event)) workedTs = event.ts;
		const key = `${event.branchId}-${event.seq}`;
		if (isSubagentStep(event)) {
			lastTs = event.ts;
			visibleTs = event.ts;
			const head = laneOf(event)[0] as string;
			if (subagents.get(head)?.fallback && !delegated.has(head))
				placeSubagent(head, `subagent-${head}`);
			continue;
		}
		if (
			event.kind === "agent_step" &&
			lastTs &&
			seconds(lastTs, new Date(event.ts).getTime()) >= THOUGHT_GAP_S
		) {
			items.push({
				kind: "thought",
				key: `thought-${key}`,
				seconds: seconds(lastTs, new Date(event.ts).getTime()),
			});
			closeGroup();
		}
		const thoughtFor =
			event.kind === "thought" && lastTs
				? seconds(lastTs, new Date(event.ts).getTime())
				: 0;
		lastTs = event.ts;
		if (!HIDDEN_EVENTS.has(event.kind)) visibleTs = event.ts;
		if (
			event.kind === "usage_limit" &&
			(event.mode ?? "usage_limit") === "usage_limit"
		)
			limited = true;
		else if (event.kind === "resumed") limited = false;

		if (event.kind === "run_interrupted") cutThisTurn = true;
		else if (event.kind === "operator_message") cutThisTurn = false;
		if (event.kind === "error" || event.kind === "run_interrupted") {
			const ended = operators.at(-1);
			if (ended) ended.cutOff = true;
		}
		switch (event.kind) {
			case "jobs_ended":
				// The rest of the line is advice for the agent.
				items.push({
					kind: "divider",
					key: `jobs-ended-${key}`,
					text: event.text.replace(/\. Re-arm what you still need\.$/, ""),
				});
				break;
			case "pr_watch":
				if (event.phase === "met" || event.phase === "expired")
					watchedPr = event.prId;
				break;
			case "thought":
				// A sub-agent's thinking is its own view's.
				if (laneOf(event).length > 0 || !event.text.trim()) break;
				closeGroup();
				items.push({
					kind: "thought",
					key: `thought-${key}`,
					seconds: thoughtFor,
					text: event.text.trim(),
				});
				break;
			case "agent_step": {
				sawAgent = true;
				const { text, draft } = splitAgentText(event.text.trim());
				if (text || draft) {
					closeGroup();
					items.push({
						kind: "prose",
						key,
						text,
						at: event.ts,
						...(draft ? { draft } : {}),
					});
					answerPending();
				}
				for (const call of event.toolCalls) {
					if (
						callGroup.has(call.toolCallId) ||
						delegated.has(call.toolCallId) ||
						named.has(call.toolCallId)
					)
						continue;
					// Naming the thread is housekeeping: one quiet line, never a step or a command (#1104).
					if (isRenameCall(call.name)) {
						named.add(call.toolCallId);
						// Codex nests a tool's own arguments under `arguments`.
						const { title: given } = {
							...(call.args.arguments as object | undefined),
							...call.args,
						} as { title?: unknown };
						const title = typeof given === "string" ? given.trim() : "";
						if (title) {
							closeGroup();
							items.push({
								kind: "line",
								key: `${key}-${call.toolCallId}`,
								text: `Named · ${title}`,
							});
						}
						continue;
					}
					if (DELEGATE_TOOL.test(call.name)) {
						delegated.add(call.toolCallId);
						if (subagents.get(call.toolCallId)?.fallback) {
							placeSubagent(call.toolCallId, `subagent-${call.toolCallId}`);
							continue;
						}
						if (sessions) continue;
						closeGroup();
						items.push({
							kind: "line",
							key: `${key}-${call.toolCallId}`,
							text: `Delegated a sub-agent: ${delegateTitle(call)}`,
						});
						continue;
					}
					const g = openGroup(key, event.ts);
					g.item.until = event.ts;
					g.calls.set(call.toolCallId, null);
					callGroup.set(call.toolCallId, g);
					const row = canonicalEventToRow({ ...event, toolCalls: [call] });
					if (row)
						g.item.rows.push({
							...row,
							message: `${call.name}(${JSON.stringify(call.args)})`,
							key: `${key}-${call.toolCallId}`,
							callId: call.toolCallId,
						});
					refresh(g);
				}
				break;
			}
			case "tool_result": {
				const id = event.result.toolCallId;
				if (named.has(id)) break;
				const g: OpenGroup =
					callGroup.get(id) ?? group ?? openGroup(key, event.ts);
				g.item.until = event.ts;
				callGroup.set(id, g);
				g.calls.set(id, event.result);
				const row = canonicalEventToRow(event);
				if (row) g.item.rows.push(row);
				refresh(g);
				break;
			}
			case "operator_message": {
				// A carried message is drawn by its card; its queued copy must not redraw it at the tail.
				if (event.messageId) queued.delete(event.messageId);
				// Another thread's brief opens this one: it stays the opening message, whose row names the starter.
				const isFirst =
					!sawAgent && operators.length === 0 && !prior?.operators;
				const fromThread =
					isFirst && event.origin ? null : threadDelivery(event);
				const nowBy = cutInBy(event);
				if (
					(event.messageId && carried.has(event.messageId)) ||
					(fromThread && carriedText.has(fromThread.text))
				) {
					const card =
						items.findLast(
							(i): i is Extract<TranscriptItem, { kind: "node" }> =>
								i.kind === "node" &&
								i.event.kind === "thread_message" &&
								i.event.direction === "received" &&
								(event.messageId && i.event.messageId
									? i.event.messageId === event.messageId
									: i.event.text === fromThread?.text),
						) ?? null;
					// Drawn where the agent read it, as any other message.
					if (card && card !== items.at(-1)) {
						closeGroup();
						cutItem(items.indexOf(card));
						items.push(card);
					}
					turnOwner = card;
					if (card && nowBy) card.nowBy = nowBy;
					if (card && event.midTurn) card.steered = steeredBy(event);
					if (!card)
						awaiting = {
							messageId: event.messageId,
							text: fromThread?.text,
							nowBy,
							...(event.midTurn ? { steered: steeredBy(event) } : {}),
						};
					break;
				}
				const env = outcomeOf(event);
				if (env) {
					closeGroup();
					items.push({
						kind: "outcome",
						key,
						at: event.ts,
						verdict: env.verdict,
						title: env.title,
						text: env.text,
					});
					turnOwner = items.at(-1) as typeof turnOwner;
					break;
				}
				if (fromThread) {
					closeGroup();
					items.push({
						kind: "node",
						key,
						event: fromThread,
						...(nowBy ? { nowBy } : {}),
						...(event.midTurn ? { steered: steeredBy(event) } : {}),
					});
					turnOwner = items.at(-1) as typeof turnOwner;
					break;
				}
				closeGroup();
				if (event.resumed) endOpenCalls();
				// A follow-up's first message is the boundary, whether or not the end before it was kept (#804 OBJ-028).
				if (event.resumed && !sawEnd) {
					sawEnd = true;
					// The run's end is this boundary's only when it came before the message.
					const endedAfter =
						!!run?.completedAt &&
						Date.parse(run.completedAt) > Date.parse(event.ts);
					if (run?.status === "cancelled" && run.completedAt && !endedAfter) {
						standingAt = items.length;
						items.push(stoppedLine(run, null));
					} else if (endedAfter) {
						// A later turn failed: its own place says so.
					} else if (run?.status === "failed" && providerStopEnd(run)) {
						sawError = true;
						if (!stopRecorded) {
							standingAt = items.length;
							items.push(providerStopEnd(run) as TranscriptItem);
						}
					} else if (run?.status === "failed") {
						standingAt = items.length;
						sawError = true;
						items.push({
							kind: "end",
							key: "failed",
							tone: "failed",
							text: `Failed: ${run.error ?? "no error was recorded"}`,
							error: run.error,
							at: run.completedAt ?? null,
							path: transcriptPath(run.id),
						});
					}
				}
				if (event.messageId) queued.delete(event.messageId);
				const via = event.via;
				const names = {
					agent: opts.agentName ?? ((id: string) => id),
					model: opts.modelName ?? ((id: string) => id),
				};
				const code = event.resumed ? pinnedTo({ repos: event.resumed }) : null;
				const notice = via?.session
					? sessionNotice(via.session, names, opening, code)
					: null;
				if (via?.session) opening = via.session;
				if (via?.restart) {
					// The resumed message's own row is the one restart line (#1101 cat 23).
					const cut = items.findLastIndex(
						(i) => i.kind === "node" && i.event.kind === "run_interrupted",
					);
					if (cut >= 0) cutItem(cut);
				} else if (openedByEvent) {
					// Its opening's own divider is already drawn (#1166).
					openedByEvent = false;
				} else if (via?.session) {
					if (notice)
						items.push({
							kind: "divider",
							key: `session-${key}`,
							text: notice,
							session: via.session,
						});
				} else if (event.resumed && via?.handoff)
					items.push({
						kind: "line",
						key: `handoff-${key}`,
						text: handoffRecord({ ...via, handoff: via.handoff }, event.ts, {
							agent: opts.agentName ?? ((id) => id),
							model: opts.modelName ?? ((id) => id),
						}),
					});
				else if (event.resumed)
					items.push({
						kind: "divider",
						key: `resumed-${key}`,
						text: resumedLine(event.resumed),
					});
				openedByEvent = false;
				// A try that ended before its agent ran sends the same message again: one row, its last try's.
				const tried = operators.at(-1);
				const unsent = tried?.item;
				if (
					(tried?.cutOff || (!sawAgent && event.delivered)) &&
					unsent?.state === "not_delivered" &&
					unsent.text === event.text
				) {
					cutItem(items.indexOf(unsent));
					operators.pop();
				}
				// The run's first message started it; it never waited for a pause (#673).
				const brief = !sawAgent && operators.length === 0 && !prior?.operators;
				// A wake, schedule or PR message: its own row says who sent it, never "You".
				const inboundIdx = event.messageId
					? inboundAt.get(event.messageId)
					: undefined;
				const host = inboundIdx === undefined ? undefined : items[inboundIdx];
				const item: Extract<TranscriptItem, { kind: "operator" }> = {
					kind: "operator",
					key,
					seq: event.seq,
					text: event.text,
					at: event.ts,
					mode: event.mode,
					attachments: event.attachments ?? [],
					...(event.quotes?.length ? { quotes: event.quotes } : {}),
					...(event.references?.length ? { references: event.references } : {}),
					...withSenders(event),
					...(nowBy ? { nowBy } : {}),
					...(event.midTurn ? { steered: true as const } : {}),
					...(event.messageId ? { messageId: event.messageId } : {}),
					...(event.wentOn && event.messageId
						? { unproven: event.messageId }
						: {}),
					restart: via?.restart,
					...(!via?.restart && systemWritten(event) && via?.cause
						? { system: via.cause }
						: {}),
					...(via?.restart && notice ? { session: notice } : {}),
					...(via?.session && code && !notice ? { code } : {}),
					...(host?.kind === "inbound"
						? {
								inbound: event.delivered
									? host.row
									: { ...host.row, state: "failed" as const, line: "" },
							}
						: {}),
					state: !event.delivered
						? "not_delivered"
						: event.resumed
							? followUpState(event.followUp, run?.kind)
							: brief
								? "started"
								: event.mode === "now"
									? "sent_now"
									: "delivered",
				};
				if (event.hidden) {
					turnOwner = item;
					break;
				}
				// Send now takes the messages queued just before it in the same turn, so they went now too (#673 walk 4).
				if (item.state === "sent_now" && !event.midTurn)
					for (let i = items.length - 1; i >= 0; i--) {
						const prev = items[i];
						if (prev?.kind !== "operator" || prev.state !== "delivered") break;
						prev.mode = "now";
					}
				operators.push({ item, brief });
				if (sawEnd) lastFollowUpAt = items.length;
				items.push(item);
				turnOwner = item;
				break;
			}
			case "subagent":
				if (event.phase === "started" && event.path.length === 0)
					placeSubagent(event.sessionId, `subagent-${event.sessionId}`);
				break;
			case "branch_done":
				closeGroup();
				break;
			case "session_opened": {
				closeGroup();
				// An opening says a changed model itself, so the config line that set it is not said again.
				for (let i = items.length - 1; i >= 0; i--)
					if (modelLines.has(items[i]?.key ?? "")) cutItem(i);
				modelLines.clear();
				openedByEvent = event.carrier === "event";
				if (event.carrier === "event") {
					const notice = sessionNotice(
						event,
						{
							agent: opts.agentName ?? ((id) => id),
							model: opts.modelName ?? ((id) => id),
						},
						opening,
					);
					opening = event;
					turnOwner = null;
					if (notice)
						items.push({ kind: "divider", key, text: notice, session: event });
				}
				break;
			}
			case "turn_input": {
				closeGroup();
				const input: TurnInputRef = {
					runId: event.runId,
					inputId: event.inputId,
					attempt: event.attempt,
					chars: event.chars,
					recorded: event.recorded !== false,
				};
				// A turn's tries share its message; a second first try is a later turn no message started.
				if (turnOwner && (input.attempt > 1 || !turnOwner.inputs?.length)) {
					turnOwner.inputs = [...(turnOwner.inputs ?? []), input];
					break;
				}
				// The message that started this turn is on a page not loaded yet, and takes it when it is.
				if (turnOwner === undefined && prior?.operators) break;
				const row = { kind: "input" as const, key, inputs: [input] };
				items.push(row);
				turnOwner = row;
				if (awaiting && !awaiting.row) awaiting.row = row;
				break;
			}
			case "session_config":
				closeGroup();
				if (event.option === "model" && event.accepted) modelLines.add(key);
				items.push({
					kind: "line",
					key,
					text: sessionConfigLine(
						event.option === "model" && opts.modelName
							? { ...event, value: opts.modelName(event.value) }
							: event,
					),
				});
				break;
			case "artifact_published":
				closeGroup();
				items.push({
					kind: "artifact",
					key,
					at: rowKey(event.branchId, event.seq),
					artifact: event.artifact,
				});
				break;
			case "harness_tools":
				// A server of the user's own by our reserved name is said once per run (#1101).
				if (event.reservedBy && !items.some((i) => i.key === "reserved-name"))
					items.push({
						kind: "line",
						key: "reserved-name",
						text: `${event.reservedBy} also defines an MCP server named prismalens. PrismaLens keeps that name for its own tools; rename yours there.`,
					});
				break;
			case "harness_tool_call": {
				if (plToolName(event.name) === "pl_thread_title") break;
				const node = gatewayNode(event.name);
				// Findings and pages are their own nodes; a call the agent's own step carries is that step.
				if (
					!gateway.unmatched.has(key) ||
					(!event.isError &&
						(node === "evidence" || node === "suspect" || node === "artifact"))
				)
					break;
				closeGroup();
				items.push({
					kind: "gateway",
					key,
					node: event.isError ? "failed" : node,
					name: event.name,
					input: event.input,
					outcome: outcomeLine(event),
					failed: !!event.isError,
					at: event.ts,
				});
				break;
			}
			case "message_queued":
				queued.set(event.messageId, event);
				break;
			case "message_withdrawn":
				queued.delete(event.messageId);
				break;
			case "ask_opened":
				toolAsks.set(event.ask.askId, event.ask);
				openAsks.add(event.ask.askId);
				break;
			case "ask_closed": {
				openAsks.delete(event.askId);
				const ask = toolAsks.get(event.askId);
				const choice = ask && chosenWords(ask, event.answer);
				// An undone edit brings the asking turn back; its ask stays closed (#1193).
				if (event.outcome === "superseded" && ask) {
					closeGroup();
					items.push({ kind: "line", key, text: "Superseded by an edit" });
					break;
				}
				// A permission's step says how it ended; a question or secret has no step (#1365).
				if (event.outcome === "restarted" && ask && ask.kind !== "permission") {
					closeGroup();
					items.push({
						kind: "line",
						key,
						text: "Not answered: PrismaLens restarted",
					});
					break;
				}
				if (event.outcome !== "answered" || !choice) break;
				closeGroup();
				items.push({
					kind: "choice",
					key,
					choice,
				});
				break;
			}
			case "permission_ask":
				// The ask itself waits in the dock on the box; its step carries how it ended (#820).
				asks.set(event.askId, true);
				items.push({ kind: "ask", key, askId: event.askId });
				break;
			case "permission_answer": {
				if (asks.has(event.askId)) {
					asks.set(event.askId, false);
					break;
				}
				const line = levelLine(event, run?.accessLevel);
				if (line) {
					closeGroup();
					items.push({ ...line, key });
				}
				break;
			}
			case "error": {
				closeGroup();
				const first = !sawEnd;
				sawEnd = true;
				sawError = true;
				// A wake that never reached the agent says why on its own row, with its next step.
				const wake = items.at(-1);
				if (
					wake?.kind === "operator" &&
					wake.inbound?.state === "failed" &&
					!wake.inbound.line
				) {
					wake.inbound = {
						...wake.inbound,
						line: `Not delivered: ${event.message}`,
					};
					// It never woke the agent: its "Woke up" line goes with it.
					const woke = items.findLastIndex(
						(i) => i.kind === "node" && i.event.kind === "resumed",
					);
					if (woke >= 0 && woke === items.length - 2) cutItem(woke);
					break;
				}
				// A stopped run's own stop reads once, where it happened, as the standing (walk f26).
				if (first && run?.status === "cancelled") {
					standingAt = items.length;
					items.push(
						stoppedLine(
							run,
							event.ts,
							stillHere(event.stoppedBy, run.stoppedBy),
						),
					);
					break;
				}
				// A provider stop's own line says it once; the turn adds no end of its own (sheet §10).
				if (event.failure && stoppedIn(event)) break;
				// A run a stop ended reads its state here, never "Failed" with the raw error (#1193).
				const held = event === lastError ? providerStopEnd(run) : null;
				if (held) {
					if (!stoppedIn(event)) {
						standingAt = items.length;
						items.push({ ...held, key });
					}
					break;
				}
				// PrismaLens's own stop: its marker says when and the dock says why, so the agent has no end here.
				if (
					cutThisTurn &&
					(isOwnStop(event.message) || event.message.includes(NOT_RESUMED))
				)
					break;
				// A message's own end on a thread whose standing it does not change (#673 w59, #804 OBJ-028).
				if (!first || run?.kind === "chat" || isStopMessage(event.message)) {
					const stop = isStopMessage(event.message);
					const by = stop
						? stillHere(event.stoppedBy, run?.stoppedBy)
						: undefined;
					items.push({
						kind: "end",
						key,
						tone: "stale",
						text: messageEndLine(
							event.message,
							event.ts,
							event.failure,
							undefined,
							by,
						),
						...(by ? { stoppedBy: by } : {}),
						// Without PrismaLens's own notice, which the bar above the box says.
						...(stop
							? {}
							: { error: event.message.split(` ${NOT_RESUMED}`)[0] }),
					});
					break;
				}
				standingAt = items.length;
				items.push({
					kind: "end",
					key,
					tone: "failed",
					text: `Failed: ${event.message}`,
					error: event.message,
					at: event.ts,
					path: transcriptPath(run?.id),
				});
				break;
			}
			case "message_inbound": {
				const at = inboundAt.get(event.messageId);
				// The person took it out of the thread: no row says so back to them.
				if (event.state === "failed" && event.cause === "removed") {
					inboundAt.delete(event.messageId);
					if (at !== undefined) cutItem(at);
					break;
				}
				const prev = at === undefined ? undefined : items[at];
				const row = foldInbound(
					prev?.kind === "inbound" ? prev.row : undefined,
					event,
				);
				if (event.source === "pr" && watchedPr && !row.prId)
					row.prId = watchedPr;
				row.prEvents =
					event.prEvents ??
					(prev?.kind === "inbound" ? prev.row.prEvents : undefined);
				if (at !== undefined)
					items[at] = {
						kind: "inbound",
						key: `inbound-${event.messageId}`,
						row,
					};
				else {
					closeGroup();
					inboundAt.set(event.messageId, items.length);
					items.push({
						kind: "inbound",
						key: `inbound-${event.messageId}`,
						row,
					});
				}
				break;
			}
			default: {
				// A provider retry of an incoming message sits under that message's row.
				const owner =
					event.kind === "provider_retry" && event.messageId
						? inboundAt.get(event.messageId)
						: undefined;
				const host = owner === undefined ? undefined : items[owner];
				if (
					event.kind === "provider_retry" &&
					owner !== undefined &&
					host?.kind === "inbound"
				) {
					items[owner] = { ...host, row: addRetry(host.row, event) };
					break;
				}
				if (opts.nodes?.(event.kind)) {
					closeGroup();
					// A limit's first resume folds into the limit's line, which says the reset: one line,
					// one time (sheet §10). A limit with no reset takes the resume's time.
					const last = items.at(-1);
					if (
						event.kind === "resume_scheduled" &&
						event.at &&
						!event.gaveUp &&
						!event.nextTry &&
						(event.attempt ?? 1) <= 1 &&
						last?.kind === "node" &&
						last.event.kind === "usage_limit"
					) {
						if (!last.event.resetsAt)
							items[items.length - 1] = {
								...last,
								event: { ...last.event, resetsAt: event.at },
							};
						break;
					}
					// A change belongs on the message's own card; without one on this page it is a line.
					if (event.kind === "thread_message_changed") {
						const at = items.findLastIndex(
							(i) =>
								i.kind === "node" &&
								i.event.kind === "thread_message" &&
								i.event.messageId === event.messageId,
						);
						const card = items[at];
						if (card?.kind === "node" && card.event.kind === "thread_message") {
							const next: typeof card = { ...card };
							if (event.change === "restored") {
								delete next.changed;
								if (editedMessages.has(event.messageId))
									next.changed = "edited";
							} else next.changed = event.change;
							if (event.change === "edited")
								editedMessages.add(event.messageId);
							if (event.text !== undefined)
								next.event = { ...card.event, text: event.text };
							items[at] = next;
							if (turnOwner === card) turnOwner = next;
							break;
						}
					}
					// The next try replaces the last one: a retry is a counter, not a new line.
					if (
						event.kind === "provider_retry" &&
						last?.kind === "node" &&
						last.event.kind === "provider_retry"
					) {
						items[items.length - 1] = { ...last, event };
						break;
					}
					// A compaction's end replaces its own "Compacting" line (#1101).
					if (event.kind === "compaction" && event.phase !== "started") {
						const at = items.findLastIndex(
							(i) =>
								i.kind === "node" &&
								i.event.kind === "compaction" &&
								i.event.phase === "started",
						);
						if (at >= 0) cutItem(at);
					}
					const node: Extract<TranscriptItem, { kind: "node" }> = {
						kind: "node",
						key,
						event,
					};
					const held = awaiting?.row;
					if (
						awaiting &&
						event.kind === "thread_message" &&
						event.direction === "received" &&
						(awaiting.messageId && event.messageId
							? event.messageId === awaiting.messageId
							: event.text === awaiting.text)
					) {
						if (awaiting.nowBy) node.nowBy = awaiting.nowBy;
						if (awaiting.steered) node.steered = awaiting.steered;
						if (held) {
							node.inputs = held.inputs;
							const at = items.indexOf(held);
							if (at >= 0) cutItem(at);
							if (turnOwner === held) turnOwner = node;
							awaiting = null;
						}
					}
					items.push(node);
				}
			}
		}
	}

	// A new session's divider leads to the input that shows what it got.
	for (let i = 0; i < items.length; i++) {
		const it = items[i];
		if (it?.kind !== "divider" || !it.session || !startsOver(it.session))
			continue;
		const next = items
			.slice(i + 1)
			.find((n) => "inputs" in n && n.inputs?.length);
		if (next) it.input = next.key;
	}

	if (!atTail) {
		if (run && !run.live) endOpenCalls();
		return onceEach(items, events);
	}
	for (const q of Array.from(queued.values())) {
		const fromThread = threadDelivery(q);
		if (fromThread) {
			items.push({
				kind: "node",
				key: `queued-${q.messageId}`,
				event: { ...fromThread, messageId: q.messageId },
			});
			continue;
		}
		items.push({
			kind: "operator",
			key: `queued-${q.messageId}`,
			text: q.text,
			at: q.ts,
			mode: "queue",
			attachments: q.attachments ?? [],
			...withSenders(q),
			// The run ended without reading it, and no record says so: it never arrived.
			state: run && !run.live && !limited ? "not_delivered" : "queued",
			...(limited && { waitingOn: "limit" as const }),
		});
	}
	const kept = new Set(onceEach(items, events));
	for (let i = items.length - 1; i >= 0; i--)
		if (!kept.has(items[i] as TranscriptItem)) cutItem(i);
	for (const p of unmatchedPending(events, pending)) {
		items.push({
			kind: "operator",
			key: `pending-${p.id}`,
			text: p.text,
			at: p.at,
			mode: p.mode,
			attachments: p.attachments ?? [],
			state: p.undelivered
				? "not_delivered"
				: p.mode === "now"
					? "sent_now"
					: "queued",
		});
	}

	const waiting = Array.from(asks.values()).filter(Boolean);
	if (run && !run.live) {
		endOpenCalls();
		const last = operators.at(-1)?.item;
		if (last && workedTs) last.ended = workedTs;
	}

	if (run?.live) {
		const last = items[items.length - 1];
		const toolRunning = last?.kind === "tools" && last.running > 0;
		// Only the agent's own ask stops it; a tool's ask returns and the agent works on.
		const question = Array.from(openAsks, (id) => toolAsks.get(id)).findLast(
			(a) => a && a.kind !== "permission" && a.source.kind !== "tool",
		);
		if (run.stopRequested) {
			items.push({ kind: "line", key: "stopping", text: "Stopping…" });
		} else if (
			!sawAgent &&
			!opening &&
			!items.some((i) => i.kind !== "operator")
		) {
			// Only a run with nothing past its first message is starting; after a tool call it is working.
			items.push({ kind: "line", key: "starting", text: "Starting…" });
		} else if (lastTs && waiting.length === 0 && (!toolRunning || question)) {
			items.push({
				kind: "thinking",
				key: "thinking",
				since: visibleTs ?? lastTs,
				...(question
					? { question: { askId: question.askId, title: question.title } }
					: {}),
			});
		}
		return items;
	}

	const recordedStop =
		lastError &&
		turnOf.get(lastError) === turn &&
		isStopMessage(lastError.message);
	if (run?.status === "cancelled" && standingAt < 0 && !recordedStop) {
		standingAt = items.length;
		items.push(stoppedLine(run, lastTs, run.stoppedBy));
	} else if (run?.status === "failed" && standingAt < 0 && !sawError) {
		const stop = providerStopEnd(run);
		if (stop && !stoppedIn(events.at(-1))) {
			standingAt = items.length;
			items.push(stop);
		} else if (!stop) {
			standingAt = items.length;
			items.push({
				kind: "end",
				key: "failed",
				tone: "failed",
				text: `Failed: ${run.error ?? "no error was recorded"}`,
				error: run.error,
				at: run.completedAt ?? lastTs,
				path: transcriptPath(run.id),
			});
		}
	}
	const standing = standingAt >= 0 ? items[standingAt] : undefined;
	if (
		(run?.cut || run?.endReason === "interrupted") &&
		standing?.kind === "end"
	) {
		const cut = events.findLast((e) => e.kind === "run_interrupted");
		// The persisted cause stands in when the marker was never written (#1334).
		const cause =
			cut?.kind === "run_interrupted"
				? cut.reason
				: INTERRUPT_CAUSES.find((c) => c === run?.cut?.cause);
		// A cut in a later turn than the standing end leaves that end as it was (#1334 L3).
		const later =
			!!cut &&
			!!standing.at &&
			events.some(
				(e) =>
					e.kind === "operator_message" &&
					e.ts > (standing.at ?? "") &&
					e.ts <= cut.ts,
			);
		const stoppedAt = later
			? cut.ts
			: (standing.at ?? run.completedAt ?? lastTs);
		// The dock says it once, with Resume; the transcript keeps only when (#1101 cat 23).
		items.splice(
			later ? items.length : standingAt,
			later ? 0 : 1,
			...(stoppedAt
				? [
						{
							kind: "divider" as const,
							key: "interrupted-at",
							text: `${interruptedAt(cause)} at ${formatDayClock(stoppedAt, Date.now())}`,
							separator: true,
						},
					]
				: []),
		);
		for (let i = items.length - 1; i >= 0; i--) {
			const it = items[i];
			if (it?.kind === "node" && it.event.kind === "run_interrupted")
				items.splice(i, 1);
		}
	}
	// A follow-up whose own end was dropped still says how it ended (#804 OBJ-028).
	const lastEnd = items.findLastIndex((i) => i.kind === "end");
	if (
		run &&
		lastFollowUpAt > lastEnd &&
		((run.lastTurnOutcome === "error" && !cutThisTurn) ||
			run.lastTurnOutcome === "stopped")
	)
		items.push({
			kind: "end",
			key: "last-message",
			tone: "stale",
			...(run.lastTurnOutcome === "stopped"
				? {
						text: stoppedWords(run.stoppedBy),
						...(run.stoppedBy ? { stoppedBy: run.stoppedBy } : {}),
					}
				: { text: "The agent stopped on your last message" }),
		});
	const lastSaid = items.findLastIndex((i) => i.kind === "operator");
	items.forEach((it, i) => {
		// Advice on a stop you already answered is stale.
		if (it.kind === "end" && i < lastSaid)
			it.text = it.text.replace(/ Reply to try again\.$/, "");
	});
	// One stop is said once: the end line that gives its cause, on either side of the cut,
	// and then only when the work resumed.
	let cuts: number[] = [];
	let caused = false;
	const drop = new Set<number>();
	const settle = () => {
		if (caused) for (const c of cuts) drop.add(c);
		cuts = [];
		caused = false;
	};
	items.forEach((it, i) => {
		if (it.kind === "node" && it.event.kind === "run_interrupted") cuts.push(i);
		else if (it.kind === "end" && it.error) caused = true;
		else if (it.kind === "operator") {
			if (it.restart && caused) it.stopSaid = true;
			settle();
		} else if (it.kind === "prose" || it.kind === "tools") settle();
	});
	settle();
	for (const i of Array.from(drop).sort((a, b) => b - a)) items.splice(i, 1);
	// What the box can do next sits under the last line; a provider stop's strip says it instead.
	const hint = run && !providerStopEnd(run) && endHint(run);
	const tail = items.findLast((i) => i.kind === "end");
	if (hint && tail?.kind === "end" && !tail.interrupted) tail.hint = hint;

	if (items.length === 0) {
		return [
			{
				kind: "empty",
				key: "empty",
				text: "No messages yet. Write below.",
			},
		];
	}
	return items;
}

/**
 * `next`, with each item that deep-equals the previous item of its key
 * replaced by that previous object, so an unchanged row keeps its identity
 * and a memoized row skips its render (#874).
 */
export function shareItems(
	prev: readonly TranscriptItem[],
	next: TranscriptItem[],
): TranscriptItem[] {
	if (prev.length === 0) return next;
	const byKey = new Map(prev.map((i) => [i.key, i]));
	let same = prev.length === next.length;
	const out = next.map((item, i) => {
		const old = byKey.get(item.key);
		const kept = old ? replaceEqualDeep(old, item) : item;
		if (kept !== prev[i]) same = false;
		return kept;
	});
	return same ? (prev as TranscriptItem[]) : out;
}

/**
 * What the run is doing right now, for the strip (#743 §3c): the tool in
 * flight, `thinking`, or how long since the last step once that goes stale.
 */
export function runStepText(
	events: CanonicalEvent[],
	now: number,
	opts: { streamLost?: boolean } = {},
): { text: string; stale: boolean } | null {
	if (opts.streamLost)
		return { text: "live stream lost, polling", stale: true };
	const last = events.findLast((e) => e.kind !== "message_queued");
	if (!last) return null;
	// The agent waits on you; that quiet is not a stall (#673 w21).
	if (last.kind === "permission_ask")
		return { text: "waiting for your approval", stale: false };
	const age = seconds(last.ts, now);
	if (age > STALE_AFTER_S) {
		return { text: `no step for ${formatElapsed(age)}`, stale: true };
	}
	if (last.kind === "operator_message" && last.delivered) {
		return {
			text:
				last.hidden || systemWritten(last)
					? "thinking"
					: "reading your message",
			stale: false,
		};
	}
	if (last.kind === "agent_step" && last.toolCalls.length > 0) {
		const name = last.toolCalls[last.toolCalls.length - 1]?.name ?? "";
		return {
			text: name ? name.charAt(0).toLowerCase() + name.slice(1) : "thinking",
			stale: false,
		};
	}
	return { text: "thinking", stale: false };
}

/** The agent's latest sentence, from the newest step with prose. */
export function latestAgentText(events: CanonicalEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e?.kind !== "agent_step" || laneOf(e).length > 0) continue;
		const text = agentStepMessage(e.text.trim());
		if (text) return text;
	}
	return null;
}

/**
 * Pending messages no event has answered yet: one carrying the API's id is
 * answered by any event with that id; an older one by an operator_message with its text.
 */
export function unmatchedPending(
	events: ReadonlyArray<CanonicalEvent>,
	pending: ReadonlyArray<PendingMessage>,
): PendingMessage[] {
	const ids = new Set<string>();
	const left = new Map<string, number>();
	for (const e of events) {
		if (e.kind === "message_queued") ids.add(e.messageId);
		if (e.kind !== "operator_message") continue;
		if (e.messageId) ids.add(e.messageId);
		const t = e.text.trim();
		left.set(t, (left.get(t) ?? 0) + 1);
	}
	return pending.filter((p) => {
		if (p.undelivered) return true;
		if (p.messageId) return !ids.has(p.messageId);
		const t = p.text.trim();
		const n = left.get(t) ?? 0;
		if (n === 0) return true;
		left.set(t, n - 1);
		return false;
	});
}

const withSenders = (m: SaidMessage) => {
	const senders = appSenders(m);
	return senders ? { senders } : {};
};

/** A message that waits for the agent, as the box lists it. */
export interface WaitingMessage {
	key: string;
	/** The server's id; absent until the API answers a just-sent message. */
	messageId?: string;
	/** Who sent it, when that isn't you. */
	from?: string;
	/** The sender's own path, and its id when it is a connected app. */
	link?: string;
	app?: string;
	/** What kind of sender, for its icon; absent for one only the run holds. */
	kind?: MessageOrigin["kind"];
	/** Nobody wrote it as a message, such as a schedule: it goes or is removed, never edited. */
	noEdit?: boolean;
	/** An app wrote it and only the run holds it: Edit stays, off, and says why. */
	notYours?: boolean;
	/** When it was saved, and when a person last changed it; absent for one only the run holds. */
	at?: string;
	editedAt?: string;
	/** The edit open on it, here or on another device: the line passes it by. */
	editId?: string;
	text: string;
	attachments: AttachmentView[];
	quotes?: Quote[];
	references?: ReferenceRef[];
	/** The stored line's own word for why it hasn't gone yet; absent for one only the run holds. */
	why?: string;
	/** The line is held and this one goes all the same, as a person's Send now does. */
	passesHold?: true;
	/** It can be sent before the others. */
	canSendNow?: boolean;
	/** What Send now does while the turn takes messages; absent, it stops the turn. */
	now?: "joins" | "waits" | "stops";
	/** Who put it before the others: "you", or a name. */
	nowBy?: string;
}

/** Who sent it and the way to them; nothing for the person's own. */
const fromOf = (o: MessageOrigin) =>
	o.kind === "person"
		? {}
		: {
				from: nameOf(o),
				...(o.link
					? { link: o.link }
					: (o.kind === "thread" || o.kind === "child") && o.id
						? { link: `/threads/${o.id}` }
						: {}),
				...(o.kind === "app" && o.id ? { app: o.id } : {}),
			};

const nameOf = (o: MessageOrigin) =>
	o.kind === "person" ? "you" : senderName({ text: "", origin: o });

/** What the agent may not have read, oldest first: a person sends each again or dismisses it. */
export const unsureMessages = (line: ThreadLine | null) =>
	(line?.unsure ?? []).map(givenMessage);
export interface UnsureRow
	extends Pick<
		WaitingMessage,
		| "from"
		| "link"
		| "app"
		| "kind"
		| "text"
		| "attachments"
		| "quotes"
		| "references"
	> {
	messageId: string;
	why: string;
	/** Its agent kept it for the next turn. */
	kept?: true;
	handedAt: string;
	/** This page sent it, and the server hasn't said the agent has it. */
	sending?: true;
}

/** A message the agent was given, as its row shows it. */
export const givenMessage = (
	m: NonNullable<ThreadLine["handed"]>[number],
): UnsureRow => ({
	messageId: m.messageId,
	...fromOf(m.origin),
	kind: m.origin.kind,
	text: m.label ?? withoutReadWholeLine(m.text),
	attachments: m.attachments,
	quotes: m.quotes,
	references: m.references,
	why: m.why.text,
	...(m.why.code === "kept" ? { kept: true as const } : {}),
	handedAt: m.handedAt,
});

/** What the agent was given while it works and hasn't said it read. */
export const handedMessages = (line: ThreadLine | null): UnsureRow[] =>
	(line?.handed ?? []).map(givenMessage);

/** The stored line as the box lists it, in the order it goes (#1334). */
export function lineMessages(line: ThreadLine | null): WaitingMessage[] {
	return (line?.messages ?? []).map((m) => ({
		key: m.messageId,
		messageId: m.messageId,
		...fromOf(m.origin),
		kind: m.origin.kind,
		...(m.can.includes("edit") ? {} : { noEdit: true }),
		at: m.at,
		...(m.editedAt ? { editedAt: m.editedAt } : {}),
		...(m.editId ? { editId: m.editId } : {}),
		text: m.label ?? withoutReadWholeLine(m.text),
		attachments: m.attachments,
		quotes: m.quotes,
		references: m.references,
		why: m.why.text,
		...(line?.paused && m.why.code !== "paused"
			? { passesHold: true as const }
			: {}),
		canSendNow: m.can.includes("send_now"),
		...(m.now ? { now: m.now } : {}),
		...(m.nowBy ? { nowBy: nameOf(m.nowBy) } : {}),
	}));
}

/** The one Ctrl+Enter sends from an empty box: the first that isn't being edited. */
export const firstToGo = (
	queued: readonly WaitingMessage[],
): WaitingMessage | undefined =>
	queued.find((m) => m.canSendNow && m.messageId && !m.editId);

/** Messages waiting for the agent's next pause, recorded by the run or just sent (#820). */
export function queuedMessages(
	events: ReadonlyArray<CanonicalEvent>,
	pending: ReadonlyArray<PendingMessage>,
): WaitingMessage[] {
	const open = new Map<
		string,
		Extract<CanonicalEvent, { kind: "message_queued" }>
	>();
	for (const e of events) {
		if (e.kind === "message_queued") open.set(e.messageId, e);
		else if (e.kind === "message_edited") {
			const q = open.get(e.messageId);
			if (q) open.set(e.messageId, withEditedText(q, e.text));
		} else if (
			e.kind === "message_withdrawn" ||
			(e.kind === "operator_message" && e.messageId)
		)
			open.delete(e.messageId as string);
	}
	return [
		...Array.from(open.values()).map((q) => ({
			key: q.messageId,
			messageId: q.messageId,
			...(authorOf(q) === "you" ? {} : { from: senderName(q) }),
			...(authorOf(q) === "app" ? { notYours: true } : {}),
			text: withoutReadWholeLine(q.text),
			attachments: q.attachments ?? [],
		})),
		...unmatchedPending(events, pending)
			.filter((m) => m.mode === "queue" && !m.undelivered && !m.startsTurn)
			.map((m) => ({
				key: m.id,
				...(m.messageId ? { messageId: m.messageId } : {}),
				text: m.text,
				attachments: m.attachments ?? [],
				...(m.quotes ? { quotes: m.quotes } : {}),
				...(m.references ? { references: m.references } : {}),
			})),
	];
}

/** The agent naming its thread through PrismaLens. */
export function isRenameCall(name: string): boolean {
	return plToolOf(name) === "pl_thread_title";
}

/** The event views as a closed kind: one per event kind, `threads_stopped` included (#1125). */
export const eventViews = defineClosed(
	"eventView",
	Object.keys(EVENT_VIEWS) as EventKind[],
	EVENT_VIEWS,
);
