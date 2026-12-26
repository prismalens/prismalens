// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Injectable,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
	Optional,
} from "@nestjs/common";
import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/config/harness";
import {
	type CanonicalEvent,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	REWIND_BLOCK_WORDS,
	type RewindBlock,
	type RewindPreview,
	type StoppedBy,
	SUBAGENT_STATES,
	type SubagentState,
	type SubagentSummary,
	type SubagentsPage,
	startedByLine,
	stopReasonOf,
	THREAD_MESSAGE_CHARS,
	type ThreadLink,
	type ThreadLinks,
	type ThreadMessageChange,
	type ThreadMessageMode,
	type ThreadNodeState,
	type ThreadStopReason,
	type ThreadTreeSettings,
} from "@prismalens/contracts";
import type {
	Investigation,
	Prisma,
	QueueItem,
	SubagentSession,
	ThreadMessage as ThreadMessageRow,
} from "@prismalens/database";
import {
	type Failure,
	fail,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { storedUseDefault } from "../../core/harness/harness.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	DispatchService,
	type LineWait,
} from "../../infrastructure/dispatch/dispatch.service.js";
import { fromSystem } from "../../infrastructure/dispatch/message-origin.js";
import type { PromptNote } from "../../infrastructure/queue/run-queue.js";
import { ThreadQueue } from "../../infrastructure/queue/thread-queue.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { commandExecutor } from "../commands/command-actions.js";
import { ThreadCommandsService } from "../commands/thread-commands.service.js";
import {
	InvestigationsService,
	isForeignKeyViolation,
} from "../investigations/investigations.service.js";
import { AGENT_STARTED_ROLE } from "../thread-tools/inside-callers.service.js";
import { levelOf } from "../thread-tools/level.js";
import { committedHeads } from "../threads/committed-heads.js";
import { RewindService } from "../threads/rewind.service.js";
import { isSettled } from "../threads/settled.js";
import { fixOf, startedVia } from "../threads/started-via.js";
import { ThreadBatchService } from "../threads/thread-batch.service.js";
import { isGrouped, ROOTS_PROJECT } from "../threads/thread-roots.js";
import { ThreadStatusService } from "../threads/thread-status.service.js";
import { actionReason, ThreadsService } from "../threads/threads.service.js";
import { InboxService } from "../wakes/inbox.service.js";
import { raisesApp } from "./app-reach.js";
import {
	type BatchArgs,
	type BatchCall,
	batchExecutor,
	bindBatch,
} from "./batch-actions.js";
import {
	MAX_DEPTH,
	RESULT,
	resultKey,
	resultsMessage,
	resultText,
} from "./child-results.js";
import { changedLines, type MessageChangedEvent } from "./message-changes.js";
import {
	PendingActionsService,
	STOPPED_CALLER,
} from "./pending-actions.service.js";
import { PutOff } from "./put-off.js";
import {
	NOTICE,
	noticeKey,
	noticeLine,
	noticeReason,
	noticeText,
	noticeWakes,
	stopHow,
	stopperOf,
} from "./stop-notices.js";
import { isDuplicate, TreeIo } from "./tree-io.service.js";
import { TreeSettings } from "./tree-settings.service.js";
import {
	AGENT_ROLE,
	AGENT_STARTED,
	TREE_BRANCH,
	threadIdOf,
	threadLink,
	treeMessageText,
} from "./tree-text.js";

export { threadLink };

const logger = new Logger({ context: "ThreadTree" });

/** How often queued messages and approved actions are looked at. */
const TICK_MS = 2_000;
/** Queued messages one delivery pass reads. */
const MESSAGE_BATCH = 100;
/** An idle starter is woken for stop notices at most this often; a burst becomes one notice. */
const WAKE_GAP_MS = 60_000;
/** Refused reopens of an idle receiver before its message waits for the receiver's next run. */
const REOPEN_TRIES = 30;
/** Turns that may end without reading one message before it waits for the receiver's next run. */
const UNREAD_TRIES = 3;

/** Newest steps read for a thread's closing message: past its sub-agents' last ones. */
const CLOSING_ROWS = 200;

interface CapDb {
	investigation: {
		count(a: { where: Prisma.InvestigationWhereInput }): Promise<number>;
	};
	threadMessage: {
		count(a: { where: Prisma.ThreadMessageWhereInput }): Promise<number>;
	};
}

/** A cap refused a start inside its transaction, which rolls it back. */
class StartRefused extends Error {
	constructor(readonly failure: Failure) {
		super(failure.failure.message);
	}
}

export type WorkspaceKind =
	"new_from_parent" | "new_from_ref" | "same_project_fresh";

export interface StartArgs {
	title: string;
	brief: string;
	agent?: string;
	model?: string;
	effort?: string;
	access?: AccessLevel;
	workspace: { kind: WorkspaceKind; ref?: string };
	report?: "on_end" | "none";
	requestId: string;
}

export interface SendArgs {
	to: string;
	text: string;
	mode: ThreadMessageMode;
	requestId: string;
}

type Row = Pick<
	Investigation,
	| "id"
	| "title"
	| "role"
	| "parentId"
	| "rootId"
	| "depth"
	| "status"
	| "scheduleId"
	| "createdAt"
	| "startedAt"
	| "harness"
	| "settledAt"
	| "lastActivityAt"
	| "updatedAt"
	| "endReason"
	| "awaitingApprovalAt"
	| "completedAt"
	| "autoPause"
	| "error"
	| "lastTurnOutcome"
	| "stoppedBy"
	| "triggerReason"
>;

const ROW = {
	id: true,
	title: true,
	role: true,
	parentId: true,
	rootId: true,
	depth: true,
	status: true,
	scheduleId: true,
	createdAt: true,
	startedAt: true,
	harness: true,
	settledAt: true,
	lastActivityAt: true,
	updatedAt: true,
	endReason: true,
	awaitingApprovalAt: true,
	completedAt: true,
	autoPause: true,
	error: true,
	lastTurnOutcome: true,
	triggerReason: true,
	stoppedBy: true,
} as const;

const LIVE = [...LIVE_WORKFLOW_STATUSES];
/** The newest sub-agents a thread's links carry; running ones come on top. */
const SUBAGENTS_LISTED = 200;
/** The id settles rows that started in the same millisecond, so a page never skips or repeats one. */
const SUBAGENTS_NEWEST = [
	{ startedAt: "desc" },
	{ id: "desc" },
] satisfies Prisma.SubagentSessionOrderByWithRelationInput[];

/** How deep a thread this one starts would sit. */
const depthBelow = (caller: Pick<Row, "depth">) => caller.depth + 1;

export function nodeState(row: { status: string }): ThreadNodeState {
	switch (row.status) {
		case "pending":
			return "queued";
		case "completed":
			return "answered";
		case "failed":
			return "failed";
		case "cancelled":
			return "stopped";
		default:
			return "running";
	}
}

const cap = (text: string, n = THREAD_MESSAGE_CHARS) =>
	text.length > n ? `${text.slice(0, n - 1)}…` : text;

const rank = (level: AccessLevel) => ACCESS_LEVELS.indexOf(level);

const DAY_MS = 24 * 60 * 60 * 1000;

const nameOf = (row: { title: string | null }) =>
	row.title?.trim() || "a thread";

const ABOVE_APP = (to: Row) =>
	fail(
		"above_level",
		`${threadLink(to)} has a higher permission level than this thread and than a connected app it works for.`,
		"Tell the user; they can message it themselves.",
	);

const isStarter = (to: string) => to.trim().toLowerCase() === "starter";
const NO_STARTER = () =>
	fail(
		"invalid_input",
		"No thread started this one.",
		"Pass a thread's link from pl_thread_list instead.",
	);

/** `pl_thread_rewind`'s bound args: the card and the pending row never hold `back` (#1193 R11). */
interface RewindArgs {
	threadId: string;
	seq: number;
	messageOrdinal: number;
	revision: number;
	repos: Record<string, { head: string; tree: string }>;
	include: [];
	text: string;
	turns: number;
	/** The bound preview, as the card shows it. */
	card: string;
}

/** A block as the agent reads it, with what to do instead. */
function rewindBlockFailure(block: RewindBlock | null): Failure | null {
	if (!block) return null;
	const next: Record<RewindBlock, string> = {
		"view-only": "Tell the user; this device cannot edit.",
		"not-yours": "Pick a message the user sent; pass a larger `back`.",
		running: "Stop it first with pl_thread_stop.",
		queued: "Wait until its queued messages are sent, then call again.",
	};
	return fail("invalid_input", REWIND_BLOCK_WORDS[block], next[block]);
}

/** The card: what folds, which files go back and stay, and how the session continues. */
function rewindCard(p: RewindPreview): string {
	const ok = p.repos.flatMap((r) => (r.state === "ok" ? [r] : []));
	const list = (xs: string[]) =>
		xs.length
			? `${xs.slice(0, 8).join(", ")}${xs.length > 8 ? ", …" : ""}`
			: "none";
	return [
		`Folds ${p.turns} turn${p.turns === 1 ? "" : "s"}.`,
		`Sets back: ${list(ok.flatMap((r) => r.revert.map((f) => f.path)))}.`,
		`Keeps: ${list(ok.flatMap((r) => r.kept.map((k) => k.path)))}.`,
		`Changed during a turn, kept: ${list(ok.flatMap((r) => r.duringTurn))}.`,
		`Stays: ${p.stays.join(", ")}.`,
		p.session.via === "fork"
			? "The agent's session is cut back to the message."
			: p.session.via === "new"
				? "A new session starts."
				: `A new session gets the conversation so far${p.session.why ? ` (${p.session.why})` : ""}.`,
	].join("\n");
}

/** Answers whether `runId` may read `threadId`: its subject's records, or a thread linked to it. */
export type CanRead = (runId: string, threadId: string) => Promise<boolean>;

/**
 * Threads that start threads (#1101 cat 10): flat siblings. An agent starts a thread and
 * messages any thread it can read, as a person would, inside the user's caps.
 */
/** What the sender is told about a message that waits in the receiver's line. */
const LINE_WAITS: Record<LineWait, string> = {
	paused:
		"is stopped: your message waits in line until the user presses Continue.",
	question:
		"waits for an answer from the user: your message goes once that is given.",
	next_step:
		"goes on working and gets your message at its next step. If its turn ends first, your message starts the next one.",
	cut_in:
		"runs a turn another agent's `steer` started: your message goes after it.",
	turn: "gets this when the turn it runs and the messages before yours are done.",
};

@Injectable()
export class ThreadTreeService
	implements OnApplicationBootstrap, OnModuleDestroy
{
	private timer: ReturnType<typeof setInterval> | undefined;
	private ticking: Promise<void> | null = null;
	private readonly putOff = new PutOff();
	/** Refused or failed reopens per message; past REOPEN_TRIES it waits for a running receiver. */
	private readonly refused = new Map<string, number>();
	/** Turns that ended without reading a message they had taken, per message. */
	private readonly unread = new Map<string, number>();
	private draining: Promise<void> = Promise.resolve();
	/** Set by the thread tools; until then only linked threads are readable. */
	canRead: CanRead = (a, b) => this.linked(a, b);
	/** Set by the thread tools: tells each thread about the ones it waits for. */
	sweepWaits: () => Promise<void> = async () => {};
	/** Started threads that ended after this were not yet looked at; the first tick reads the last hour. */
	private stoppedTo = new Date(clock.now() - 60 * 60_000);
	/** When each starter was last woken for a stop notice. */
	private readonly woken = new Map<string, number>();
	/** The state of each started thread its starter last read, by starter (#1101 cat 10). */
	private readonly seen = new Map<string, Map<string, string>>();
	/** The newest message change each sender's agent was told of, by its event's seq. */
	private readonly changesTold = new Map<string, number>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly threads: ThreadsService,
		private readonly dispatch: DispatchService,
		investigations: InvestigationsService,
		private readonly settings: TreeSettings,
		private readonly actions: PendingActionsService,
		private readonly io: TreeIo,
		@Optional() private readonly inbox?: InboxService,
		@Optional() private readonly statuses?: ThreadStatusService,
		@Optional() private readonly rewinds?: RewindService,
		@Optional() private readonly batches?: ThreadBatchService,
		@Optional() private readonly commands?: ThreadCommandsService,
		@Optional() queue?: ThreadQueue,
	) {
		// The receiver may have been raised while the message waited in its line.
		queue?.checkBefore("thread", async (tx, item) => {
			const m = await tx.threadMessage.findUnique({
				where: { id: item.id },
				select: { fromId: true, rootId: true },
			});
			return m && (await raisesApp(tx, m, item.investigationId))
				? "above_limit"
				: null;
		});
		// The starter's next prompt carries what changed in the threads it started.
		dispatch.addPromptNote?.(async (id) => {
			const text = await this.statusLine(id);
			return text ? { text } : null;
		});
		dispatch.addPromptNote?.((id) => this.changedLine(id), { everyTurn: true });
		dispatch.onThreadMessageChanged?.((item, change) =>
			this.messageChanged(item, change),
		);
		investigations.onEventsAppended((id, events) => this.takeBack(id, events));
		actions.register("pl_thread_start", {
			check: (caller) => this.startRefusal(caller),
			run: (caller, args, actionId) =>
				this.startThread(caller, args as StartArgs, actionId),
			already: async (_caller, _args, actionId) =>
				!!(await this.prisma.investigation.findFirst({
					where: { triggerReason: actionReason(actionId) },
					select: { id: true },
				})),
			describe: (args) => {
				const a = args as StartArgs;
				return {
					title: `Start a thread: ${a.title}`,
					detail: a.brief,
				};
			},
			done: (args, value) =>
				`started ${(value as { link: string }).link}.${(args as StartArgs).report === "none" ? " It sends nothing when it finishes." : " Its closing message comes to you when it finishes."}`,
		});
		this.rewindExecutor();
		if (batches) actions.register("pl_thread_batch", batchExecutor(batches));
		if (commands)
			actions.register("pl_command_start", commandExecutor(commands));
	}

	/** The set an agent's batch names, counted and fixed before the gate (#1334 L16). */
	async bindBatch(
		callerId: string,
		call: BatchCall,
	): Promise<BatchArgs | Failure> {
		if (!this.batches)
			return fail("internal", "Batches are not wired.", "Continue without it.");
		const ids: string[] = [];
		for (const name of call.threads ?? []) {
			const row = await this.resolve(callerId, name);
			if (!row && isStarter(name)) return NO_STARTER();
			if (!row || !(await this.canRead(callerId, row.id)))
				return fail(
					"not_found",
					`No thread "${name}" that this thread can read.`,
					"Pass links from pl_thread_list, or `starter`.",
				);
			if (row.id === callerId)
				return fail(
					"invalid_input",
					"A thread can't act on itself here.",
					"Leave it out, or ask the user.",
				);
			ids.push(row.id);
		}
		return bindBatch(
			this.batches,
			callerId,
			call,
			call.threads ? ids : undefined,
			(id) => this.canRead(callerId, id),
		);
	}

	/** The edit an agent asked for, bound to what it was shown (#1193 R11). */
	private rewindExecutor(): void {
		this.actions.register("pl_thread_rewind", {
			check: (caller, args) => this.rewindRefusal(caller, args as RewindArgs),
			run: (caller, args, actionId) =>
				this.rewindThread(caller, args as RewindArgs, actionId),
			// A rewind that landed before a crash left its marker, keyed by the action's id.
			already: async (_caller, args, actionId) =>
				!!(await this.prisma.investigationEvent.findFirst({
					where: {
						investigationId: (args as RewindArgs).threadId,
						branchId: "rewinds",
						event: { contains: `"rewindId":"${actionId}"` },
					},
					select: { id: true },
				})),
			describe: (args) => {
				const a = args as RewindArgs;
				return {
					title: `Edit a thread's message: ${cap(a.text, 80)}`,
					detail: `${a.card}\n\nThe new message:\n${a.text}`,
				};
			},
			done: (args, value) =>
				(value as { line?: string }).line ??
				`Rewound ${(args as RewindArgs).threadId}.`,
		});
	}

	/** Binds `back` to the message and what a preview showed, before the gate (#1193 R11). */
	async bindRewind(
		callerId: string,
		input: { id: string; back: number; text: string; requestId: string },
	): Promise<RewindArgs | Failure> {
		const target = await this.resolve(callerId, input.id);
		const refused = await this.rewindTarget(callerId, input.id, target);
		if (refused) return refused;
		const rewinds = this.rewinds as RewindService;
		const t = target as Row;
		const sent = await rewinds.sentMessages(t.id);
		const seq = sent[input.back - 1];
		if (seq === undefined)
			return fail(
				"invalid_input",
				`${threadLink(t)} has ${sent.length} sent message${sent.length === 1 ? "" : "s"}.`,
				"Pass a smaller `back`; 1 is the last message.",
			);
		const p = await rewinds.preview(t.id, seq, true);
		const blocked = rewindBlockFailure(p.block);
		if (blocked) return blocked;
		return {
			threadId: t.id,
			seq,
			messageOrdinal: p.messageOrdinal,
			revision: p.revision,
			repos: Object.fromEntries(
				p.repos.flatMap((r) =>
					r.state === "ok" ? [[r.repo, { head: r.head, tree: r.tree }]] : [],
				),
			),
			include: [],
			text: input.text,
			turns: p.turns,
			card: rewindCard(p),
		};
	}

	private async rewindTarget(
		callerId: string,
		id: string,
		target: Row | null,
	): Promise<Failure | null> {
		if (!this.rewinds)
			return fail("disabled", "Edits are not running here.", "Continue.");
		if (!target && isStarter(id)) return NO_STARTER();
		if (!target || !(await this.canRead(callerId, target.id)))
			return fail(
				"not_found",
				`No thread "${id}" that this thread can read.`,
				"Pass a link from pl_thread_list, or `starter`.",
			);
		if (target.id === callerId)
			return fail(
				"invalid_input",
				"A thread can't edit its own messages.",
				"Say the corrected thing in your next message instead.",
			);
		const caller = await this.row(callerId);
		const from = {
			fromId: callerId,
			rootId: caller ? this.chainOf(caller) : callerId,
		};
		return (await raisesApp(this.prisma, from, target.id))
			? ABOVE_APP(target)
			: null;
	}

	private async rewindRefusal(
		callerId: string,
		args: RewindArgs,
	): Promise<Failure | null> {
		const target = await this.row(args.threadId);
		const refused = await this.rewindTarget(callerId, args.threadId, target);
		if (refused) return refused;
		const p = await (this.rewinds as RewindService)
			.preview(args.threadId, args.seq, true)
			.catch(() => null);
		if (!p)
			return fail(
				"not_found",
				"That message is no longer in the thread.",
				"Call pl_thread_rewind again to see the current state.",
			);
		return rewindBlockFailure(p.block);
	}

	private async rewindThread(
		callerId: string,
		args: RewindArgs,
		actionId: string,
	): Promise<ToolOutcome> {
		const rewinds = this.rewinds as RewindService;
		const target = (await this.row(args.threadId)) as Row;
		const result = await rewinds.rewind(
			{
				id: args.threadId,
				seq: args.seq,
				text: args.text,
				expect: {
					messageOrdinal: args.messageOrdinal,
					revision: args.revision,
					repos: args.repos,
				},
				include: [],
				...(/^[0-9a-f-]{36}$/i.test(actionId) ? { rewindId: actionId } : {}),
			},
			{ kind: "thread", id: callerId },
			true,
		);
		if (result.state === "refused")
			return result.reason === "stale" || result.reason === "conflict"
				? fail(
						"invalid_input",
						`${threadLink(target)} changed since the edit was shown.`,
						"Call pl_thread_rewind again to see the current state.",
					)
				: result.reason === "interrupted"
					? fail(
							"internal",
							`The edit of ${threadLink(target)} stopped partway.`,
							"Do not retry; its thread offers Restore to the user.",
						)
					: (rewindBlockFailure(result.reason) ??
						fail("internal", "The edit did not run.", "Continue without it."));
		const line = `Rewound ${threadLink(target)}: ${args.turns} turn${args.turns === 1 ? "" : "s"} folded, ${result.reverted.length} file${result.reverted.length === 1 ? "" : "s"} set back, ${result.kept.length} kept. ${result.sent ? "It continues from the edited message." : (result.why ?? "The edited message was not sent.")}`;
		return {
			value: {
				status: result.sent ? "rewound" : "rewound_not_sent",
				link: threadLink(target),
				reverted: result.reverted.length,
				kept: result.kept.length,
				...(result.why ? { why: result.why } : {}),
				line,
			},
		};
	}

	onApplicationBootstrap(): void {
		void this.actions
			.resume()
			.catch((e) => logger.warn(`Resuming pending actions failed: ${e}`));
		this.timer = clock.setInterval(() => void this.tick(), TICK_MS);
		this.timer.unref?.();
	}

	/** The database closes after this, so a tick in flight ends first. */
	async onModuleDestroy(): Promise<void> {
		clock.clearInterval(this.timer);
		this.actions.stop();
		await this.ticking;
	}

	/** One pass: cancelled callers, every queued delivery, then approved actions. */
	tick(): Promise<void> {
		this.ticking ??= (async () => {
			try {
				await this.sweepCancelled();
				await this.sweepStops();
				await this.sweepResults();
				await this.sweepWaits();
				await this.drain();
				await this.actions.deliverOutcomes();
				await this.settleAllowances();
			} catch (e) {
				logger.warn(`Thread tick failed: ${(e as Error).message}`);
			}
		})().finally(() => {
			this.ticking = null;
		});
		return this.ticking;
	}

	private row(id: string): Promise<Row | null> {
		return this.prisma.investigation.findUnique({ where: { id }, select: ROW });
	}

	/** Where a thread's start chain began: the allowance's key. */
	chainOf(row: Pick<Row, "id" | "rootId">): string {
		return row.rootId ?? row.id;
	}

	/** One started by the other, or a message between them either way. */
	async linked(a: string, b: string): Promise<boolean> {
		if (a === b) return true;
		const [started, messaged] = await Promise.all([
			this.prisma.investigation.count({
				where: {
					OR: [
						{ id: a, parentId: b },
						{ id: b, parentId: a },
					],
				},
			}),
			this.prisma.threadMessage.count({
				where: {
					OR: [
						{ fromId: a, toId: b },
						{ fromId: b, toId: a },
					],
				},
			}),
		]);
		return started + messaged > 0;
	}

	private async linkOf(
		m: Row,
		status?: ThreadLink["status"],
	): Promise<ThreadLink> {
		return {
			id: m.id,
			title: m.title,
			link: threadLink(m),
			state: nodeState(m),
			...(status ? { status } : {}),
			harness: m.harness,
			startedAt: (m.startedAt ?? m.createdAt).toISOString(),
			unread: await this.prisma.threadMessage.count({
				where: { toId: m.id, state: "queued" },
			}),
		};
	}

	/** Who started a thread and the threads it started, for its details card. */
	async links(id: string): Promise<ThreadLinks | null> {
		const row = await this.row(id);
		if (!row) return null;
		const starter = row.parentId ? await this.row(row.parentId) : null;
		const started = await this.prisma.investigation.findMany({
			where: { parentId: id, deleteAt: null },
			orderBy: { createdAt: "asc" },
			select: ROW,
		});
		const subagents = await this.subagentLinks(row);
		const chainId = this.chainOf(row);
		const allowance = await this.prisma.treeAllowance.findUnique({
			where: { rootId: chainId },
		});
		const s = await this.settings.get();
		// The list's status set, so an asking or limited thread never reads Done (#1101 cat 2).
		const status = await this.statuses
			?.statuses(
				[...(starter ? [starter] : []), ...started].map((r) => ({
					id: r.id,
					status: r.status,
					awaitingApprovalAt: r.awaitingApprovalAt,
					autoPause: r.autoPause,
					lastActivityAt: r.lastActivityAt ?? r.updatedAt,
					lastTurnOutcome: r.lastTurnOutcome,
				})),
			)
			.catch(() => undefined);
		return {
			startedBy: starter
				? {
						...(await this.linkOf(starter, status?.get(starter.id)?.status)),
						via: startedVia(row),
					}
				: null,
			started: await Promise.all(
				started.map(async (m) => {
					const fix = fixOf(m);
					return {
						...(await this.linkOf(m, status?.get(m.id)?.status)),
						via: startedVia(m),
						...(fix ? { fix } : {}),
						endedAt: m.completedAt?.toISOString() ?? null,
					};
				}),
			),
			...subagents,
			allowance: allowance
				? { grantedAt: allowance.grantedAt.toISOString() }
				: null,
			chainId,
			limits: {
				agentsStartThreads: s.agentsStartThreads,
				perStarter: s.children,
				total: s.perTree,
				turnsPerDay: s.turnsPerDay,
				pairPerDay: s.pairPerDay,
			},
		};
	}

	/** The newest sub-agents, plus every running one with the ancestors it sits under. */
	private async subagentLinks(row: Row) {
		const where = { investigationId: row.id };
		const live = (LIVE as string[]).includes(row.status);
		const [newest, running, subagentsTotal, subagentsDirect] =
			await Promise.all([
				this.prisma.subagentSession.findMany({
					where,
					orderBy: SUBAGENTS_NEWEST,
					take: SUBAGENTS_LISTED,
				}),
				live
					? this.prisma.subagentSession.findMany({
							where: { ...where, state: "running" },
						})
					: [],
				this.prisma.subagentSession.count({ where }),
				this.prisma.subagentSession.count({
					where: { ...where, parentSessionId: null },
				}),
			]);
		const kept = new Map([...newest, ...running].map((a) => [a.sessionId, a]));
		const walked = new Set<string>();
		let level = running;
		while (level.length) {
			const up = level.flatMap((a) =>
				a.parentSessionId && !walked.has(a.parentSessionId)
					? [a.parentSessionId]
					: [],
			);
			for (const p of up) walked.add(p);
			const missing = [...new Set(up)].filter((p) => !kept.has(p));
			const found = missing.length
				? await this.prisma.subagentSession.findMany({
						where: { ...where, sessionId: { in: missing } },
					})
				: [];
			for (const a of found) kept.set(a.sessionId, a);
			level = [...new Set(up)].flatMap((p) => kept.get(p) ?? []);
		}
		const rows = [...kept.values()].sort(
			(a, b) =>
				a.startedAt.getTime() - b.startedAt.getTime() || (a.id < b.id ? -1 : 1),
		);
		return {
			subagents: await this.subagentRows(row, rows),
			subagentsTotal,
			subagentsDirect,
		};
	}

	/** One level of a thread's sub-agents, newest first; null when the thread is gone. */
	async subagents(
		id: string,
		page: { parent?: string; before?: string; limit: number },
	): Promise<SubagentsPage | null> {
		const row = await this.row(id);
		if (!row) return null;
		const where = { investigationId: id, parentSessionId: page.parent ?? null };
		const [found, total] = await Promise.all([
			this.prisma.subagentSession.findMany({
				where,
				orderBy: SUBAGENTS_NEWEST,
				take: page.limit + 1,
				...(page.before
					? {
							cursor: {
								investigationId_sessionId: {
									investigationId: id,
									sessionId: page.before,
								},
							},
							skip: 1,
						}
					: {}),
			}),
			this.prisma.subagentSession.count({ where }),
		]);
		const rows = found.slice(0, page.limit);
		return {
			subagents: await this.subagentRows(row, rows),
			total,
			next:
				found.length > rows.length ? (rows.at(-1)?.sessionId ?? null) : null,
		};
	}

	private async subagentRows(
		thread: Row,
		rows: SubagentSession[],
	): Promise<SubagentSummary[]> {
		// A turn that ended took its sub-agents with it (#1176 D16).
		const ended = !(LIVE as string[]).includes(thread.status);
		const counts = await this.prisma.subagentSession.groupBy({
			by: ["parentSessionId"],
			where: { investigationId: thread.id, parentSessionId: { not: null } },
			_count: true,
		});
		const children = new Map(counts.map((c) => [c.parentSessionId, c._count]));
		return rows.map((a) => ({
			sessionId: a.sessionId,
			parentSessionId: a.parentSessionId,
			title: a.title.slice(0, 200),
			state:
				ended && a.state === "running"
					? "cancelled"
					: (SUBAGENT_STATES as readonly string[]).includes(a.state)
						? (a.state as SubagentState)
						: "running",
			startedAt: a.startedAt.toISOString(),
			endedAt: a.endedAt?.toISOString() ?? null,
			children: children.get(a.sessionId) ?? 0,
		}));
	}

	/** Resolves `to` from an agent: a link, an id, or `starter`. */
	async resolve(selfId: string, to: string): Promise<Row | null> {
		const key = to.trim();
		if (key.toLowerCase() === "starter") {
			const self = await this.row(selfId);
			return self?.parentId ? this.row(self.parentId) : null;
		}
		const id = threadIdOf(key);
		return id ? this.row(id) : null;
	}

	// ---------- pl_thread_start ----------

	private async startRefusal(callerId: string): Promise<Failure | null> {
		const s = await this.settings.get();
		if (s.agentsStartThreads === "never")
			return fail(
				"disabled",
				"The user turned off starting threads.",
				"Do the work yourself in this thread.",
			);
		const caller = await this.row(callerId);
		if (!caller)
			return fail(
				"run_ended",
				"This thread is gone.",
				"Stop starting threads.",
			);
		// A plain folder has no commits to branch from, so a new thread would share this thread's folder.
		const project = await this.prisma.investigation.findUnique({
			where: { id: callerId },
			select: { deleteAt: true, repository: { select: ROOTS_PROJECT } },
		});
		if (project?.deleteAt)
			return fail(
				"run_ended",
				"The user deleted this thread.",
				"Stop starting threads.",
			);
		if (project?.repository?.plain && !isGrouped(project.repository))
			return fail(
				"invalid_input",
				"This project is a plain folder with no git, so a new thread would work in the same folder as this one.",
				"Do the work in this thread, or tell the user that Start git on the project gives each thread its own worktree.",
			);
		if (depthBelow(caller) > MAX_DEPTH)
			return fail(
				"limit_reached",
				`This thread is ${MAX_DEPTH} starts below a person's thread, the deepest a thread may start another.`,
				"Do the work here, or report it to `starter` with pl_thread_send.",
			);
		return this.startCaps(this.prisma, callerId, s);
	}

	/** The three caps on a start. Counted again in the start's own transaction, where no other write can land between. */
	private async startCaps(
		db: CapDb,
		callerId: string,
		s: ThreadTreeSettings,
	): Promise<Failure | null> {
		const mine = await db.investigation.count({
			where: { parentId: callerId, ...AGENT_ROLE, status: { in: LIVE } },
		});
		if (mine >= s.children)
			return fail(
				"limit_reached",
				`This thread already has ${mine} running threads it started, the cap.`,
				"Wait for one to finish or cancel one; the cap is Settings → Agent-started threads → At once per starter.",
			);
		const live = await db.investigation.count({
			where: { ...AGENT_STARTED, status: { in: LIVE } },
		});
		if (live >= s.perTree)
			return fail(
				"limit_reached",
				`Agents already have ${live} threads running, the cap.`,
				"Wait for one to finish; the cap is Settings → Agent-started threads → At once in total.",
			);
		return this.turnsToday(db, s.turnsPerDay);
	}

	/** Settings → Agent-started threads → A day: starts and delivered-or-queued messages in 24 hours. */
	private async turnsToday(db: CapDb, limit: number): Promise<Failure | null> {
		const since = new Date(clock.now() - DAY_MS);
		const [starts, messages] = await Promise.all([
			db.investigation.count({
				where: { ...AGENT_STARTED, createdAt: { gte: since } },
			}),
			db.threadMessage.count({
				where: {
					createdAt: { gte: since },
					state: { not: "held" },
					type: { not: NOTICE },
				},
			}),
		]);
		if (starts + messages < limit) return null;
		return fail(
			"limit_reached",
			`Agents have started or messaged ${starts + messages} threads in the last 24 hours, the daily cap.`,
			"Finish with what you have; the cap is Settings → Agent-started threads → A day.",
		);
	}

	/** The new thread's subject: the starter's project or service. */
	private async subjectFor(callerId: string) {
		const row = await this.prisma.investigation.findUniqueOrThrow({
			where: { id: callerId },
			select: {
				repositoryId: true,
				accessLevel: true,
				harness: true,
				model: true,
				effort: true,
				workspace: true,
			},
		});
		const subject = row.repositoryId
			? { kind: "project" as const, repositoryId: row.repositoryId }
			: { kind: "none" as const };
		return { row, subject };
	}

	/** The commit each repo starts at, by the workspace kind; the starter's uncommitted work is never copied. */
	private async pinsFor(
		workspace: string | null,
		kind: WorkspaceKind,
		ref?: string,
	): Promise<Map<string, string> | string | undefined> {
		if (kind === "same_project_fresh") return undefined;
		if (kind === "new_from_ref") return ref;
		return committedHeads(workspace);
	}

	private async startThread(
		callerId: string,
		args: StartArgs,
		actionId: string,
	): Promise<ToolOutcome> {
		const caller = await this.row(callerId);
		if (!caller)
			return fail(
				"run_ended",
				"This thread is gone.",
				"Stop starting threads.",
			);
		// A retried start finds the thread the first attempt made.
		const existing = await this.prisma.investigation.findFirst({
			where: { triggerReason: actionReason(actionId) },
			select: ROW,
		});
		let startedId = existing?.id;
		let queued = false;
		const { row: starter, subject } = await this.subjectFor(callerId);
		const starterLevel =
			(starter.accessLevel as AccessLevel | null) ?? "supervised";
		const asked = args.access ?? starterLevel;
		const access = rank(asked) > rank(starterLevel) ? starterLevel : asked;
		if (!startedId) {
			const pins = await this.pinsFor(
				starter.workspace,
				args.workspace.kind,
				args.workspace.ref,
			);
			// Settings → Models → Delegate wins over the starter's own; the agent's ask wins over both.
			const use = await storedUseDefault(this.prisma, "delegate");
			const agent = args.agent ?? use?.harness ?? starter.harness;
			const model =
				args.model ??
				(use && agent === use.harness ? use.model : undefined) ??
				(agent === starter.harness ? starter.model : undefined);
			const s = await this.settings.get();
			let started: Awaited<ReturnType<ThreadsService["start"]>>;
			try {
				started = await this.threads.start(
					{
						subject,
						text: firstPrompt(caller, args.brief, args.report),
						accessLevel: access,
						...(agent ? { harness: agent as never } : {}),
						...(model ? { model } : {}),
						...((args.effort ?? starter.effort)
							? { effort: args.effort ?? starter.effort }
							: {}),
					},
					{
						parentId: callerId,
						rootId: this.chainOf(caller),
						role: null,
						depth: depthBelow(caller),
						report: args.report ?? "on_end",
						title: args.title,
						actionId,
						origin: {
							kind: "thread",
							id: caller.id,
							name: nameOf(caller).slice(0, 200),
							link: threadLink(caller),
						},
						admit: async (tx) => {
							const refused = await this.startCaps(tx, callerId, s);
							if (refused) throw new StartRefused(refused);
						},
						...(pins
							? {
									at: (r) =>
										typeof pins === "string" ? pins : pins.get(r.url),
								}
							: {}),
					},
				);
			} catch (e) {
				if (e instanceof StartRefused) return e.failure;
				throw e;
			}
			startedId = started.investigationId;
			queued = started.queued;
			const made = (await this.row(startedId)) as Row;
			await this.io.record(callerId, {
				kind: "thread_started",
				childId: startedId,
				role: "thread",
				title: made.title ?? args.title,
				link: threadLink(made),
			});
		}
		const made = (await this.row(startedId)) as Row;
		this.mark(callerId, made);
		return {
			value: {
				status: "started",
				id: startedId,
				link: threadLink(made),
				state: nodeState(made),
				access,
				...(access !== asked
					? {
							note: `Access was clamped to ${access}: a thread never gets more than the one that starts it.`,
						}
					: {}),
				...(args.workspace.kind === "new_from_parent"
					? {
							workspace:
								"A new worktree at your current commit; your uncommitted changes are not in it.",
						}
					: {}),
				...(queued ? { queued: true } : {}),
			},
		};
	}

	// ---------- pl_thread_send ----------

	async send(callerId: string, args: SendArgs): Promise<ToolOutcome> {
		const self = await this.row(callerId);
		if (!self)
			return fail("run_ended", "This thread is gone.", "Stop messaging.");
		const to = await this.resolve(callerId, args.to);
		if (!to && isStarter(args.to)) return NO_STARTER();
		if (!to || to.id === callerId || !(await this.canRead(callerId, to.id)))
			return fail(
				"not_found",
				`No thread "${args.to}" that this thread can read.`,
				"Pass a link from pl_thread_list, or `starter`.",
			);
		const [s, above] = await Promise.all([
			this.settings.get(),
			raisesApp(
				this.prisma,
				{ fromId: callerId, rootId: this.chainOf(self) },
				to.id,
			),
		]);
		// Counted and written in one transaction, so two sends at a cap admit only one.
		const wrote = await this.prisma.$transaction(async (tx) => {
			const seen = await tx.threadMessage.findUnique({
				where: {
					fromId_requestId: { fromId: callerId, requestId: args.requestId },
				},
			});
			if (seen) return { seen };
			if (above) return { refused: ABOVE_APP(to) };
			if (isSettled(to))
				return {
					refused: fail(
						"invalid_input",
						`${threadLink(to)} is settled; a message would stay unread.`,
						"Tell the user instead, or start a new thread.",
					),
				};
			const refused = await this.turnsToday(tx, s.turnsPerDay);
			if (refused) return { refused };
			const pair = await tx.threadMessage.count({
				where: {
					createdAt: { gte: new Date(clock.now() - DAY_MS) },
					type: { notIn: [NOTICE, RESULT] },
					OR: [
						{ fromId: callerId, toId: to.id },
						{ fromId: to.id, toId: callerId },
					],
				},
			});
			const held = pair >= s.pairPerDay;
			const message = await tx.threadMessage.create({
				data: {
					rootId: this.chainOf(self),
					fromId: callerId,
					toId: to.id,
					type: "message",
					text: args.text,
					mode: args.mode,
					requestId: args.requestId,
					...(held ? { state: "held" } : {}),
				},
			});
			return { message, held, pair };
		});
		if ("seen" in wrote) return this.sent(wrote.seen, to);
		if ("refused" in wrote) return wrote.refused;
		const { message, held, pair } = wrote;
		const sentEvent = {
			kind: "thread_message",
			direction: "sent",
			peerId: to.id,
			peerRole: "thread",
			peerTitle: nameOf(to),
			peerLink: threadLink(to),
			type: "message",
			text: args.text,
			mode: args.mode,
			messageId: message.id,
		} as const;
		if (held) {
			await this.io.record(callerId, { ...sentEvent, held: true });
			// Both ends show the cap; the receiver's agent is not woken for it.
			await this.io.record(to.id, {
				kind: "thread_message",
				direction: "received",
				peerId: self.id,
				peerRole: "thread",
				peerTitle: nameOf(self),
				peerLink: threadLink(self),
				type: "message",
				text: args.text,
				mode: args.mode,
				held: true,
			});
			return {
				value: {
					status: "held",
					messageId: message.id,
					link: threadLink(to),
					note: `You and ${threadLink(to)} have sent each other ${pair} messages in 24 hours, the cap. It stays unread and wakes nothing; finish with what you have.`,
				},
			};
		}
		await this.inbox?.arrived(to.id, {
			messageId: message.id,
			source: "thread",
			arrivedAt: message.createdAt,
			from: { id: callerId, name: nameOf(self), link: threadLink(self) },
			text: args.text,
		});
		await this.drain();
		const now = await this.prisma.threadMessage.findUniqueOrThrow({
			where: { id: message.id },
		});
		if (now.state === "held") return ABOVE_APP(to);
		// Recorded once delivery ran, so the sender's card says what happened, not a guess.
		const waits = await this.lineWait(now);
		await this.io.record(callerId, {
			...sentEvent,
			outcome: waits
				? waits.cause === "paused"
					? "waiting"
					: "next_pause"
				: now.state === "queued"
					? isWorkflowTerminal(to.status)
						? "waiting"
						: "next_pause"
					: isWorkflowTerminal(to.status)
						? "reopened"
						: args.mode === "steer"
							? "steered"
							: "next_pause",
		});
		return this.sent(now, to);
	}

	/** What the sender hears: delivered, reopened, or kept unread, and why. */
	private async sent(m: ThreadMessageRow, to: Row): Promise<ToolOutcome> {
		const link = threadLink((await this.row(m.toId)) ?? to);
		const waits = await this.lineWait(m);
		const status =
			m.state === "delivered" && isWorkflowTerminal(to.status) && !waits
				? "reopened"
				: m.state;
		return {
			value: {
				status,
				messageId: m.id,
				link,
				...(m.state === "queued"
					? {
							note: isSettled(to)
								? `${link} is settled: it stays unread until someone reopens it.`
								: isWorkflowTerminal(to.status)
									? `${link} can't reopen now (a usage limit or a stop); it gets this when it next runs.`
									: `${link} gets this at its next pause.`,
						}
					: waits
						? { note: `${link} ${waits.why}` }
						: {}),
			},
		};
	}

	/** Whether this sender may stop the receiver's turn, as `pl_thread_stop` decides it without asking the user. */
	private async mayCutIn(m: ThreadMessageRow): Promise<boolean> {
		if (!(await this.dispatch.usesLine?.())) return true;
		const started = await this.prisma.investigation.count({
			where: { id: m.toId, parentId: m.fromId, ...AGENT_STARTED_ROLE },
		});
		if (started) return true;
		const from = await this.prisma.investigation.findUnique({
			where: { id: m.fromId },
			select: { accessLevel: true },
		});
		return levelOf(from?.accessLevel ?? null) === "full-access";
	}

	/** Why a message still waits in the receiver's line; null when it went, or when the thread has no line. */
	private async lineWait(
		m: ThreadMessageRow,
	): Promise<{ cause: LineWait | "not_allowed"; why: string } | null> {
		if (m.state !== "delivered") return null;
		const cause = await this.dispatch.waitsFor?.(m.id);
		if (!cause) return null;
		if (m.mode !== "steer" || cause === "paused")
			return { cause, why: LINE_WAITS[cause] };
		if (!(await this.mayCutIn(m)))
			return {
				cause: "not_allowed",
				why: "wasn't started by you, so its turn isn't stopped: your message waits in line.",
			};
		// Its turn was stopped for this message, which goes as soon as that turn has ended.
		return cause === "turn" ? null : { cause, why: LINE_WAITS[cause] };
	}

	/** Tick and send both drain; passes run one after another, so no message is sent twice. */
	drain(): Promise<void> {
		const pass = this.draining.then(
			() => this.drainOnce(),
			() => this.drainOnce(),
		);
		this.draining = pass.catch(() => {});
		return pass;
	}

	/** Hands every queued message to its receiver: at a running one's next pause, reopening an idle one. */
	private async drainOnce(): Promise<void> {
		const receivers = (
			await this.prisma.threadMessage.findMany({
				where: { state: "queued" },
				distinct: ["toId"],
				select: { toId: true },
			})
		).map((r) => r.toId);
		if (!receivers.length) return;
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: receivers } },
			select: ROW,
		});
		// A settled thread keeps its messages unread; nothing reopens it.
		const open = rows.filter((r) => !isSettled(r)).map((r) => r.id);
		const running = new Set(
			rows.filter((r) => !isWorkflowTerminal(r.status)).map((r) => r.id),
		);
		const given = [...this.refused].flatMap(([id, n]) =>
			n >= REOPEN_TRIES ? [id] : [],
		);
		await this.deliverNotices(open, running);
		// A result never joins a running turn, which may be answering a person; a stopped starter keeps it.
		await this.deliverResults(
			rows
				.filter(
					(r) =>
						!isSettled(r) &&
						(r.status === "completed" || r.status === "failed"),
				)
				.map((r) => r.id),
			running,
		);
		const queued = await this.prisma.threadMessage.findMany({
			where: {
				state: "queued",
				type: { notIn: [NOTICE, RESULT] },
				OR: [
					{ id: { notIn: [...this.putOff.skip(), ...given] } },
					{ id: { in: given }, toId: { in: [...running] } },
				],
				toId: { in: open },
			},
			orderBy: { createdAt: "asc" },
			take: MESSAGE_BATCH,
		});
		try {
			await this.deliverEach(queued);
		} finally {
			this.putOff.settle(queued.length, MESSAGE_BATCH);
		}
	}

	private async deliverEach(queued: ThreadMessageRow[]): Promise<void> {
		// A receiver that refused a reopen refuses it for every message this pass, so it is asked once.
		const refused = new Set<string>();
		for (const m of queued) {
			if (refused.has(m.toId)) {
				this.putOff.defer(m.id);
				this.refuse(m.id);
				continue;
			}
			try {
				if ((await this.deliverMessage(m)) === "refused") refused.add(m.toId);
			} catch (e) {
				// One failing delivery is put off and logged; the rest of the pass goes on.
				logger.warn(
					`Could not deliver message ${m.id} to ${m.toId}: ${(e as Error).message}`,
				);
				this.putOff.defer(m.id);
				this.refuse(m.id);
			}
		}
	}

	/**
	 * A turn takes a message before its agent reads it; one that ended first records it not
	 * delivered. It is queued again, and reopens the receiver unless the user stopped that turn.
	 */
	private async takeBack(
		threadId: string,
		events: CanonicalEvent[],
	): Promise<void> {
		const ids = new Set<string>();
		for (const e of events) {
			if (e.kind !== "operator_message") continue;
			for (const id of [e.messageId, ...(e.delivers ?? [])]) {
				if (!id) continue;
				if (e.delivered) {
					ids.delete(id);
					this.unread.delete(id);
				} else ids.add(id);
			}
		}
		if (!ids.size) return;
		const rows = await this.prisma.threadMessage.findMany({
			where: {
				id: { in: [...ids] },
				toId: threadId,
				state: "delivered",
				// A notice has no try limit, so a starter that keeps failing would be woken for it forever.
				type: { not: NOTICE },
			},
			select: { id: true },
		});
		if (!rows.length) return;
		const receiver = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: { status: true, stopRequestedAt: true },
		});
		const stopped =
			receiver?.status === "cancelled" || !!receiver?.stopRequestedAt;
		for (const { id } of rows) {
			const tries = (this.unread.get(id) ?? 0) + 1;
			this.unread.set(id, tries);
			if (stopped || tries >= UNREAD_TRIES) this.refused.set(id, REOPEN_TRIES);
		}
		await this.prisma.threadMessage.updateMany({
			where: { id: { in: rows.map((r) => r.id) }, state: "delivered" },
			data: { state: "queued" },
		});
	}

	private async deliverMessage(m: ThreadMessageRow): Promise<"refused" | void> {
		const said = await treeMessageText(this.prisma, m);
		// A limit's resume may have carried it since this pass read it.
		const fresh = await this.prisma.threadMessage.findUnique({
			where: { id: m.id },
			select: { state: true },
		});
		if (fresh?.state !== "queued") return;
		// The receiver may have been raised since it was sent. Held for good: a try each pass would wait forever.
		if (await raisesApp(this.prisma, m, m.toId)) {
			await this.prisma.threadMessage.updateMany({
				where: { id: m.id, state: "queued" },
				data: { state: "held" },
			});
			await this.inbox?.failed(m.toId, m.id, { cause: "above_limit" });
			return;
		}
		const got = await this.io.deliver(m.toId, said, {
			steer: m.mode === "steer" && (await this.mayCutIn(m)),
			reopen: true,
			messageId: m.id,
		});
		if (got.state !== "delivered") {
			this.putOff.defer(m.id);
			// A busy or starting receiver refused nothing: the message waits for it however long that takes.
			if (got.state === "later" && got.refused) this.refuse(m.id);
			return got.state === "later" && got.refused ? "refused" : undefined;
		}
		this.refused.delete(m.id);
		await this.prisma.threadMessage.updateMany({
			where: { id: m.id, state: "queued" },
			data: { state: "delivered", deliveredAt: clock.date() },
		});
		await this.received(m, got.messageId);
	}

	/** The receiver's own record of a message from another thread. */
	private async received(
		m: ThreadMessageRow,
		messageId: string,
	): Promise<void> {
		// Delivered again after a turn left it unread: the receiver's record of its arrival stands.
		if (m.deliveredAt) return;
		const from = await this.row(m.fromId);
		if (!from) return;
		await this.io.record(m.toId, {
			kind: "thread_message",
			direction: "received",
			peerId: from.id,
			peerRole: "thread",
			peerTitle: nameOf(from),
			peerLink: threadLink(from),
			type: m.type === RESULT ? RESULT : "message",
			text: m.text,
			mode: m.mode as ThreadMessageMode,
			messageId,
		});
	}

	/** Both threads' transcripts say what the user did to a message that still waited. */
	private async messageChanged(
		item: QueueItem,
		change: ThreadMessageChange,
	): Promise<void> {
		const m = await this.prisma.threadMessage.findUnique({
			where: { id: item.id },
			select: { fromId: true, type: true },
		});
		const from = m && (await this.row(m.fromId));
		const to = await this.row(item.investigationId);
		if (!from || !to) return;
		const said = {
			kind: "thread_message_changed",
			messageId: item.id,
			change,
			...(change === "edited" ? { text: item.text } : {}),
		} as const;
		const ends: [Row, Row][] = [[to, from]];
		// PrismaLens writes a closing message for its thread, whose agent never sent one.
		if (m.type === "message") ends.push([from, to]);
		for (const [{ id }, peer] of ends)
			await this.io.record(id, {
				...said,
				peerId: peer.id,
				peerTitle: nameOf(peer),
				peerLink: threadLink(peer),
			});
	}

	/** What the user changed in the messages this thread sent since its agent was last told. */
	private async changedLine(sender: string): Promise<PromptNote | null> {
		const last = await this.prisma.turnInput.aggregate({
			where: { investigationId: sender },
			_max: { seq: true },
		});
		const after = this.changesTold.get(sender) ?? last._max.seq ?? -1;
		this.changesTold.set(sender, after);
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				investigationId: sender,
				seq: { gt: after },
				branchId: TREE_BRANCH,
				event: { contains: '"kind":"thread_message_changed"' },
			},
			orderBy: { seq: "asc" },
			select: { seq: true, event: true },
		});
		const seq = rows.at(-1)?.seq;
		if (seq === undefined) return null;
		const events = rows.map((r) => JSON.parse(r.event) as MessageChangedEvent);
		// The transcript also says what changed in the messages others sent this thread.
		const own = await this.prisma.threadMessage.findMany({
			where: { id: { in: events.map((e) => e.messageId) }, fromId: sender },
			select: { id: true },
		});
		const sent = new Set(own.map((m) => m.id));
		const lines = changedLines(events.filter((e) => sent.has(e.messageId)));
		return lines.length
			? {
					text: lines.join("\n"),
					told: () => this.changesTold.set(sender, seq),
				}
			: null;
	}

	// ---------- stop notices and the live status line (amendment 2026-11-13) ----------

	/** Each started thread that stopped without finishing queues one notice line for its starter. */
	private async sweepStops(): Promise<void> {
		const since = this.stoppedTo;
		const now = clock.date();
		const ended = await this.prisma.investigation.findMany({
			where: {
				...AGENT_STARTED,
				status: { in: ["failed", "cancelled"] },
				completedAt: { gte: new Date(since.getTime() - 60_000) },
			},
			select: ROW,
		});
		for (const r of ended) {
			const reason = stopReasonOf(r);
			if (!reason || !r.parentId) continue;
			// Its own stop already told it.
			if (stopperOf(r, reason)?.id === r.parentId) continue;
			const line = noticeLine(r, reason);
			await this.prisma.threadMessage
				.create({
					data: {
						rootId: this.chainOf(r),
						fromId: r.id,
						toId: r.parentId,
						type: NOTICE,
						text: line,
						stoppedBy: r.stoppedBy,
						requestId: noticeKey(reason, r.completedAt ?? r.updatedAt),
					},
				})
				.catch((e) => {
					// A starter deleted since the read above has no one to tell (P2003).
					if (!isDuplicate(e) && !isForeignKeyViolation(e)) throw e;
				});
		}
		this.stoppedTo = now;
	}

	/** `starter` heard of these threads by its own wait, so no stop notice or status line repeats them. */
	async told(starter: string, ids: readonly string[]): Promise<void> {
		const started = await this.prisma.investigation.findMany({
			where: { id: { in: [...ids] }, parentId: starter, ...AGENT_ROLE },
			select: ROW,
		});
		for (const r of started) {
			this.mark(starter, r);
			const reason = stopReasonOf(r);
			if (!reason) continue;
			const requestId = noticeKey(reason, r.completedAt ?? r.updatedAt);
			const heard = { state: "delivered", deliveredAt: clock.date() };
			// Written as delivered when it is not there yet: the stop sweep then finds it done.
			await this.prisma.threadMessage.upsert({
				where: { fromId_requestId: { fromId: r.id, requestId } },
				create: {
					rootId: this.chainOf(r),
					fromId: r.id,
					toId: starter,
					type: NOTICE,
					text: noticeLine(r, reason),
					requestId,
					...heard,
				},
				update: heard,
			});
		}
	}

	/**
	 * Each started thread that finished a turn queues its closing message for its starter. The
	 * ended row itself is what is due, so a restart between the end and this pass loses nothing.
	 */
	private async sweepResults(): Promise<void> {
		const ended = await this.prisma.investigation.findMany({
			where: {
				...AGENT_STARTED,
				status: "completed",
				report: "on_end",
				reportedAt: null,
				deleteAt: null,
				completedAt: { not: null },
			},
			orderBy: { completedAt: "asc" },
			take: MESSAGE_BATCH,
			select: ROW,
		});
		for (const r of ended) {
			const { parentId, completedAt } = r;
			if (!parentId || !completedAt) continue;
			const due = !(await this.toldAlready(r.id, parentId));
			const text = due
				? resultText(await this.closingMessage(r.id), threadLink(r))
				: "";
			await this.prisma
				.$transaction(async (tx) => {
					const { count } = await tx.investigation.updateMany({
						where: { id: r.id, status: "completed", completedAt },
						// The row's own updatedAt orders the list (#1020).
						data: { reportedAt: clock.date(), updatedAt: r.updatedAt },
					});
					// Reopened since the read: its next end reports.
					if (!count || !due) return;
					if (!(await tx.investigation.count({ where: { id: parentId } })))
						return;
					await tx.threadMessage.create({
						data: {
							rootId: this.chainOf(r),
							fromId: r.id,
							toId: parentId,
							type: RESULT,
							text,
							requestId: resultKey(completedAt),
						},
					});
				})
				.catch((e) => {
					if (!isDuplicate(e) && !isForeignKeyViolation(e)) throw e;
				});
		}
	}

	/** Its starter already has this turn's news: the thread messaged it, or a person asked for the turn. */
	private async toldAlready(id: string, starterId: string): Promise<boolean> {
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { payload: true, claimedAt: true, createdAt: true },
		});
		if (!job) return false;
		const resume = safeParseJsonObject(job.payload)?.resume as
			| { origin?: { kind?: string } }
			| undefined;
		if (resume?.origin?.kind === "person") return true;
		return !!(await this.prisma.threadMessage.findFirst({
			where: {
				fromId: id,
				toId: starterId,
				type: "message",
				createdAt: { gte: job.claimedAt ?? job.createdAt },
			},
			select: { id: true },
		}));
	}

	/** The agent's last words in the thread, or null when its last turn said nothing. */
	private async closingMessage(id: string): Promise<string | null> {
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				investigationId: id,
				branchId: "run",
				foldedBy: null,
				OR: [
					{ event: { contains: '"kind":"agent_step"' } },
					{ event: { contains: '"kind":"operator_message"' } },
				],
			},
			orderBy: { seq: "desc" },
			take: CLOSING_ROWS,
			select: { event: true },
		});
		const said = rows
			.map((e) => safeParseJsonObject(e.event))
			// A sub-agent's steps carry a path, and a tool call has no words of its own.
			.find(
				(e) =>
					(!Array.isArray(e?.path) || !e.path.length) &&
					((e?.kind === "operator_message" && !e.midTurn) ||
						(typeof e?.text === "string" && !!e.text.trim())),
			);
		return said?.kind === "agent_step" && typeof said.text === "string"
			? said.text
			: null;
	}

	/** Every result queued for an idle starter, as one message and one turn. */
	private async deliverResults(
		idle: string[],
		running: ReadonlySet<string>,
	): Promise<void> {
		// A starter that runs again may be reopened for what it refused before.
		if (this.refused.size && running.size)
			for (const { id } of await this.prisma.threadMessage.findMany({
				where: { state: "queued", type: RESULT, toId: { in: [...running] } },
				select: { id: true },
			}))
				this.refused.delete(id);
		const queued = await this.prisma.threadMessage.findMany({
			where: { state: "queued", type: RESULT, toId: { in: idle } },
			orderBy: { createdAt: "asc" },
			take: MESSAGE_BATCH,
		});
		if (!queued.length) return;
		// Past the day's cap on turns nobody sent, results wait for the next turn a person starts.
		const { turnsPerDay } = await this.settings.get();
		if (await this.turnsToday(this.prisma, turnsPerDay)) return;
		const byStarter = new Map<string, ThreadMessageRow[]>();
		for (const m of queued)
			if ((this.refused.get(m.id) ?? 0) < REOPEN_TRIES)
				byStarter.set(m.toId, [...(byStarter.get(m.toId) ?? []), m]);
		for (const [starter, list] of byStarter) {
			try {
				const said = await Promise.all(
					list.map((m) => treeMessageText(this.prisma, m)),
				);
				const got = await this.io.deliver(starter, resultsMessage(said), {
					reopen: true,
					messageId: list[0]?.id as string,
					delivers: list.map((m) => m.id),
				});
				if (got.state !== "delivered") {
					if (got.state === "later" && got.refused)
						for (const m of list) this.refuse(m.id);
					continue;
				}
				await this.prisma.threadMessage.updateMany({
					where: { id: { in: list.map((m) => m.id) }, state: "queued" },
					data: { state: "delivered", deliveredAt: clock.date() },
				});
				for (const m of list) await this.received(m, got.messageId);
			} catch (e) {
				for (const m of list) this.refuse(m.id);
				logger.warn(
					`Could not deliver results to ${starter}: ${(e as Error).message}`,
				);
			}
		}
	}

	/**
	 * One notice per starter for every stop queued for it: at a running starter's next pause;
	 * an idle one is woken only for a crash, error, provider failure or interruption, once a minute.
	 */
	private async deliverNotices(open: string[], running: Set<string>) {
		const notices = await this.prisma.threadMessage.findMany({
			where: { state: "queued", type: NOTICE, toId: { in: open } },
			orderBy: { createdAt: "asc" },
			take: MESSAGE_BATCH,
		});
		const byStarter = new Map<string, ThreadMessageRow[]>();
		for (const n of notices)
			byStarter.set(n.toId, [...(byStarter.get(n.toId) ?? []), n]);
		for (const [starter, list] of byStarter) {
			const live = running.has(starter);
			const wake =
				!live &&
				list.some((n) => noticeWakes(n.requestId)) &&
				clock.now() - (this.woken.get(starter) ?? 0) >= WAKE_GAP_MS;
			if (!live && !wake) continue;
			const status = await this.statusLine(starter);
			const text = [noticeText(list.map((n) => n.text)), status]
				.filter(Boolean)
				.join("\n");
			try {
				const got = await this.io.deliver(starter, fromSystem(text), {
					reopen: wake,
					messageId: list[0]?.id as string,
				});
				if (wake) this.woken.set(starter, clock.now());
				if (got.state !== "delivered") continue;
				await this.prisma.threadMessage.updateMany({
					where: { id: { in: list.map((n) => n.id) }, state: "queued" },
					data: { state: "delivered", deliveredAt: clock.date() },
				});
				const stops: {
					threadId: string;
					title: string | null;
					link: string;
					reason: ThreadStopReason;
					stoppedBy?: StoppedBy;
				}[] = [];
				for (const n of list) {
					const reason = noticeReason(n.requestId);
					const from = await this.row(n.fromId);
					if (!reason || !from) continue;
					const stoppedBy = stopperOf(n, reason);
					stops.push({
						threadId: from.id,
						title: from.title,
						link: threadLink(from),
						reason,
						...(stoppedBy ? { stoppedBy } : {}),
					});
				}
				if (stops.length)
					await this.io.record(starter, { kind: "threads_stopped", stops });
			} catch (e) {
				logger.warn(
					`Could not deliver a stop notice to ${starter}: ${(e as Error).message}`,
				);
			}
		}
	}

	/** A started thread's live state in one word, as the status line says it. */
	private stateWord(r: Row): string {
		if (r.status === "pending") return "queued";
		if (!isWorkflowTerminal(r.status))
			return r.awaitingApprovalAt ? "waiting for the user" : "working";
		const reason = stopReasonOf(r);
		return reason ? `stopped: ${stopHow(r, reason, r.parentId)}` : "done";
	}

	private mark(starter: string, r: Row): void {
		const map = this.seen.get(starter) ?? new Map<string, string>();
		map.set(r.id, this.stateWord(r));
		this.seen.set(starter, map);
	}

	/**
	 * One line on each thread this one started whose state changed since it last read one,
	 * or null: it rides every `pl_thread_*` result and the next prompt, so no claim goes stale.
	 */
	async statusLine(starter: string): Promise<string | null> {
		const started = await this.prisma.investigation.findMany({
			where: { parentId: starter, ...AGENT_ROLE },
			orderBy: { createdAt: "asc" },
			select: ROW,
		});
		if (!started.length) return null;
		const map = this.seen.get(starter) ?? new Map<string, string>();
		const changed = started.filter((r) => map.get(r.id) !== this.stateWord(r));
		if (!changed.length) return null;
		for (const r of changed) this.mark(starter, r);
		return `Threads you started, changed: ${changed
			.map(
				(r) =>
					`${r.title?.trim() || "a thread"} (${threadLink(r)}) ${this.stateWord(r)}`,
			)
			.join("; ")}.`;
	}

	private refuse(id: string): void {
		this.refused.set(id, (this.refused.get(id) ?? 0) + 1);
	}

	/** An allowance ends when its chain settles: nothing in it runs. */
	private async settleAllowances(): Promise<void> {
		const all = await this.prisma.treeAllowance.findMany();
		for (const a of all) {
			const live = await this.prisma.investigation.count({
				where: {
					OR: [{ id: a.rootId }, { rootId: a.rootId }],
					status: { in: LIVE },
				},
			});
			if (!live)
				await this.prisma.treeAllowance.deleteMany({
					where: { rootId: a.rootId },
				});
		}
	}

	/** A stopped caller's actions wait on nobody. */
	private async sweepCancelled(): Promise<void> {
		const open = await this.prisma.pendingAction.findMany({
			where: { state: "pending" },
			select: { callerId: true },
			distinct: ["callerId"],
		});
		if (!open.length) return;
		const cancelled = await this.prisma.investigation.findMany({
			where: { id: { in: open.map((o) => o.callerId) }, ...STOPPED_CALLER },
			select: { id: true },
		});
		for (const c of cancelled) await this.actions.cancelFor(c.id);
	}

	/** Ends the allowance of the chain this thread is in; false when the thread is gone. */
	async revokeAllowance(id: string): Promise<boolean> {
		const row = await this.row(id);
		if (!row) return false;
		await this.prisma.treeAllowance.deleteMany({
			where: { rootId: this.chainOf(row) },
		});
		return true;
	}
}

/** The started thread's only context: who started it, then the brief. */
export function firstPrompt(
	starter: { id: string; title: string | null } & Parameters<
		typeof threadLink
	>[0],
	brief: string,
	report: StartArgs["report"] = "on_end",
): string {
	return [
		startedByLine(nameOf(starter), threadLink(starter), report === "on_end"),
		"",
		brief,
	].join("\n");
}
