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
	PrRerunInputSchema,
	PrReviewReplyInputSchema,
	PrSubscriptionFilterSchema,
	type PrSubscriptionSpecInput,
	type PullRequest,
} from "@prismalens/contracts";
import {
	defineHarnessTool,
	fail,
	type HarnessTool,
	registered,
} from "@prismalens/integrations/harness";
import { z } from "zod";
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
	queueRevert?(id: string, turn?: number): Promise<SubscriptionAnswer>;
	supportsPr?(
		id: string,
		repos?: import("@prismalens/contracts").RunWorkspace["repos"],
	): Promise<boolean>;
	createPr?(
		id: string,
		input: CreatePr,
		signal: AbortSignal,
	): Promise<GitResult>;
	wakeup(
		runId: string,
		delaySeconds: number,
		reason: string,
	): Promise<
		{ at: string; replaced: boolean } | { error: string; silent?: true }
	>;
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

const answered = (r: SubscriptionAnswer) =>
	"error" in r ? fail(r.error, r.message, r.next) : { value: r.value };

/** Waiting and watching: each writes only this thread's own record (#1024 spec B). */
export function watchTools(data: WatchesData): HarnessTool[] {
	const base = { group: "record", serves: ANYWHERE } as const;
	// A wake or a watch resumes the thread, a paid turn: only for a run someone is there for.
	const attended = { ...ANYWHERE, attended: true } as const;
	return [
		defineHarnessTool({
			...base,
			...registered("pl_wakeup_schedule"),
			serves: attended,
			input: z.object({
				delaySeconds: z.number().int().min(60).max(86_400),
				reason: z.string().trim().min(1).max(500),
			}),
			run: async ({ delaySeconds, reason }, ctx) => {
				const r = await data.wakeup(ctx.runId, delaySeconds, reason);
				if ("error" in r)
					return r.silent
						? fail("disabled", r.error, "Ask the user to keep this running.")
						: fail("run_ended", r.error, "Finish without a wake.");
				return { value: { scheduled: r.at, replacedEarlier: r.replaced } };
			},
		}),
		defineHarnessTool({
			...base,
			...registered("pl_turn_revert"),
			serves: attended,
			world: "open",
			runsCode: true,
			input: z.object({ turn: z.number().int().nonnegative().optional() }),
			run: async ({ turn }, ctx) =>
				answered(
					(await data.queueRevert?.(ctx.runId, turn)) ?? {
						error: "disabled",
						message: "Turn snapshots unavailable.",
						next: "Open Changes in the thread.",
					},
				),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_create"),
			world: "open",
			runsCode: true,
			input: CreatePrSchema,
			run: async (input, ctx) => {
				const r = await data.createPr?.(ctx.runId, input, ctx.signal);
				return !r || r.error
					? fail(
							"invalid_input",
							r?.message ?? "Git actions unavailable.",
							"Correct the problem and retry.",
						)
					: { value: r };
			},
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_update"),
			runsCode: true,
			world: "open",
			serves: attended,
			input: updateSchema,
			run: async ({ change }, ctx) =>
				data.updatePr
					? answered(await data.updatePr(ctx.runId, change))
					: fail(
							"disabled",
							"Pull request actions unavailable.",
							"Open the pull request on the host.",
						),
		}),
		defineHarnessTool({
			...base,
			...registered("pl_pr_finish"),
			runsCode: true,
			world: "open",
			serves: attended,
			input: PrFinishInputSchema.omit({ id: true }),
			run: async (input, ctx) =>
				data.finish
					? answered(await data.finish(ctx.runId, input))
					: fail(
							"disabled",
							"Pull request actions unavailable.",
							"Open the pull request on the host.",
						),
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
			serves: attended,
			input: z.object({
				pr: PR_REF,
				events: z.array(z.enum(PR_EVENT_GROUPS)).min(1).max(7).optional(),
				filter: PrSubscriptionFilterSchema.optional(),
				delivery: z.enum(PR_DELIVERY_MODES).optional(),
				batchMinutes: z.number().int().min(2).max(120).optional(),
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
