// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PrismaLens's own tool rows (#1101 cat 9): a past-tense label that names its subject,
 * the arguments as one plain line, and the PrismaLens half of a turn's summary.
 */
import {
	type CanonicalEvent,
	humanizeTool,
	isPlServerName,
	type PlToolName,
	plToolFace,
	plToolName,
} from "@prismalens/contracts";

export type PlState = "running" | "done" | "failed";

type Input = Record<string, unknown>;

const str = (v: unknown, max = 60): string | null => {
	if (typeof v !== "string" || !v.trim()) return null;
	const t = v.trim().replace(/\s+/g, " ");
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** `#1088` from a PR id or URL; the id as given when it names no number. */
function prSubject(input: Input): string | null {
	const raw = str(input.prId, 200) ?? str(input.url, 200);
	if (!raw) return null;
	const n = raw.match(/(?:pull\/|#|^)(\d+)\/?$/)?.[1];
	return n ? `PR #${n}` : raw;
}

const quoted = (s: string | null) => (s ? `“${s}”` : null);

/** A thread an agent names by link, id or `starter`: the words a row shows (#1101 cat 9). */
function threadSubject(v: unknown): string | null {
	const t = str(v, 200);
	if (!t) return null;
	if (t.toLowerCase() === "starter") return "its starter";
	return /[0-9a-f]{8}-[0-9a-f-]{27}|^[0-9a-f]{8}$/i.test(t) ? "a thread" : t;
}

/** What a stop or a wait names: one thread, several, or a set from a list. */
function threadsSubject(i: Input): string | null {
	const named = Array.isArray(i.threads) ? i.threads : [];
	if (named.length > 1) return `${named.length} threads`;
	if (named.length === 1) return threadSubject(named[0]);
	return typeof i.set === "string" ? "a set of threads" : null;
}

/**
 * The PrismaLens tool a call names, as each agent writes it: `mcp__prismalens__pl_thread_title`,
 * `mcp.prismalens.pl_thread_title` or `pl_thread_title (prismalens)`. Null for any other call.
 */
export function plToolOf(call: string): string | null {
	const n = call.replace(/^`([\s\S]*)`$/, "$1").trim();
	const mcp = /^mcp__(.+?)__(\w+)$/.exec(n) ?? /^mcp\.([^.]+)\.(\w+)$/.exec(n);
	const shown = /^(\w+) \((.+)\)$/.exec(n);
	const [server, tool] = mcp ? [mcp[1], mcp[2]] : [shown?.[2], shown?.[1]];
	return tool && isPlServerName(server) ? plToolName(tool) : null;
}

/** A PrismaLens call its registry entry marks as housekeeping: allowing it is not worth a line. */
export function isQuietCall(call: string): boolean {
	const tool = plToolOf(call);
	return !!tool && plToolFace(tool)?.quiet === true;
}

/** The agent's mode let the call through, and PrismaLens then asked the person: they decided it. */
export function askedOf(
	call: { title?: string; ts: string },
	events: readonly CanonicalEvent[],
): boolean {
	const tool = plToolOf(call.title ?? "");
	return (
		!!tool &&
		events.some(
			(e) =>
				e.kind === "ask_opened" &&
				e.ask.source.kind === "tool" &&
				e.ask.source.tool === tool &&
				e.ask.openedAt >= call.ts,
		)
	);
}

/** The subject each row names after its verb; the verbs are the registry's (#1125). */
const subPr = (i: Input) => prSubject({ prId: i.pr });
const SUBJECT: Partial<Record<PlToolName, (i: Input) => string | null>> = {
	pl_thread_start: (i) => quoted(str(i.title)),
	pl_thread_send: (i) => threadSubject(i.to),
	// `id` and `threadId`: what calls recorded before these tools named threads alike.
	pl_thread_stop: (i) => threadsSubject(i) ?? threadSubject(i.id),
	pl_thread_wait: threadsSubject,
	pl_thread_read: (i) => threadSubject(i.thread ?? i.threadId),
	pl_thread_title: (i) => quoted(str(i.title)),
	pl_pr_create: prSubject,
	pl_pr_update: (i) => prSubject(asInput(i.change)),
	pl_pr_finish: prSubject,
	pl_pr_link: prSubject,
	pl_pr_watch: prSubject,
	pl_pr_unwatch: prSubject,
	pl_pr_subscribe: subPr,
	pl_pr_unsubscribe: subPr,
	pl_pr_subscriptions: subPr,
	pl_ask_user: (i) => {
		const qs = Array.isArray(i.questions) ? (i.questions as Input[]) : [];
		const first = quoted(str(qs[0]?.question));
		return qs.length > 1 ? `${first} and ${qs.length - 1} more` : first;
	},
	pl_secret_request: (i) => str(i.name),
	pl_wakeup_schedule: (i) =>
		typeof i.delaySeconds === "number"
			? `in ${Math.round(i.delaySeconds / 60)} min`
			: null,
	pl_artifact_publish: (i) => quoted(str(i.title)),
	pl_attachment_read: (i) => str(i.id),
	pl_command_start: (i) => quoted(str(i.command, 60)),
	pl_cron_create: (i) => quoted(str(i.prompt, 40)),
};

const asInput = (input: unknown): Input =>
	input && typeof input === "object" && !Array.isArray(input)
		? (input as Input)
		: {};

/** "Watching PR #1088", "Started thread “Check the DB”"; a tool with no subject reads as its step title. */
export function plLabel(name: string, input: unknown, state: PlState): string {
	const label = plToolFace(name)?.label;
	const plain = label?.step ?? humanizeTool(plToolName(name));
	const verb = state === "running" ? label?.running : label?.done;
	if (!verb) return state === "running" ? `${plain}, still running` : plain;
	const subject = SUBJECT[plToolName(name) as PlToolName]?.(asInput(input));
	if (subject) return `${verb} ${subject}`;
	return state === "running" ? `${verb}, still running` : plain;
}

/** The arguments as one line, `until: merged · role: reviewer`, long text left out. */
export function plArgsLine(input: unknown): string | null {
	const parts = Object.entries(asInput(input))
		.filter(([k, v]) => k !== "requestId" && v !== undefined && v !== null)
		.flatMap(([k, v]) => {
			if (typeof v === "string") return v.length > 80 ? [] : [`${k}: ${v}`];
			if (typeof v === "number" || typeof v === "boolean")
				return [`${k}: ${v}`];
			if (Array.isArray(v)) return [`${k}: ${v.length}`];
			return [];
		});
	return parts.length ? parts.join(" · ") : null;
}

/** `started 2 threads, watched 1 PR, 3 lookups`: the PrismaLens half of a turn's summary. */
export function plSummary(names: readonly string[]): string {
	const counts = new Map<string, number>();
	let lookups = 0;
	for (const n of names) {
		const name = plToolName(n);
		// The thread shows its name; an open turn draws no step for it either.
		if (name === "pl_thread_title") continue;
		if (plToolFace(name)?.tally) counts.set(name, (counts.get(name) ?? 0) + 1);
		else lookups++;
	}
	const parts: string[] = [];
	for (const [tool, n] of Array.from(counts)) {
		const [one, many, verb] = plToolFace(tool)?.tally ?? ["", "", ""];
		parts.push(`${verb} ${n} ${n === 1 ? one : many}`);
	}
	if (lookups) parts.push(`${lookups} ${lookups === 1 ? "lookup" : "lookups"}`);
	return parts.join(", ");
}
