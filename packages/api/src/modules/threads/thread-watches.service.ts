// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Inject, Injectable, Optional } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import type { CreatePr } from "@prismalens/contracts";
import {
	CRON_USER_QUIET_DAYS,
	isWorkflowLive,
	type PrFinishInput,
	type PullRequest,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	EVENT_BUS,
	type EventBus,
} from "../../infrastructure/dispatch/event-bus.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { within } from "../../shared/utils/within.js";
import type {
	OpenPins,
	PrUpdate,
	WatchesData,
} from "../gateway/tools/watches.js";
import {
	activeTurns,
	completedTurn,
	queueRevert,
	revertCompleted,
	undoFacts,
} from "../investigations/turn-revert.js";
import { WakesService } from "../wakes/wakes.service.js";
import { GitActionsService } from "./git-actions.service.js";
import { lastPersonMessageAt, personSilent } from "./person-clock.js";
import { FACTS_MS, finishAction } from "./pr-ask.js";
import {
	PrSubscriptionsService,
	type SubscribeInput,
	type ToolAnswer,
} from "./pr-subscriptions/pr-subscriptions.service.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { readThreadContextSettings } from "./thread-context-settings.js";
import { tryExclusive } from "./thread-gate.js";
import { recordWatchEvent } from "./watch-events.js";

export {
	recordWatchEvent,
	WATCH_WORDS,
	WATCHES_BRANCH,
	watchMet,
} from "./watch-events.js";

/**
 * The agent's `pl_wakeup_schedule`, `pl_pr_link` and its PR subscription tools (#1024 spec B,
 * #1179). A wake is surface C's `agent` kind, delivered at the thread's next pause or by a
 * resume; a subscription is `PrSubscriptionsService`'s.
 */
@Injectable()
export class ThreadWatchesService implements WatchesData {
	constructor(
		private readonly prisma: PrismaService,
		private readonly prs: PullRequestsService,
		private readonly wakes: WakesService,
		private readonly subs: PrSubscriptionsService,
		@Inject(EVENT_BUS) private readonly bus: EventBus,
		@Optional() private readonly gitActions?: GitActionsService,
	) {}

	async supportsPr(
		id: string,
		repos?: import("@prismalens/contracts").RunWorkspace["repos"],
	) {
		return (await this.gitActions?.supported(id, repos)) ?? false;
	}
	async toOpen(id: string, input: CreatePr) {
		const open = (await this.gitActions?.toOpen(id, input)) ?? {
			message: "Git actions unavailable.",
		};
		return "pins" in open
			? open
			: ({
					error: "invalid_input",
					message: open.message,
					next: "Correct the problem and retry.",
				} as const);
	}
	async createPr(
		id: string,
		input: CreatePr,
		signal: AbortSignal,
		approved?: OpenPins,
	) {
		if (!this.gitActions)
			return { error: true, message: "Git actions unavailable." };
		return this.gitActions.execute(
			id,
			{
				...input,
				action: "createPr",
				...(approved
					? {
							expectedHead: approved.commit,
							expectedDestination: approved.destination,
						}
					: {}),
			},
			input.repository,
			approved ? "approved" : "agent",
			signal,
		);
	}

	async toUndo(id: string, turn?: number) {
		const found = await completedTurn(id, turn);
		if ("error" in found) return found;
		const facts = await within(
			FACTS_MS,
			undoFacts(id, found.active.ws, found.turn),
		);
		return {
			turn: found.turn,
			action: { kind: "undo_turn" as const, seq: found.turn, ...facts },
		};
	}

	async undoTurn(id: string, turn: number): Promise<ToolAnswer> {
		if (activeTurns.has(id)) return queueRevert(id, turn);
		const release = tryExclusive(id);
		if (!release)
			return {
				error: "disabled",
				message: "Another action is running on this thread.",
				next: "Ask again once it ends.",
			};
		try {
			const row = await this.prisma.investigation.findUnique({
				where: { id },
				select: { status: true, workspace: true },
			});
			const ws = RunWorkspaceSchema.safeParse(
				safeParseJsonObject(row?.workspace ?? null),
			).data;
			const undone =
				row &&
				ws &&
				(await revertCompleted(id, ws, turn, isWorkflowLive(row.status)));
			if (!undone)
				return {
					error: "not_found",
					message: "Unknown or incomplete turn.",
					next: "Choose a completed turn in this thread.",
				};
			await this.record(id, { kind: "turn_reverted", ...undone });
			const { result } = undone;
			return result.state === "refused"
				? {
						error: "disabled",
						message: `Turn ${turn} was not undone (${result.block ?? result.reason}).`,
						next: "Open Changes in the thread.",
					}
				: {
						value: {
							turn,
							message: `turn ${turn} is undone in ${result.paths.length} file${result.paths.length === 1 ? "" : "s"}.`,
						},
					};
		} finally {
			release();
		}
	}

	async toFinish(id: string, input: Omit<PrFinishInput, "id">) {
		const { prId } = input;
		const follows = (await readThreadContextSettings(this.prisma)).prStatus;
		const stored = await this.prs.one(id, prId);
		if (!stored)
			return {
				error: "not_found",
				message: "Pull request not found.",
				next: "Link it with pl_pr_link.",
			} as const;
		const refresh = () => within(FACTS_MS, this.prs.refreshOne(id, prId));
		// Files are kept by the commit that is stored.
		if (follows && stored.headSha !== input.headSha) await refresh();
		const files = follows
			? await within(FACTS_MS, this.prs.files(id, prId))
			: null;
		// Last: a host reads files by number, so its naming this commit after them ties the two.
		const asked = clock.now();
		const now = follows ? await refresh() : null;
		const live =
			!!now?.fetchedAt && !now.stale && Date.parse(now.fetchedAt) >= asked;
		return {
			action: finishAction(now ?? stored, input, {
				live,
				files: live ? files : null,
			}),
		};
	}

	async wakeup(
		runId: string,
		delaySeconds: number,
		reason: string,
	): Promise<
		{ at: string; replaced: boolean } | { error: string; silent?: true }
	> {
		// No daily quota (#1334 L10): a wake chain stops only when no person writes for 7 days.
		const spoke = await lastPersonMessageAt(this.prisma, runId);
		if (!spoke) return { error: "This run is gone." };
		if (personSilent(spoke, clock.date()))
			return {
				error: `The user has not written in this thread for ${CRON_USER_QUIET_DAYS} days.`,
				silent: true,
			};
		const replaced =
			(await this.wakes.latest(runId, "agent"))?.state === "pending";
		const at = new Date(clock.now() + delaySeconds * 1000);
		// The agent hears this as a message when it wakes; the event keeps its own words.
		const said = `The wake you scheduled (pl_wakeup_schedule) is due: ${reason}`;
		await this.wakes.schedule(runId, "agent", at, said, {
			from: "wakeup_schedule",
		});
		await this.record(runId, {
			kind: "wake_scheduled",
			wakeKind: "agent",
			at: at.toISOString(),
			reason,
			...(replaced ? { replaced: true } : {}),
		});
		return { at: at.toISOString(), replaced };
	}

	async updatePr(id: string, change: PrUpdate): Promise<ToolAnswer> {
		try {
			if (change.action === "resolve")
				return { value: await this.prs.resolveReview({ ...change, id }) };
			const result =
				change.action === "reply"
					? await this.prs.replyReview({ ...change, id })
					: await this.prs.rerunCheck({ ...change, id });
			return result.ok
				? { value: result }
				: {
						error: "invalid_input",
						message: result.message,
						next:
							result.failure === "unknown" || result.failure === "unreachable"
								? "Check the result on the host before retrying."
								: "Refresh the pull request and check the item.",
					};
		} catch (error) {
			if (error instanceof ORPCError)
				return {
					error: "invalid_input",
					message: error.message,
					next: "Refresh the pull request and check the item.",
				};
			throw error;
		}
	}
	async finish(
		id: string,
		input: Omit<import("@prismalens/contracts").PrFinishInput, "id">,
	): Promise<ToolAnswer> {
		try {
			return { value: await this.prs.finish({ ...input, id }) };
		} catch (error) {
			if (error instanceof ORPCError)
				return {
					error: "invalid_input",
					message: error.message,
					next: "Refresh the pull request and check the confirmed revision.",
				};
			throw error;
		}
	}

	async link(
		runId: string,
		url: string,
	): Promise<{ pr: PullRequest } | { error: string }> {
		try {
			return { pr: await this.prs.linkFromUser(runId, url, "agent") };
		} catch (e) {
			if (e instanceof ORPCError) return { error: e.message };
			throw e;
		}
	}

	subscribe(runId: string, input: SubscribeInput): Promise<ToolAnswer> {
		return this.subs.subscribe(runId, input);
	}

	unsubscribe(
		runId: string,
		input: { subscription?: string; pr?: string },
	): Promise<ToolAnswer> {
		return this.subs.unsubscribe(runId, input);
	}

	subscriptions(runId: string): Promise<ToolAnswer> {
		return this.subs.forTool(runId);
	}

	private record(
		threadId: string,
		body: Record<string, unknown>,
	): Promise<void> {
		return recordWatchEvent(this.prisma, this.bus, threadId, body);
	}
}
