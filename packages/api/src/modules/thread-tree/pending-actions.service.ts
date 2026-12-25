// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
	AccessLevelSchema,
	type AskAction,
	type AskAnswer,
	type AskPermission,
	askActionDoing,
	LIVE_WORKFLOW_STATUSES,
	plTool,
	plToolName,
} from "@prismalens/contracts";
import type { PendingAction, Prisma } from "@prismalens/database";
import {
	type LevelVerdict,
	levelVerdict,
	type ReviewedAction,
	type ThreadFolder,
} from "@prismalens/engine";
import {
	type Failure,
	fail,
	isFailure,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import {
	ASKS_PORT,
	AskConflict,
	type AsksPort,
	type ClosedAsk,
} from "../asks/asks.contract.js";
import type { AskUserCall, LevelArgs } from "../gateway/gateway.service.js";
import { withShared } from "../threads/thread-gate.js";
import { PutOff } from "./put-off.js";
import { type Delivery, isDuplicate, TreeIo } from "./tree-io.service.js";
import { TreeSettings } from "./tree-settings.service.js";

/** What one `act` tool does once allowed; `check` runs at the call and again at approval. */
export interface ActExecutor {
	/** The running turn's permission level decides, never the start setting or a chain's allowance. */
	byLevel?: true;
	/** With `byLevel`: what the call does, for Auto's rules; without it Auto asks. */
	action?(args: unknown): { action: ReviewedAction; folder: ThreadFolder };
	/** A refusal now: a cap, the setting, the caller's tree. */
	check(callerId: string, args: unknown): Promise<Failure | null>;
	/** Idempotent on `actionId`: a retry finds what the first attempt did. */
	run(callerId: string, args: unknown, actionId: string): Promise<ToolOutcome>;
	/** The action already took effect: a run resumed after a crash skips `check`, which its own effect would fail. */
	already?(callerId: string, args: unknown, actionId: string): Promise<boolean>;
	/** The card: what the user approves. */
	describe(args: unknown): {
		title: string;
		detail?: string;
		action?: AskAction;
	};
	/** It takes the thread's gate itself, exclusively: held shared around it, it would refuse. */
	takesGate?: boolean;
	/** One line for the agent once the action ran. */
	done(args: unknown, value: unknown): string;
}

export interface GateCall {
	callerId: string;
	rootId: string;
	tool: string;
	args: unknown;
	requestId: string;
}

const ENDED = ["done", "failed", "denied", "expired", "cancelled"] as const;
/** Outcomes worth reopening an ended caller for: the action ran, or the user decided. */
const REOPENS = ["done", "failed", "denied"] as const;
/** A thread the user stopped: the whole run, the turn it is still ending, or its newest turn. */
export const STOPPED_CALLER = {
	OR: [
		{ status: "cancelled" },
		{ stopRequestedAt: { not: null } },
		{
			status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
			lastTurnOutcome: "stopped",
		},
	],
} satisfies Prisma.InvestigationWhereInput;
/** Refused reopens of an ended caller before its outcome waits for the caller's next run. */
const REOPEN_TRIES = 30;
/** Outcomes one pass reads for running callers. */
const OUTCOME_BATCH = 50;
const SETTING_NEXT =
	"Tell the user; they can change Settings → Agent → Agents may start threads.";

/**
 * Starts share one lane: the "at once in total" cap counts every chain, so two chains'
 * starts must not both pass it (#1101 cat 10). Other tools queue per start chain.
 */
const laneOf = (tool: string, chain: string) =>
	tool === "pl_thread_start" ? "pl_thread_start" : chain;

/** The thread's level decided to ask: one answer allows one call, whatever else the thread may do. */
const followsLevel = (tool: string) => plTool(tool)?.rule === "level";

const ALLOW_ONCE = {
	optionId: "allow",
	name: "Allow once",
	kind: "allow_once",
} as const;
const DENY = { optionId: "deny", name: "Deny", kind: "reject_once" } as const;

/** What a call asks for, whatever key it carries. */
const sameCall = ({ requestId: _, ...input }: Record<string, unknown>) =>
	JSON.stringify(input);

const logger = new Logger({ context: "PendingActions" });

export const requestIdConflict = (requestId: string) =>
	fail(
		"request_id_conflict",
		`requestId "${requestId}" was already used for another call.`,
		"Use a new requestId for a new call.",
	);

/**
 * PrismaLens's own approval for `act` tools (#1024 spec F, decision 1). The call returns at
 * once; the row is durable, so execution and delivery survive a restart. An approval
 * still waiting closes on restart and the row expires (#1365).
 */
@Injectable()
export class PendingActionsService {
	private readonly executors = new Map<string, ActExecutor>();
	private readonly listening = new Map<string, () => void>();
	/** One check-then-run at a time per lane (`laneOf`), so concurrent calls cannot both pass a cap. */
	private readonly lanes = new Map<string, Promise<unknown>>();
	private readonly reopenTries = new Map<string, number>();
	private delivering: Promise<void> = Promise.resolve();
	private readonly putOff = new PutOff();
	/** Outcomes whose caller would not reopen; they go out when it next runs. */
	private readonly gaveUp = new Set<string>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly settings: TreeSettings,
		private readonly io: TreeIo,
		@Optional() @Inject(ASKS_PORT) private readonly asks?: AsksPort,
	) {}

	register(tool: string, executor: ActExecutor): void {
		this.executors.set(tool, executor);
	}

	/** Runs an `act` call now, or opens the host's card and answers `pending_approval`. */
	async gate(call: GateCall): Promise<ToolOutcome> {
		const executor = this.executors.get(plToolName(call.tool));
		if (!executor)
			return fail(
				"internal",
				`${call.tool} is not wired.`,
				"Continue without it.",
			);
		const seen = await this.byRequest(call.callerId, call.requestId);
		if (seen) return this.answerFor(seen);
		const verdict = executor.byLevel
			? await this.verdictOfLevel(call, executor)
			: (await this.settings.get()).agentsStartThreads === "allow" ||
					(await this.allowanceOn(call.rootId))
				? "allow"
				: "ask";
		if (verdict === "refuse")
			return fail(
				"disabled",
				"Nobody is there to approve this, so it was not done.",
				"Say in your answer what you would have done.",
			);
		if (verdict === "allow")
			return this.serial(laneOf(call.tool, call.rootId), () =>
				this.runNow(call, executor),
			);
		const refused = await executor.check(call.callerId, call.args);
		if (refused) return refused;
		if (!this.asks)
			return fail(
				"disabled",
				"Approvals cannot open in this PrismaLens, so nothing that needs one can run.",
				SETTING_NEXT,
			);
		return this.openCard(call, executor, this.asks, {
			input: JSON.stringify(call.args).slice(0, 4000),
			options: [
				ALLOW_ONCE,
				...(executor.byLevel
					? []
					: [
							{
								optionId: "allow_tree",
								name: "Allow for threads started from here",
								kind: "allow_always" as const,
							},
						]),
				DENY,
			],
		});
	}

	/**
	 * Opens the card for a call the thread's level asks about. The same call made again while it
	 * waits gets the same card; one that now means something else, a newer commit, replaces it.
	 */
	ask(call: AskUserCall & { rootId: string }): Promise<ToolOutcome> {
		const { requestId } = call.args.input;
		return this.serial(`ask:${call.runId}`, async () => {
			if (typeof requestId === "string") {
				const seen = await this.answered(
					call.runId,
					call.tool,
					requestId,
					call.args.input,
				);
				if (seen) return seen;
			}
			const executor = this.executors.get(plToolName(call.tool));
			if (!executor || !this.asks)
				return fail(
					"disabled",
					"Approvals cannot open in this PrismaLens, so nothing that needs one can run.",
					"Continue without it.",
				);
			const waiting = await this.prisma.pendingAction.findMany({
				where: { callerId: call.runId, tool: call.tool, state: "pending" },
			});
			for (const row of waiting) {
				const was = JSON.parse(row.args) as LevelArgs;
				if (sameCall(was.input) !== sameCall(call.args.input)) continue;
				// The pins decide: a fact on the card, such as a check that ended, asks nothing new.
				// A row with no ask never got its card, so nobody could answer it.
				if (
					row.askId &&
					JSON.stringify(was.asked.pins) ===
						JSON.stringify(call.args.asked.pins)
				)
					return this.answerFor(row);
				await this.withdraw(row);
			}
			return this.openCard(
				{
					callerId: call.runId,
					rootId: call.rootId,
					tool: call.tool,
					args: call.args,
					requestId: typeof requestId === "string" ? requestId : randomUUID(),
				},
				executor,
				this.asks,
				{
					why: call.why,
					input: JSON.stringify(call.args.input).slice(0, 4000),
					options: [ALLOW_ONCE, DENY],
				},
			);
		});
	}

	private async openCard(
		call: GateCall,
		executor: ActExecutor,
		asks: AsksPort,
		permission: Pick<AskPermission, "why" | "input" | "options">,
	): Promise<ToolOutcome> {
		const created = await this.createRow(call, "pending");
		if (!("id" in created)) return created.answer;
		const row = created;
		const card = executor.describe(call.args);
		const askId = await asks
			.open(call.callerId, {
				kind: "permission",
				requiresHost: !followsLevel(call.tool),
				source: { kind: "tool", tool: call.tool, requestId: call.requestId },
				title: card.title,
				detail: card.detail,
				permission: {
					toolKind: "act",
					...permission,
					...(card.action ? { action: card.action } : {}),
				},
			})
			.catch(async (e: unknown) => {
				if (e instanceof AskConflict) return null;
				// No card opened, so the same call made again must open one.
				await this.prisma.pendingAction.deleteMany({
					where: { id: row.id, state: "pending" },
				});
				throw e;
			});
		if (!askId) {
			// The asks seat refuses only a thread that no longer exists.
			await this.prisma.pendingAction.update({
				where: { id: row.id },
				data: {
					state: "expired",
					decidedAt: clock.date(),
					deliveredAt: clock.date(),
				},
			});
			return fail(
				"run_ended",
				"This thread no longer exists, so no approval card can open.",
				"Stop; nothing more can be done here.",
			);
		}
		await this.prisma.pendingAction.update({
			where: { id: row.id },
			data: { askId },
		});
		this.listen(askId);
		return this.answerFor({ ...row, askId });
	}

	/** What the caller's turn may do unasked at its level; Auto asks for what its rules cannot read. */
	private async verdictOfLevel(
		call: GateCall,
		executor: ActExecutor,
	): Promise<LevelVerdict["verdict"]> {
		const [thread, job] = await Promise.all([
			this.prisma.investigation.findUnique({
				where: { id: call.callerId },
				select: { accessLevel: true },
			}),
			this.prisma.job.findUnique({
				where: { investigationId: call.callerId },
				select: { payload: true },
			}),
		]);
		const turn = safeParseJsonObject(job?.payload ?? null);
		const level = AccessLevelSchema.safeParse(
			turn?.accessLevel ?? thread?.accessLevel,
		).data;
		const read = executor.action?.(call.args);
		return levelVerdict(
			{
				level: level ?? "supervised",
				reviewer: read ? { by: "rules", folder: read.folder } : null,
				unattended: turn?.unattended === true,
				waitForAsks: turn?.waitForAsks === true,
			},
			read?.action ?? { kind: "other", title: call.tool },
		).verdict;
	}

	/** Runs `work` after every earlier one queued for `key`. */
	private serial<T>(key: string, work: () => Promise<T>): Promise<T> {
		const before = this.lanes.get(key) ?? Promise.resolve();
		const next = before.then(work, work);
		const tail = next.catch(() => {});
		this.lanes.set(key, tail);
		void tail.then(() => {
			if (this.lanes.get(key) === tail) this.lanes.delete(key);
		});
		return next;
	}

	/** Writes the call's row; a racing retry with the same key gets the first row's answer. */
	private async createRow(
		call: GateCall,
		state: "pending" | "approved",
	): Promise<PendingAction | { answer: ToolOutcome }> {
		try {
			return await this.prisma.pendingAction.create({
				data: {
					callerId: call.callerId,
					rootId: call.rootId,
					tool: call.tool,
					args: JSON.stringify(call.args),
					requestId: call.requestId,
					state,
					...(state === "approved" ? { decidedAt: clock.date() } : {}),
				},
			});
		} catch (e) {
			if (!isDuplicate(e)) throw e;
			const raced = await this.byRequest(call.callerId, call.requestId);
			if (!raced) throw e;
			return { answer: this.answerFor(raced) };
		}
	}

	/** An allowed call, inside its tree's lane: check, record and run, answered in the call itself. */
	private runNow(call: GateCall, executor: ActExecutor): Promise<ToolOutcome> {
		// Held shared on the caller until the action ends: a rewind of it waits or refuses (#1193 R15).
		return withShared(call.callerId, () => this.runNowHeld(call, executor));
	}

	private async runNowHeld(
		call: GateCall,
		executor: ActExecutor,
	): Promise<ToolOutcome> {
		const seen = await this.byRequest(call.callerId, call.requestId);
		if (seen) return this.answerFor(seen);
		const refused = await executor.check(call.callerId, call.args);
		if (refused) return refused;
		const created = await this.createRow(call, "approved");
		if (!("id" in created)) return created.answer;
		const ran = await this.executeNow(created.id);
		await this.prisma.pendingAction.update({
			where: { id: created.id },
			data: { deliveredAt: clock.date() },
		});
		return ran;
	}

	/** What a call answers for a row it already wrote: a retry gets the same thing. */
	private answerFor(row: PendingAction): ToolOutcome {
		const value = row.result ? JSON.parse(row.result) : null;
		switch (row.state) {
			case "done":
				return { value };
			case "failed":
				return value?.failure
					? (value as Failure)
					: fail("internal", row.error ?? "It failed.", "Continue without it.");
			case "denied":
				return fail(
					"disabled",
					`The user denied ${row.tool}${row.error ? `: ${row.error}` : "."}`,
					"Do not ask again for the same thing; continue without it or ask the user what they want.",
				);
			case "expired":
			case "cancelled":
				return fail(
					"disabled",
					`${row.tool} was ${row.state} before the user answered.`,
					"Continue without it.",
				);
			default:
				return {
					value: {
						status: "pending_approval",
						actionId: row.id,
						...(row.askId ? { askId: row.askId } : {}),
						next: "The user approves this on PrismaLens's card. Do not poll and do not call again: the result arrives as a message at your next pause.",
					},
				};
		}
	}

	/** The answer a call already got for this requestId, or null when it is unseen. */
	async recorded(
		callerId: string,
		requestId: string,
	): Promise<ToolOutcome | null> {
		const seen = await this.byRequest(callerId, requestId);
		return seen ? this.answerFor(seen) : null;
	}

	/** {@link recorded} for a tool that asks by level: its key with another call is refused. */
	async answered(
		callerId: string,
		tool: string,
		requestId: string,
		input: unknown,
	): Promise<ToolOutcome | null> {
		const seen = await this.byRequest(callerId, requestId);
		if (!seen) return null;
		const was = (JSON.parse(seen.args) as Partial<LevelArgs>).input;
		return seen.tool === tool && JSON.stringify(was) === JSON.stringify(input)
			? this.answerFor(seen)
			: requestIdConflict(requestId);
	}

	private byRequest(callerId: string, requestId: string) {
		return this.prisma.pendingAction.findUnique({
			where: { callerId_requestId: { callerId, requestId } },
		});
	}

	async allowanceOn(rootId: string): Promise<boolean> {
		return !!(await this.prisma.treeAllowance.findUnique({
			where: { rootId },
		}));
	}

	private listen(askId: string): void {
		if (!this.asks || this.listening.has(askId)) return;
		const off = this.asks.onClosed(askId, (closed) => {
			this.listening.get(askId)?.();
			this.listening.delete(askId);
			void this.closed(closed).catch((e) =>
				logger.warn(`Could not act on a closed ask: ${(e as Error).message}`),
			);
		});
		this.listening.set(askId, off);
	}

	/** The host answered, or the ask lapsed: decide the row, then run it. */
	async closed(closed: ClosedAsk): Promise<void> {
		const row = await this.prisma.pendingAction.findFirst({
			where: { askId: closed.ask.askId },
		});
		if (row?.state !== "pending") return;
		const approved = await withShared(row.callerId, () =>
			this.decide(row, closed),
		);
		if (!approved || !followsLevel(row.tool)) return;
		await this.execute(row.id);
		await this.deliverOutcomes();
	}

	private async decide(
		row: PendingAction,
		closed: ClosedAsk,
	): Promise<boolean> {
		const answer: AskAnswer | undefined = closed.answer;
		const approved =
			answer?.kind === "permission" && answer.decision === "approve";
		const next = approved
			? "approved"
			: answer?.kind === "permission"
				? "denied"
				: "expired";
		const { count } = await this.prisma.pendingAction.updateMany({
			where: { id: row.id, state: "pending" },
			data: {
				state: next,
				decidedAt: clock.date(),
				...(next === "denied" && answer?.kind === "permission" && answer.reason
					? { error: answer.reason }
					: {}),
			},
		});
		if (!count) return false;
		const byLevel = followsLevel(row.tool);
		const ownLevel = this.executors.get(plToolName(row.tool))?.byLevel;
		if (
			approved &&
			!byLevel &&
			!ownLevel &&
			answer?.kind === "permission" &&
			answer.scope === "tree"
		)
			await this.prisma.treeAllowance.upsert({
				where: { rootId: row.rootId },
				create: { rootId: row.rootId, grantedBy: "host" },
				update: {},
			});
		if (approved && byLevel) return true;
		if (approved) await this.execute(row.id);
		await this.deliverOutcomes();
		return approved;
	}

	/**
	 * Runs an approved row once: `check` again against current state, then the executor,
	 * which is idempotent on the row id, so a crash between the two never doubles it.
	 */
	async execute(id: string): Promise<ToolOutcome> {
		const row = await this.prisma.pendingAction.findUnique({ where: { id } });
		if (!row)
			return fail("not_found", "No such action.", "Continue without it.");
		return this.serial(laneOf(row.tool, row.rootId), () =>
			this.executors.get(plToolName(row.tool))?.takesGate
				? this.executeNow(id)
				: withShared(row.callerId, () => this.executeNow(id)),
		);
	}

	private async executeNow(id: string): Promise<ToolOutcome> {
		const row = await this.prisma.pendingAction.findUnique({ where: { id } });
		if (!row)
			return fail("not_found", "No such action.", "Continue without it.");
		if (row.state !== "approved" && row.state !== "executing")
			return this.answerFor(row);
		// A person's Stop ends what they allowed before it; an ordinary end of the turn does not.
		if (followsLevel(row.tool) && (await this.stopped(row.callerId))) {
			const { count } = await this.prisma.pendingAction.updateMany({
				where: { id, state: row.state },
				data: { state: "cancelled", deliveredAt: clock.date() },
			});
			if (count) return this.answerFor({ ...row, state: "cancelled" });
		}
		const resumed = row.state === "executing";
		const claimed = await this.prisma.pendingAction.updateMany({
			where: { id, state: "approved" },
			data: { state: "executing" },
		});
		// Only the runner that claimed it, or boot resuming it, goes on.
		if (!resumed && !claimed.count)
			return this.answerFor(
				await this.prisma.pendingAction.findUniqueOrThrow({ where: { id } }),
			);
		const executor = this.executors.get(plToolName(row.tool));
		const args: unknown = JSON.parse(row.args);
		let outcome: ToolOutcome;
		if (!executor)
			outcome = fail(
				"internal",
				`${row.tool} is not wired.`,
				"Continue without it.",
			);
		else {
			try {
				const tookEffect =
					resumed &&
					(await executor.already?.(row.callerId, args, row.id)) === true;
				outcome =
					(tookEffect ? null : await executor.check(row.callerId, args)) ??
					(await executor.run(row.callerId, args, row.id));
			} catch (e) {
				logger.warn(`${row.tool} failed: ${(e as Error).message}`);
				outcome = fail(
					"internal",
					`${row.tool} failed inside PrismaLens.`,
					"Do not retry this call; continue without it.",
				);
			}
		}
		await this.prisma.pendingAction.updateMany({
			where: { id, state: "executing" },
			data: isFailure(outcome)
				? {
						state: "failed",
						result: JSON.stringify(outcome),
						error: outcome.failure.message,
						executedAt: clock.date(),
					}
				: {
						state: "done",
						result: JSON.stringify(outcome.value),
						executedAt: clock.date(),
					},
		});
		return outcome;
	}

	private async stopped(callerId: string): Promise<boolean> {
		return !!(await this.prisma.investigation.count({
			where: { id: callerId, ...STOPPED_CALLER },
		}));
	}

	/** Cancels a cancelled caller's open actions; a late answer then finds nothing to do. */
	async cancelFor(callerId: string): Promise<void> {
		const open = await this.prisma.pendingAction.findMany({
			where: { callerId, state: "pending" },
		});
		for (const row of open) await this.withdraw(row);
	}

	/** Ends an open action unanswered; one the user has just decided goes on. */
	private async withdraw(row: PendingAction): Promise<void> {
		const { count } = await this.prisma.pendingAction.updateMany({
			where: { id: row.id, state: "pending" },
			data: {
				state: "cancelled",
				decidedAt: clock.date(),
				deliveredAt: clock.date(),
			},
		});
		if (!count || !row.askId) return;
		this.listening.get(row.askId)?.();
		this.listening.delete(row.askId);
		// The card goes too; a late answer then gets the asks seat's conflict.
		await this.asks?.close(row.askId, "stopped");
	}

	/**
	 * Tells each caller how its action ended, reopening an ended caller when it must. Tick,
	 * approval and boot all deliver; passes run one after another, so no row is sent twice.
	 */
	deliverOutcomes(): Promise<void> {
		const pass = this.delivering.then(
			() => this.deliverOnce(),
			() => this.deliverOnce(),
		);
		this.delivering = pass.catch(() => {});
		return pass;
	}

	private async deliverOnce(): Promise<void> {
		const waiting = await this.prisma.pendingAction.findMany({
			where: { state: { in: [...ENDED] }, deliveredAt: null },
			distinct: ["callerId"],
			select: { callerId: true },
		});
		if (!waiting.length) return;
		const running = await this.prisma.investigation.findMany({
			where: {
				id: { in: waiting.map((w) => w.callerId) },
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
			select: { id: true },
		});
		// Running callers first, so outcomes that cannot go out now never hold theirs back.
		const ready = await this.prisma.pendingAction.findMany({
			where: {
				state: { in: [...ENDED] },
				deliveredAt: null,
				callerId: { in: running.map((r) => r.id) },
				id: { notIn: this.putOff.skip() },
			},
			orderBy: { createdAt: "asc" },
			take: OUTCOME_BATCH,
		});
		// A caller that has ended takes an outcome only by reopening, and only so many tries of that.
		const reopening = await this.prisma.pendingAction.findMany({
			where: {
				state: { in: [...REOPENS] },
				deliveredAt: null,
				callerId: { notIn: running.map((r) => r.id) },
				id: { notIn: [...this.gaveUp] },
			},
			orderBy: { createdAt: "asc" },
			take: 50,
		});
		try {
			await this.deliverRows([...ready, ...reopening], ready);
		} finally {
			this.putOff.settle(ready.length, OUTCOME_BATCH);
		}
	}

	private async deliverRows(
		rows: PendingAction[],
		ready: PendingAction[],
	): Promise<void> {
		// A caller that refused a reopen refuses it for every outcome this pass, so it is asked once.
		const refused = new Set<string>();
		for (const row of rows) {
			if (refused.has(row.callerId)) {
				if (ready.includes(row)) this.putOff.defer(row.id);
				this.refusedReopen(row.id);
				continue;
			}
			try {
				const got = await this.deliverRow(row, ready);
				if (got.state === "later" && got.refused) refused.add(row.callerId);
			} catch (e) {
				// One failing delivery is put off and logged; the rest of the pass goes on.
				logger.warn(
					`Could not deliver action outcome ${row.id} to ${row.callerId}: ${(e as Error).message}`,
				);
				if (ready.includes(row)) this.putOff.defer(row.id);
				else this.refusedReopen(row.id);
			}
		}
	}

	private async deliverRow(
		row: PendingAction,
		ready: PendingAction[],
	): Promise<Delivery> {
		const reopen = (REOPENS as readonly string[]).includes(row.state);
		const got = await this.io.deliver(
			row.callerId,
			{
				text: this.outcomeText(row),
				origin: {
					kind: "system",
					id: row.requestId,
					name: row.tool,
					...this.about(row),
				},
			},
			{ reopen },
		);
		if (got.state !== "delivered" && ready.includes(row))
			this.putOff.defer(row.id);
		if (got.state === "later") {
			// A busy or starting caller refused nothing; its outcome waits for it.
			if (got.refused) this.refusedReopen(row.id);
			return got;
		}
		// Parked: kept for the caller's next run, when it is delivered as a message.
		if (got.state === "parked") return got;
		this.reopenTries.delete(row.id);
		this.gaveUp.delete(row.id);
		await this.prisma.pendingAction.update({
			where: { id: row.id },
			data: { deliveredAt: clock.date() },
		});
		return got;
	}

	/** After REOPEN_TRIES refused or failed reopens, an outcome waits for its caller's next run. */
	private refusedReopen(id: string): void {
		const tries = (this.reopenTries.get(id) ?? 0) + 1;
		this.reopenTries.set(id, tries);
		if (tries < REOPEN_TRIES) return;
		this.reopenTries.delete(id);
		this.gaveUp.add(id);
	}

	/** What the person decided, for the thread's one line about it. Words never hold a delivery back. */
	private about(row: PendingAction): { about?: string } {
		// Only a call that follows the level names its action.
		if (!followsLevel(row.tool)) return {};
		try {
			const executor = this.executors.get(plToolName(row.tool));
			const action = executor?.describe(JSON.parse(row.args)).action;
			return action ? { about: askActionDoing(action).slice(0, 300) } : {};
		} catch (e) {
			logger.warn(`Could not describe ${row.tool}: ${(e as Error).message}`);
			return {};
		}
	}

	private outcomeText(row: PendingAction): string {
		// A call that follows the level carries no key of the agent's.
		const key = followsLevel(row.tool) ? "" : ` (requestId "${row.requestId}")`;
		const head = `[PrismaLens] Your ${row.tool} call${key}`;
		const value = row.result ? JSON.parse(row.result) : null;
		if (row.state === "done") {
			const executor = this.executors.get(plToolName(row.tool));
			return `${head} was approved: ${executor ? executor.done(JSON.parse(row.args), value) : "done."}`;
		}
		if (row.state === "denied")
			return `${head} was denied by the user${row.error ? `: ${row.error}` : "."} Do not ask again for the same thing.`;
		if (row.state === "failed") {
			const f = (value as Failure | null)?.failure;
			return `${head} was approved but did not run: ${f?.message ?? row.error ?? "it failed"}${f?.next ? ` Next: ${f.next}` : ""}`;
		}
		return `${head} was ${row.state} before the user answered. Ask again only if you still need it.`;
	}

	/** At boot: approved rows run, and asks closed while PrismaLens was down are read again. */
	async resume(): Promise<void> {
		const rows = await this.prisma.pendingAction.findMany({
			where: { state: { in: ["approved", "executing", "pending"] } },
		});
		for (const row of rows) {
			if (row.state !== "pending") {
				await this.execute(row.id);
				continue;
			}
			if (!this.asks) continue;
			// Cut off before its card was kept, or the card is gone: nobody can answer it.
			const got = row.askId ? await this.asks.get(row.askId) : null;
			if (!row.askId || !got) {
				await this.prisma.pendingAction.updateMany({
					where: { id: row.id, state: "pending" },
					data: { state: "expired", decidedAt: clock.date() },
				});
				continue;
			}
			if (got.closed) await this.closed(got.closed);
			else this.listen(row.askId);
		}
		await this.deliverOutcomes();
	}

	stop(): void {
		for (const off of this.listening.values()) off();
		this.listening.clear();
	}
}
