// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	MessageOrigin,
	MessagePart,
} from "./thread-run.js";
import { plToolFace } from "./tool-labels-values.js";

export interface AskTime {
	id: string;
	at: number;
	open: boolean;
}

export function askTime(e: CanonicalEvent): AskTime | undefined {
	switch (e.kind) {
		case "permission_ask":
			return { id: e.askId, at: Date.parse(e.ts), open: true };
		case "ask_opened":
			// A tool's ask returns at once and the agent works on; only the agent's own ask blocks.
			return e.ask.source.kind === "tool"
				? undefined
				: { id: e.ask.askId, at: Date.parse(e.ask.openedAt), open: true };
		case "permission_answer":
		case "ask_closed":
			return { id: e.askId, at: Date.parse(e.ts), open: false };
	}
}

/** Simultaneous questions stop the clock once, until the last answer or the turn ends. */
export function workedSeconds(
	from: number,
	to: number,
	asks: readonly AskTime[] = [],
): number {
	const pending = new Set<string>();
	let paused = 0;
	let since = from;
	for (const ask of [...asks].sort((a, b) => a.at - b.at)) {
		if (!Number.isFinite(ask.at)) continue;
		const at = Math.min(to, Math.max(from, ask.at));
		if (ask.open) {
			if (!pending.size) since = at;
			pending.add(ask.id);
		} else if (pending.delete(ask.id) && !pending.size) paused += at - since;
	}
	if (pending.size) paused += to - since;
	return Math.max(0, Math.round((to - from - paused) / 1000));
}

/**
 * What folds depends on what the content is for (#1101 category 12 item 6):
 * `read` never folds (answers, asks, notices, stops); `own` is your message,
 * folded past about 6 lines; `thread` is a message from another thread, its sender and
 * 3 lines; `work` folds in levels: turn, then steps, then item, then output.
 */
export const FOLD_CLASSES = ["read", "own", "thread", "work"] as const;
export type FoldClass = (typeof FOLD_CLASSES)[number];

/**
 * Every stored event kind's fold class. A full record, so a new event kind fails
 * typecheck until it is classed. An agent's prose is `work`: the turn's last words,
 * and the last narration before an ask or a stop, are read where the turn is folded.
 */
export const EVENT_FOLD: { readonly [K in CanonicalEvent["kind"]]: FoldClass } =
	{
		agent_step: "work",
		tool_result: "work",
		branch_done: "read",
		error: "read",
		operator_message: "own",
		message_queued: "own",
		message_edited: "own",
		message_withdrawn: "own",
		ask_opened: "read",
		ask_closed: "read",
		session_opened: "read",
		turn_input: "read",
		session_config: "work",
		agent_loadout: "work",
		harness_tool_call: "work",
		harness_tools: "work",
		// The starter's link to the thread it started stays read: bar 10.2 (#1101).
		thread_started: "read",
		thread_message: "thread",
		thread_message_changed: "read",
		threads_stopped: "read",
		action_proposed: "read",
		action_resolved: "read",
		artifact_published: "read",
		permission_ask: "read",
		subagent: "work",
		permission_answer: "read",
		compaction: "read",
		usage_limit: "read",
		provider_blocked: "read",
		provider_retry: "read",
		message_inbound: "thread",
		message_received: "work",
		run_interrupted: "read",
		turn_set_aside: "read",
		agent_quota: "read",
		agent_drift: "read",
		turn_usage: "work",
		wake_scheduled: "work",
		pr_watch: "work",
		resume_scheduled: "read",
		resumed: "read",
		plan: "work",
		thought: "work",
		pr_status: "read",
		pr_subscription: "read",
		jobs_ended: "read",
		script_run: "read",
		auto_paused: "read",
		pull_request_linked: "read",
		thread_rewound: "read",
		turn_reverted: "read",
		rewind_undone: "read",
		rewind_interrupted: "read",
		rewind_restored: "read",
	};

/** Kinds PrismaLens records between turns: the next message's opening, or news while nobody works. */
const BETWEEN_TURNS: ReadonlySet<CanonicalEvent["kind"]> = new Set([
	"branch_done",
	"session_config",
	"session_opened",
	"message_queued",
	"message_edited",
	"message_withdrawn",
	"thread_message_changed",
	"resume_scheduled",
	"resumed",
	"auto_paused",
	"agent_quota",
	"pr_status",
	"pr_subscription",
	"pull_request_linked",
	"jobs_ended",
	"script_run",
	"turn_set_aside",
	"thread_rewound",
	"turn_reverted",
	"rewind_undone",
	"rewind_interrupted",
	"rewind_restored",
] as const);

/** Whether an event moves its turn's clock; one that doesn't would count your idle time as work. */
export function timesTurn(e: CanonicalEvent): boolean {
	return !BETWEEN_TURNS.has(e.kind);
}

/** An event's fold class; a delivered message from another thread is `thread`, an outcome `read`. */
export function eventFold(e: CanonicalEvent): FoldClass {
	if (e.kind === "operator_message") {
		const author = authorOf(e);
		if (author === "thread") return "thread";
		if (outcomeOf(e)) return "read";
	}
	return EVENT_FOLD[e.kind];
}

/** What became of an agent's call that waited on your approval. */
export const OUTCOME_VERDICTS = [
	"approved",
	"denied",
	"failed",
	"expired",
] as const;
export type OutcomeVerdict = (typeof OUTCOME_VERDICTS)[number];

/** A message PrismaLens wrapped for the agent, read back as who sent it and its words. */
export type DeliveryEnvelope =
	| { from: "thread"; name: string; link: string | null; text: string }
	| {
			from: "outcome";
			tool: string;
			/** Absent on a call the thread's permission level decides: the agent gave it no key. */
			requestId?: string;
			verdict: OutcomeVerdict;
			/** The plain words: "Started a thread", "You denied: Start a thread". */
			title: string;
			/** What it said after the verdict: the result, the reason, the failure. */
			text: string;
	  };

const THREAD_ENVELOPE = /^\[Message from (.+?)(?: \((\/[^)\s]+)\))?\]\s*/;
const OUTCOME_ENVELOPE =
	/^\[PrismaLens\] Your (\S+) call(?: \(requestId "([^"]*)"\))? was (approved but did not run|approved|denied by the user|\w+ before the user answered)[:.]?\s*/;

/** Sentences an outcome ends with that instruct the agent and tell a reader nothing. */
const TO_THE_AGENT =
	/\s*(?:Do not ask again for the same thing\.|Ask again only if you still need it\.)$/;

/** What you decided about `doing`, in one line. */
const DECIDED: Record<OutcomeVerdict, (doing: string) => string> = {
	approved: (doing) => `You approved ${doing}`,
	denied: (doing) => `You declined ${doing}`,
	failed: (doing) => `You approved ${doing}, but it did not run`,
	expired: (doing) => `Closed before you answered: ${doing}`,
};

/**
 * The envelope a delivery came in, or null for a message you wrote. Parsed whole,
 * before any preview cuts it, so no reader ever sees `[Message from …` (#1101 cat 14).
 * `about` is the approval's action, when its origin recorded one.
 */
export function deliveryEnvelope(
	text: string,
	about?: string,
): DeliveryEnvelope | null {
	const t = THREAD_ENVELOPE.exec(text);
	if (t)
		return {
			from: "thread",
			name: t[1] as string,
			link: t[2] ?? null,
			text: text.slice(t[0].length),
		};
	const o = OUTCOME_ENVELOPE.exec(text);
	if (!o) return null;
	const tool = o[1] as string;
	const said = o[3] as string;
	const verdict: OutcomeVerdict = said.startsWith("approved but")
		? "failed"
		: said === "approved"
			? "approved"
			: said.startsWith("denied")
				? "denied"
				: "expired";
	const label = plToolFace(tool)?.label;
	const ask = label?.ask ?? tool;
	const title = about
		? DECIDED[verdict](about)
		: verdict === "approved"
			? (label?.step ?? `${ask}: approved`)
			: verdict === "denied"
				? `You denied: ${ask}`
				: verdict === "failed"
					? `${ask}: approved, but it did not run`
					: `${ask}: closed before you answered`;
	return {
		from: "outcome",
		tool,
		...(o[2] === undefined ? {} : { requestId: o[2] }),
		verdict,
		title,
		text: text.slice(o[0].length).replace(TO_THE_AGENT, "").trim(),
	};
}

/** Causes whose message PrismaLens wrote; a `compact` resume carries the user's own words. */
const SYSTEM_CAUSES = new Set([
	"limit",
	"retry",
	"idle_compact",
	"wake",
	"skip",
	"action_refused",
	"subagents_done",
]);

/** PrismaLens wrote this message (a restart, a limit's resume, a wake), so it is never the user's (#1193). */
export function systemWritten(
	e: Extract<CanonicalEvent, { kind: "operator_message" }>,
): boolean {
	return !!e.via?.restart || SYSTEM_CAUSES.has(e.via?.cause ?? "");
}

type OperatorMessage = Extract<CanonicalEvent, { kind: "operator_message" }>;
/** A message wherever it is kept: an event, a queued line or a job's follow-up. */
export type SaidMessage = Pick<OperatorMessage, "text" | "origin" | "parts"> & {
	via?: Pick<NonNullable<OperatorMessage["via"]>, "restart" | "cause">;
};

const WAKE_ENVELOPE = /^The wake you scheduled(?: \(pl_[a-z_]+\))? is due:\s*/;

/**
 * Each message `m` holds, with its sender. A recorded origin is the only word on who sent it;
 * a record from before #1334 L12 has none, so its envelope is read and cut from the text.
 */
export function partsOf(m: SaidMessage): MessagePart[] {
	if (m.parts?.length) return m.parts;
	if (m.origin) return [{ origin: m.origin, text: m.text }];
	const system = (): MessagePart[] => [
		{ origin: { kind: "system" }, text: m.text },
	];
	if (m.via?.restart) return system();
	const env = deliveryEnvelope(m.text);
	if (env?.from === "thread") {
		const id = env.link?.split("/").pop();
		return [
			{
				origin: {
					kind: "thread",
					name: env.name.slice(0, 200),
					...(id ? { id: id.slice(0, 200) } : {}),
					...(env.link ? { link: env.link.slice(0, 500) } : {}),
				},
				text: env.text,
			},
		];
	}
	if (WAKE_ENVELOPE.test(m.text))
		return [{ origin: { kind: "wake" }, text: m.text }];
	return env || SYSTEM_CAUSES.has(m.via?.cause ?? "")
		? system()
		: [{ origin: { kind: "person" }, text: m.text }];
}

/** Who sent `m`; a batch recorded with no origin of its own is PrismaLens's. */
export function originOf(m: SaidMessage): MessageOrigin {
	return (
		m.origin ??
		(m.parts?.length
			? { kind: "system" }
			: (partsOf(m)[0] as MessagePart).origin)
	);
}

/**
 * What became of an approval, when PrismaLens itself says so in `m`; null for every other message.
 * The words alone prove nothing: an app or a pull request can send the same text.
 */
export function outcomeOf(
	m: SaidMessage,
): Extract<DeliveryEnvelope, { from: "outcome" }> | null {
	const parts = partsOf(m);
	if (
		parts[0]?.origin.kind !== "system" ||
		parts.some((p) => p.origin.kind === "app")
	)
		return null;
	const env = deliveryEnvelope(m.text, originOf(m).about);
	return env?.from === "outcome" ? env : null;
}

/** Whose turn `m` is: yours, another thread's, a connected app's, or PrismaLens's own (a schedule, a wake, a restart note). */
export function authorOf(m: SaidMessage): "you" | "thread" | "app" | "system" {
	const { kind } = originOf(m);
	// Sent again after a restart, an app's or a thread's words are still its own.
	if (kind === "app") return "app";
	if (kind === "thread" || kind === "child") return "thread";
	return kind === "person" && !m.via?.restart ? "you" : "system";
}

/** `m` as one message per part of its batch, each with that part's sender and words. */
export function eachPart<M extends SaidMessage>(m: M): M[] {
	if ((m.parts?.length ?? 0) < 2) return [m];
	// A batch replayed after a restart keeps `via.restart`, but each part names its own sender.
	const { parts, via, ...rest } = m;
	const { restart: _restart, ...kept } = via ?? {};
	return (parts ?? []).map((p) => ({
		...(rest as M),
		...(via ? { via: kept } : {}),
		origin: p.origin,
		text: p.text,
	}));
}

/** `m` with its words replaced: an edit is one text again, so a batch's parts go. */
export function withEditedText<M extends SaidMessage>(m: M, text: string): M {
	const { parts: _parts, ...rest } = m;
	return { ...(rest as M), text };
}
