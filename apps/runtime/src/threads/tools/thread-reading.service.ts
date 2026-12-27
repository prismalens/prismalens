// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import {
	type CanonicalEvent,
	type MessageOrigin,
	partsOf,
	type RunWorkspace,
	RunWorkspaceSchema,
	type WorktreeRepoChanges,
} from "@prismalens/wire";
import { sanitizeUntrustedLine } from "../../agents/engine/index.js";
import {
	type Failure,
	fail,
	isFailure,
	type ToolOutcome,
} from "../../integrations/harness/index.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { Prisma } from "../../store/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { AsksService } from "../asks/asks.service.js";
import { PullRequestsService } from "../pull-requests.service.js";
import { readWorktreeChanges } from "../runs/worktree-changes.js";
import { threadLink } from "../tree/tree-text.js";
import type { ThreadCaller } from "./caller.js";
import { said } from "./said.js";
import {
	at,
	CUT_WORDS,
	type ThreadFact,
	ThreadFacts,
	type ThreadRow,
	targetOf,
	wasCut,
} from "./thread-facts.service.js";

export const READ_VIEWS = [
	"result",
	"pending",
	"messages",
	"activity",
	"changes",
] as const;

export interface ReadInput {
	thread: string;
	view: (typeof READ_VIEWS)[number];
	after?: string;
	before?: string;
	maxChars: number;
}

type Db = Prisma.TransactionClient | PrismaService;

const VIEW_KINDS = {
	messages: [
		"operator_message",
		"agent_step",
		"error",
		"usage_limit",
		"provider_blocked",
	],
	activity: [
		"agent_step",
		"tool_result",
		"error",
		"usage_limit",
		"provider_blocked",
	],
} as const;
const EVENTS_AT_ONCE = 100;
/** Events one answer looks through before it hands back a cursor. */
const EVENTS_READ = 1_000;
const STEP_CHARS = 300;
const CALL_CHARS = 200;
const LAST_WORDS_CHARS = 2_000;
const CHANGES_DEADLINE_MS = 10_000;

const cut = (text: string, n: number) =>
	text.length > n ? `${text.slice(0, n)}…` : text;

/** A place in a thread's record: a rerun starts the record over, so it carries which one it is of. */
const cursorOf = (gen: number, ordinal: number) => `${gen}.${ordinal}`;
function parseCursor(text: string): { gen: number; ordinal: number } | null {
	const m = /^(\d+)\.(\d+)$/.exec(text.trim());
	return m ? { gen: Number(m[1]), ordinal: Number(m[2]) } : null;
}

function speakerOf(origin: MessageOrigin): string {
	const name = origin.name ? ` "${sanitizeUntrustedLine(origin.name)}"` : "";
	switch (origin.kind) {
		case "person":
			return "user";
		case "thread":
		case "child":
			return `thread${name}`;
		case "system":
			return "PrismaLens";
		default:
			return `${origin.kind.replaceAll("_", " ")}${name}`;
	}
}

/** What one event says in the conversation; empty for an event with no words. */
function messageLines(e: CanonicalEvent): string[] {
	const when = at(new Date(e.ts));
	switch (e.kind) {
		case "operator_message":
			if (e.hidden) return [];
			return partsOf(e).map(
				(p) =>
					`[${speakerOf(p.origin)} ${when}${e.delivered ? "" : ", not delivered"}] ${p.text}`,
			);
		case "agent_step":
			return e.text.trim() ? [`[agent ${when}] ${e.text}`] : [];
		case "error":
			return [`[stopped ${when}] ${e.message}`];
		case "usage_limit":
		case "provider_blocked":
			return [`[stopped ${when}] ${e.text}`];
		default:
			return [];
	}
}

/** Each call's newest record: a call is recorded again as more of its input arrives. */
type Calls = Map<string, number>;

/** What one event did, a line each; a sub-agent's are marked. */
function activityLines(
	e: CanonicalEvent,
	ordinal: number,
	calls: Calls,
): string[] {
	const when = `${at(new Date(e.ts))}${e.path.length ? " sub-agent" : ""}`;
	switch (e.kind) {
		case "agent_step":
			return [
				...(e.text.trim()
					? [`${when} said: ${cut(sanitizeUntrustedLine(e.text), STEP_CHARS)}`]
					: []),
				...e.toolCalls
					.filter((c) => calls.get(c.toolCallId) === ordinal)
					.map(
						(c) =>
							`${when} ran ${c.name} ${cut(JSON.stringify(c.args), CALL_CHARS)}`,
					),
			];
		case "tool_result":
			return e.result.ok
				? []
				: [
						`${when} ${e.result.name} failed: ${cut(sanitizeUntrustedLine(e.result.error ?? "no reason given"), STEP_CHARS)}`,
					];
		case "error":
			return [`${when} stopped: ${cut(e.message, STEP_CHARS)}`];
		case "usage_limit":
		case "provider_blocked":
			return [`${when} stopped: ${e.text}`];
		default:
			return [];
	}
}

const GONE: Record<
	Extract<WorktreeRepoChanges, { state: "unavailable" }>["reason"],
	string
> = {
	removed: "its folder was removed",
	"not-a-workspace": "its folder is no longer the one PrismaLens made",
	"commit-gone": "the commit it started at is gone",
	"no-snapshot": "it has no snapshot of its start",
	"too-many-links": "it holds too many links to read",
};

/** `pl_thread_read`: one thread, by question. */
@Injectable()
export class ThreadReading {
	constructor(
		private readonly prisma: PrismaService,
		private readonly facts: ThreadFacts,
		private readonly asks: AsksService,
		private readonly pullRequests: PullRequestsService,
	) {}

	async read(caller: ThreadCaller, input: ReadInput): Promise<ToolOutcome> {
		const row = await this.facts.find(caller, input.thread);
		if (isFailure(row)) {
			if (row.failure.error === "not_found")
				await caller.noteDenied?.("not_found", null);
			return row;
		}
		const refused = await caller.check("read", targetOf(row), row.id);
		if (refused) return refused;
		const [fact] = await this.facts.of([row]);
		const got = await this.view(caller, fact as ThreadFact, input);
		// Its project or this caller's limits may have changed while it was read.
		const now = await this.facts.find(caller, row.id);
		if (isFailure(now)) return now;
		const off = await caller.check("read", targetOf(now), row.id);
		if (off) return off;
		if (!isFailure(got)) await caller.noteRead(row.id);
		return got;
	}

	private view(
		caller: ThreadCaller,
		fact: ThreadFact,
		input: ReadInput,
	): Promise<ToolOutcome> {
		switch (input.view) {
			case "pending":
				return this.pending(caller, fact);
			case "messages":
			case "activity":
				return this.record(caller, fact, input, input.view);
			case "changes":
				return this.changes(caller, fact, input.maxChars);
			default:
				return this.result(caller, fact, input.maxChars);
		}
	}

	private async head(caller: ThreadCaller, fact: ThreadFact) {
		return (await this.facts.lines(caller, [fact]))[0] as string;
	}

	// ---------- result ----------

	private async result(
		caller: ThreadCaller,
		first: ThreadFact,
		maxChars: number,
	): Promise<ToolOutcome> {
		let fact = first;
		let body = "";
		// A message can reopen the thread between its row and its answer, so both are read at once.
		for (let tries = 0; tries < 3; tries++) {
			const read = await this.answer(fact, maxChars);
			if (read !== null) {
				body = read;
				break;
			}
			const [again] = await this.facts.byIds(caller, [fact.row.id]);
			if (!again) break;
			fact = again;
		}
		const by = [fact.row.harness, fact.row.model].filter(Boolean).join(", ");
		return said(
			[
				await this.head(caller, fact),
				...(by ? [`agent: ${by}`] : []),
				...(body ? ["", body] : []),
			].join("\n"),
		);
	}

	/** Null when the thread moved on since `fact` was read. */
	private async answer(
		fact: ThreadFact,
		maxChars: number,
	): Promise<string | null> {
		const { row, info } = fact;
		// Another agent's unfinished words are not a result.
		if (row.status === "running" || row.status === "pending")
			return "No answer yet. `messages` and `activity` show what it did so far.";
		const ended = info.status === "done" || info.status === "waiting";
		if (row.status !== "completed" || !ended) {
			const words = await this.lastWords(this.prisma, row);
			return [
				...(wasCut(fact)
					? [
							`This turn did not finish: ${CUT_WORDS}. Look at \`changes\` before you ask for the same thing again.`,
						]
					: []),
				words
					? `It did not finish. Its last words, not an answer:\n${cut(words, Math.min(maxChars, LAST_WORDS_CHARS))}`
					: "It did not finish and said nothing.",
			].join("\n");
		}
		// Only an answer needs a transaction, which takes the database's one write lock.
		return this.prisma.$transaction(async (tx) => {
			const now = await tx.thread.findUnique({
				where: { id: row.id },
				select: { status: true, eventsLost: true },
			});
			if (now?.status !== row.status) return null;
			if (now.eventsLost)
				return `Part of its record was lost (${now.eventsLost} events), so its last answer can't be told.`;
			const text = await lastAnswer(tx, row);
			if (!text) return "Its last turn ended without an answer.";
			return text.length > maxChars
				? `${text.slice(0, maxChars)}\n…[cut at ${maxChars} of ${text.length} characters; raise \`maxChars\` for more]`
				: text;
		});
	}

	/** Of its last turn only: an earlier turn's words are the answer to something else. */
	private async lastWords(db: Db, row: ThreadRow): Promise<string | null> {
		const found = await db.$queryRaw<{ event: string }[]>`
			SELECT event FROM thread_events
			WHERE threadId = ${row.id} AND foldedBy IS NULL
				AND json_extract(event, '$.kind') = 'agent_step'
				AND json_extract(event, '$.path') = '[]'
				AND trim(json_extract(event, '$.text')) != ''
				AND ordinal > coalesce((
					SELECT max(ordinal) FROM thread_events
					WHERE threadId = ${row.id} AND foldedBy IS NULL
						AND json_extract(event, '$.kind') = 'turn_input'
				), -1)
			ORDER BY ordinal DESC LIMIT 1`;
		const text = safeParseJsonObject(found[0]?.event)?.text;
		return typeof text === "string" ? text : null;
	}

	// ---------- pending ----------

	private async pending(
		caller: ThreadCaller,
		fact: ThreadFact,
	): Promise<ToolOutcome> {
		const [asks, waiting] = await Promise.all([
			this.asks.pending(fact.row.id),
			this.waitingMessages(fact.row.id),
		]);
		const link = caller.link(threadLink(fact.row));
		return said(
			[
				await this.head(caller, fact),
				...(asks.length
					? [
							`Waits for the user, who answers in PrismaLens (${link}):`,
							...asks.map(
								(a) =>
									`- ${a.kind} since ${at(new Date(a.openedAt))}: ${cut(sanitizeUntrustedLine(a.title), STEP_CHARS)}`,
							),
						]
					: ["Nothing waits for the user."]),
				waiting
					? `${waiting} message${waiting === 1 ? "" : "s"} its agent hasn't taken yet.`
					: "No messages wait for its agent.",
			].join("\n"),
		);
	}

	/** Messages sent to a thread that its agent has not taken: from threads, and typed ones still queued. */
	private async waitingMessages(id: string): Promise<number> {
		const [sent, record] = await Promise.all([
			this.prisma.threadMessage.findMany({
				where: { toId: id, state: { in: ["queued", "held"] } },
				select: { id: true },
			}),
			this.prisma.$queryRaw<
				{ kind: string; id: string | null; delivers: string | null }[]
			>`
				SELECT json_extract(event, '$.kind') AS kind,
					json_extract(event, '$.messageId') AS id,
					json_extract(event, '$.delivers') AS delivers
				FROM thread_events
				WHERE threadId = ${id} AND foldedBy IS NULL
					AND json_extract(event, '$.kind') IN ('message_queued', 'message_withdrawn', 'operator_message')
				ORDER BY ordinal`,
		]);
		const waiting = new Set(sent.map((m) => m.id));
		for (const r of record) {
			if (r.kind === "message_queued") {
				if (r.id) waiting.add(r.id);
			} else if (r.id) waiting.delete(r.id);
			for (const d of r.delivers ? (JSON.parse(r.delivers) as string[]) : [])
				waiting.delete(d);
		}
		return waiting.size;
	}

	// ---------- messages and activity ----------

	private async record(
		caller: ThreadCaller,
		fact: ThreadFact,
		input: ReadInput,
		view: "messages" | "activity",
	): Promise<ToolOutcome> {
		const id = fact.row.id;
		const head = await this.prisma.thread.findUniqueOrThrow({
			where: { id },
			select: { eventGeneration: true, eventsLost: true },
		});
		const gen = head.eventGeneration;
		const from = cursorIn(input);
		if (from && isFailure(from)) return from;
		const kept = from && from.gen === gen ? from : null;
		const forward = kept?.way === "after";
		const lines: string[][] = [];
		let left = input.maxChars;
		let edge = kept?.ordinal ?? null;
		let first: number | null = null;
		let last: number | null = null;
		let more = false;
		// Read newest first, a call's fullest record comes first; read forward, it is looked up.
		const calls: Calls =
			forward && view === "activity" && edge !== null
				? await this.lastRecords(id, edge)
				: new Map();
		for (let seen = 0; seen < EVENTS_READ; seen += EVENTS_AT_ONCE) {
			const rows = (await this.events(id, view, edge, forward)).map((r) => ({
				ordinal: Number(r.ordinal),
				event: safeParseJsonObject(r.event) as CanonicalEvent | null,
			}));
			for (const { ordinal, event } of rows)
				if (event?.kind === "agent_step")
					for (const { toolCallId } of event.toolCalls)
						calls.set(
							toolCallId,
							Math.max(ordinal, calls.get(toolCallId) ?? 0),
						);
			for (const { ordinal, event } of rows) {
				const got = !event
					? []
					: view === "messages"
						? messageLines(event)
						: activityLines(event, ordinal, calls);
				const size = got.join("\n").length;
				if (size > left && lines.length) {
					more = true;
					break;
				}
				if (got.length)
					lines.push(
						size > left
							? [`${got.join("\n").slice(0, left)}…[cut, ${size} characters]`]
							: got,
					);
				left -= size;
				edge = ordinal;
				first = first === null ? ordinal : Math.min(first, ordinal);
				last = last === null ? ordinal : Math.max(last, ordinal);
				if (left <= 0) {
					more = true;
					break;
				}
			}
			if (more || rows.length < EVENTS_AT_ONCE) break;
			if (seen + EVENTS_AT_ONCE >= EVENTS_READ) more = true;
		}
		const shown = forward ? lines : lines.reverse();
		const newest = last ?? kept?.ordinal ?? 0;
		return said(
			[
				await this.head(caller, fact),
				...(from && !kept
					? [
							"Its record was started over since that cursor, so this is the newest.",
						]
					: []),
				...(head.eventsLost
					? [`${head.eventsLost} events of its record were lost.`]
					: []),
				...(wasCut(fact) ? [`Its last turn was cut: ${CUT_WORDS}.`] : []),
				"",
				...(shown.length
					? shown.map((l) => l.join("\n"))
					: [forward ? "Nothing new." : "Nothing here."]),
				"",
				...(!forward && more && first !== null
					? [`Older: pass \`before\` "${cursorOf(gen, first)}".`]
					: []),
				...(kept?.way === "before"
					? []
					: [
							`${forward && more ? "More" : "Only what is new next time"}: pass \`after\` "${cursorOf(gen, newest)}".`,
						]),
			].join("\n"),
		);
	}

	/** Where each tool call after `edge` was last recorded. */
	private async lastRecords(id: string, edge: number): Promise<Calls> {
		const rows = await this.prisma.$queryRaw<
			{ call: string; ordinal: bigint | number }[]
		>`
			SELECT json_extract(c.value, '$.toolCallId') AS call, MAX(e.ordinal) AS ordinal
			FROM thread_events e, json_each(e.event, '$.toolCalls') c
			WHERE e.threadId = ${id} AND e.foldedBy IS NULL AND e.ordinal > ${edge}
				AND json_extract(e.event, '$.kind') = 'agent_step'
			GROUP BY call`;
		return new Map(rows.map((r) => [r.call, Number(r.ordinal)]));
	}

	private events(
		id: string,
		view: "messages" | "activity",
		edge: number | null,
		forward: boolean,
	): Promise<{ ordinal: bigint | number; event: string }[]> {
		const past =
			edge === null
				? Prisma.empty
				: forward
					? Prisma.sql`AND ordinal > ${edge}`
					: Prisma.sql`AND ordinal < ${edge}`;
		// A sub-agent's steps are its parent's work, not the conversation.
		const top =
			view === "messages"
				? Prisma.sql`AND json_extract(event, '$.path') = '[]'`
				: Prisma.empty;
		return this.prisma.$queryRaw`
			SELECT ordinal, event FROM thread_events
			WHERE threadId = ${id} AND foldedBy IS NULL ${past} ${top}
				AND json_extract(event, '$.kind') IN (${Prisma.join([...VIEW_KINDS[view]])})
			ORDER BY ordinal ${forward ? Prisma.sql`ASC` : Prisma.sql`DESC`}
			LIMIT ${EVENTS_AT_ONCE}`;
	}

	// ---------- changes ----------

	private async changes(
		caller: ThreadCaller,
		fact: ThreadFact,
		maxChars: number,
	): Promise<ToolOutcome> {
		const stored = await this.prisma.thread.findUnique({
			where: { id: fact.row.id },
			select: { workspace: true },
		});
		const ws = RunWorkspaceSchema.safeParse(
			safeParseJsonObject(stored?.workspace),
		).data as RunWorkspace | undefined;
		const [read, prs] = await Promise.all([
			ws && ws.layout !== "folder"
				? readWorktreeChanges(ws, {
						patch: "none",
						deadlineMs: CHANGES_DEADLINE_MS,
					})
				: { repos: [] },
			this.pullRequests.stored(fact.row.id),
		]);
		const lines = read.repos.flatMap(repoLines);
		if (!ws) lines.push("It has no folder yet.");
		else if (ws.layout === "folder")
			lines.push(
				"It works in a plain folder with no git, so its changes aren't tracked.",
			);
		for (const pr of prs)
			lines.push(
				`PR #${pr.number} ${pr.state}, checks ${pr.checks.state}, review ${pr.review}${pr.conflicts ? ", has conflicts" : ""}: ${sanitizeUntrustedLine(pr.title ?? "")} ${pr.url}`,
			);
		const text = lines.join("\n");
		return said(
			`${await this.head(caller, fact)}\n\n${text.length > maxChars ? `${text.slice(0, maxChars)}\n…[cut; raise \`maxChars\` for more]` : text}`,
		);
	}
}

function cursorIn(
	input: ReadInput,
): { way: "after" | "before"; gen: number; ordinal: number } | Failure | null {
	if (input.after && input.before)
		return fail(
			"invalid_input",
			"Pass `after` or `before`, not both.",
			"Call again with one of them.",
		);
	const way = input.after ? "after" : input.before ? "before" : null;
	if (!way) return null;
	const parsed = parseCursor(input[way] as string);
	return parsed
		? { way, ...parsed }
		: fail(
				"invalid_input",
				`\`${way}\` is not a cursor pl_thread_read gave.`,
				"Pass it exactly as returned, or leave it out.",
			);
}

function repoLines(r: WorktreeRepoChanges): string[] {
	const name = sanitizeUntrustedLine(r.repo);
	if (r.state === "unavailable") return [`${name}: ${GONE[r.reason]}.`];
	const sync = r.sync
		? `, ${r.sync.ahead} ahead and ${r.sync.behind} behind its upstream`
		: ", not pushed";
	return [
		`${name}: ${r.branch ? `branch ${r.branch}` : "no branch"}${sync}. ${r.files.length}${r.truncated ? "+" : ""} files changed since ${r.base.slice(0, 7)}, +${r.additions} -${r.deletions}`,
		...r.files.map(
			(f) =>
				`- ${f.status} ${f.path}${f.additions === null ? "" : ` +${f.additions} -${f.deletions ?? 0}`}`,
		),
	];
}

/** The last answer of a finished thread: only a step after its newest prompt that ended the turn. */
async function lastAnswer(db: Db, row: { id: string }): Promise<string | null> {
	// A prompt or tool call can end a turn without a reply. Never reach past it for older prose.
	const [last] = await db.$queryRaw<{ event: string }[]>`
		SELECT event FROM thread_events
		WHERE threadId = ${row.id} AND foldedBy IS NULL AND branchId = 'run'
			AND json_extract(event, '$.path') = '[]'
			AND json_extract(event, '$.kind') IN ('agent_step', 'operator_message', 'turn_input')
		ORDER BY seq DESC LIMIT 1`;
	const step = safeParseJsonObject(last?.event);
	if (
		step?.kind !== "agent_step" ||
		typeof step.text !== "string" ||
		!Array.isArray(step.toolCalls) ||
		step.toolCalls.length
	)
		return null;
	return step.text.trim() || null;
}
