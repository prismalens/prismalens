// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CreatePr,
	CreatePrSchema,
	type GitResult,
	PR_DELIVERY_MODES,
	PR_EVENT_GROUPS,
	type PrDeliveryMode,
	type PrEventGroup,
	type PrFinishInput,
	PrFinishInputSchema,
	type PrFinishResult,
	PrRerunInputSchema,
	PrReviewReplyInputSchema,
	PrSubscriptionFilterSchema,
	type PrSubscriptionSpecInput,
	type PullRequest,
} from "@prismalens/wire";
import { z } from "zod";
import * as clock from "../../../host/clock.js";
import {
	type AskedCall,
	defineHarnessTool,
	fail,
	type HarnessTool,
	registered,
} from "../../../integrations/harness/index.js";
import {
	type AskAction,
	askActionDoing,
	askActionTitle,
} from "../../../threads/asks/ask-action.js";
import { ANYWHERE } from "./serves.js";

/** The threads module's ThreadWatchesService, reached at call time: it depends on modules that depend on the gateway. */
export const THREAD_WATCHES = Symbol("THREAD_WATCHES");

/** A PR subscription tool's answer: its value, or a failure the agent reads `next` on (#1179). */
export type SubscriptionAnswer =
	| { value: unknown }
	| {
			error:
				| "invalid_input"
				| "disabled"
				| "limit_reached"
				| "run_ended"
				| "not_found";
			message: string;
			next: string;
	  };

type Refused = Extract<SubscriptionAnswer, { error: unknown }>;
/** The commit and repository an approved pull request is held to. */
export type OpenPins = { commit: string; destination: string };
export type ToOpen = { pins: OpenPins; action: AskAction };

export interface SubscribeArgs {
	pr: string;
	events?: PrEventGroup[];
	filter?: PrSubscriptionSpecInput["filter"];
	delivery?: PrDeliveryMode;
	batchMinutes?: number;
	once?: boolean;
}

/** What the wake and PR tools change: surface C's wakes and surface D's pull requests. */
const updateSchema = z.object({
	change: z.discriminatedUnion("action", [
		PrRerunInputSchema.omit({ id: true }).extend({
			action: z.literal("rerun"),
		}),
		PrReviewReplyInputSchema.omit({ id: true })
			.required({ account: true })
			.extend({ action: z.literal("reply") }),
		PrReviewReplyInputSchema.pick({ prId: true, threadId: true, account: true })
			.required({ account: true })
			.extend({ action: z.literal("resolve"), resolved: z.boolean() }),
	]),
});
export type PrUpdate = z.infer<typeof updateSchema>["change"];
export interface WatchesData {
	updatePr?(id: string, change: PrUpdate): Promise<SubscriptionAnswer>;
	finish?(
		id: string,
		input: Omit<PrFinishInput, "id">,
	): Promise<SubscriptionAnswer>;
	/** What a finish would do, for the card. */
	toFinish?(
		id: string,
		input: Omit<PrFinishInput, "id">,
	): Promise<{ action: AskAction } | Refused>;
	queueRevert?(id: string, turn?: number): Promise<SubscriptionAnswer>;
	/** The completed turn an undo means, named before anyone is asked. */
	toUndo?(
		id: string,
		turn?: number,
	): Promise<{ turn: number; action: AskAction } | Refused>;
	/** An undo the person allowed: now, or when the turn that runs ends. */
	undoTurn?(id: string, turn: number): Promise<SubscriptionAnswer>;
	supportsPr?(
		id: string,
		repos?: import("@prismalens/wire").RunWorkspace["repos"],
	): Promise<boolean>;
	/** What a pull request would push and where, read before anyone is asked. */
	toOpen?(id: string, input: CreatePr): Promise<ToOpen | Refused>;
	createPr?(
		id: string,
		input: CreatePr,
		signal: AbortSignal,
		approved?: OpenPins,
	): Promise<GitResult>;
	wakeup(
		runId: string,
		delaySeconds: number,
		reason: string,
	): Promise<{ at: string; replaced: boolean } | { error: string }>;
	link(
		runId: string,
		url: string,
	): Promise<{ pr: PullRequest } | { error: string }>;
	subscribe(runId: string, input: SubscribeArgs): Promise<SubscriptionAnswer>;
	unsubscribe(
		runId: string,
		input: { subscription?: string; pr?: string },
	): Promise<SubscriptionAnswer>;
	subscriptions(runId: string): Promise<SubscriptionAnswer>;
}

const PR_REF = z.string().trim().min(1).max(2_000);

const refusal = (r: Refused) => fail(r.error, r.message, r.next);
const answered = (r: SubscriptionAnswer) =>
	"error" in r ? refusal(r) : { value: r.value };
const card = (action: AskAction, pins?: Record<string, string>): AskedCall => ({
	title: askActionTitle(action),
	doing: askActionDoing(action),
	...(pins ? { pins } : {}),
});
const NO_SNAPSHOTS = {
	error: "disabled",
	message: "Turn snapshots unavailable.",
	next: "Open Changes in the thread.",
} as const;
const NO_PR_ACTIONS = {
	error: "disabled",
	message: "Pull request actions unavailable.",
	next: "Open the pull request on the host.",
} as const;
const NO_GIT_ACTIONS = {
	error: "invalid_input",
	message: "Git actions unavailable.",
	next: "Correct the problem and retry.",
} as const;

/** Waiting and watching: each writes only this thread's own record (#1024 spec B). */
export function watchTools(data: WatchesData): HarnessTool[] {
	const base = { group: "record", serves: ANYWHERE } as const;
	// A wake or a watch resumes the thread, a paid turn: only for a run someone is there for.
	return [
		defineHarnessTool({
			...base,
			...registered("pl_wakeup_schedule"),
			serves: ANYWHERE,
			input: z.object({
				delaySeconds: z
					.number()
					.int()
					.min(1)
					.refine(
						(s) => !Number.isNaN(new Date(clock.now() + s * 1000).getTime()),
						"That time is past the last date there is.",
					),
				reason: z.string().trim().min(1).max(500),
			}),
			run: async ({ delaySeconds, reason }, ctx) => {
				const r = await data.wakeup(ctx.runId, delaySeconds, reason);
				if ("error" in r)
					return fail("run_ended", r.error, "Finish without a wake.");
				return { value: { scheduled: r.at, replacedEarlier: r.replaced } };
			},
		}),
		defineHarnessTool({
			...base,
			...registered("pl_turn_revert"),
			serves: ANYWHERE,
			world: "open",
			input: z.object({ turn: z.number().int().nonnegative().optional() }),
			askFirst: async ({ turn }, ctx) => {
				const r = (await data.toUndo?.(ctx.runId, turn)) ?? NO_SNAPSHOTS;
				if ("error" in r) return refusal(r);
				return card(r.action, { turn: String(r.turn) });
			},
			done: (value) => (value as { message: string }).message,
			takesGate: true,
			run: async ({ turn }, ctx) =>
				answered(
					(await (ctx.approved
						? data.undoTurn?.(ctx.runId, Number(ctx.approved.turn))
						: data.queueRevert?.(ctx.runId, turn))) ?? NO_SNAPSHOTS,
				),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_create"),
			runsAt: "auto",
			world: "open",
			input: CreatePrSchema,
			askFirst: async (input, ctx) => {
				const r = (await data.toOpen?.(ctx.runId, input)) ?? NO_GIT_ACTIONS;
				if ("error" in r) return refusal(r);
				return card(r.action, r.pins);
			},
			done: (value) => (value as GitResult).message,
			takesGate: true,
			run: async (input, ctx) => {
				const r = await (ctx.approved
					? data.createPr?.(
							ctx.runId,
							input,
							ctx.signal,
							ctx.approved as OpenPins,
						)
					: data.createPr?.(ctx.runId, input, ctx.signal));
				return !r || r.error
					? refusal({
							...NO_GIT_ACTIONS,
							...(r ? { message: r.message } : {}),
						})
					: { value: r };
			},
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_update"),
			runsCode: true,
			world: "open",
			serves: ANYWHERE,
			input: updateSchema,
			run: async ({ change }, ctx) =>
				data.updatePr
					? answered(await data.updatePr(ctx.runId, change))
					: refusal(NO_PR_ACTIONS),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_finish"),
			world: "open",
			serves: ANYWHERE,
			input: PrFinishInputSchema.omit({ id: true }),
			askFirst: async (input, ctx) => {
				const r = (await data.toFinish?.(ctx.runId, input)) ?? NO_PR_ACTIONS;
				return "error" in r ? refusal(r) : card(r.action);
			},
			done: (value) => {
				const { state, stateOnly } = value as PrFinishResult;
				if (state !== "confirmed")
					return "the host has not confirmed it. Check the result there before trying again.";
				return stateOnly
					? "the host shows it done, but not that this call did it or how. Check there if that matters."
					: "the host confirmed it.";
			},
			run: async (input, ctx) =>
				answered((await data.finish?.(ctx.runId, input)) ?? NO_PR_ACTIONS),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_link"),
			input: z.object({ url: z.string().trim().url().max(2_000) }),
			run: async ({ url }, ctx) => {
				const r = await data.link(ctx.runId, url);
				if ("error" in r)
					return fail(
						"invalid_input",
						r.error,
						"Link a PR on one of this thread's repositories, or carry on without it.",
					);
				const { id, repo, number, state, review, checks, title } = r.pr;
				return {
					value: {
						id,
						account: r.pr.account,
						headSha: r.pr.headSha,
						baseRef: r.pr.baseRef,
						mergeMethods: r.pr.mergeMethods,
						autoMerge: r.pr.autoMerge,
						runs: r.pr.checkRuns
							?.filter((run) => run.rerunnable && run.state === "failing")
							.map(({ id, name }) => ({ id, name })),
						conversations: r.pr.reviewThreads?.map(
							({ id, path, line, resolved }) => ({ id, path, line, resolved }),
						),
						pr: `${repo}#${number}`,
						title,
						state,
						review,
						checks,
					},
				};
			},
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_subscribe"),
			serves: ANYWHERE,
			input: z.object({
				pr: PR_REF,
				events: z.array(z.enum(PR_EVENT_GROUPS)).min(1).max(7).optional(),
				filter: PrSubscriptionFilterSchema.optional(),
				delivery: z.enum(PR_DELIVERY_MODES).optional(),
				batchMinutes: z.number().int().min(1).optional(),
				once: z.boolean().optional(),
			}),
			run: async (input, ctx) =>
				answered(await data.subscribe(ctx.runId, input)),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_unsubscribe"),
			input: z.object({
				subscription: z.string().trim().min(1).max(200).optional(),
				pr: PR_REF.optional(),
			}),
			run: async (input, ctx) =>
				answered(await data.unsubscribe(ctx.runId, input)),
		}),
		defineHarnessTool({
			...registered("pl_pr_subscriptions"),
			group: "knowledge",
			serves: ANYWHERE,
			input: z.object({}),
			run: async (_input, ctx) => answered(await data.subscriptions(ctx.runId)),
		}),
	];
}
