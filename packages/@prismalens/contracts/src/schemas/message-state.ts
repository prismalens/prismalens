// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a sender is told about its message (#1334): the same receipt for the app, the in-app
 * tools and outside callers. The states and words are in `message-state-values.ts`.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import {
	isMessageFinal,
	MESSAGE_HOWS,
	MESSAGE_STATES,
	messageActions,
	NOT_SENT_REASONS,
	type NotSentReason,
	RECEIPT_ACTIONS,
	UNSURE_REASONS,
	type UnsureReason,
	WAITING_REASONS,
	type WaitingReason,
} from "./message-state-values.js";

const keysOf = <K extends string>(table: Record<K, unknown>): [K, ...K[]] =>
	Object.keys(table) as [K, ...K[]];

/** The reasons a receipt in each state may give; a state left out gives none. */
const REASONS_OF: Partial<Record<string, object>> = {
	waiting: WAITING_REASONS,
	unsure: UNSURE_REASONS,
	not_sent: NOT_SENT_REASONS,
};

export const MessageStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(MESSAGE_STATES),
);
export const MessageHowSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(MESSAGE_HOWS),
);

export const MessageReceiptSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			id: z.string().min(1),
			thread: z.string().min(1),
			state: MessageStateSchema,
			/** Nothing more is expected for this message. A wait also returns, not final, when `why` needs the person. */
			final: z.boolean(),
			how: MessageHowSchema,
			/** What the send stopped, once confirmed; `follow_up` is a turn the agent had begun by itself. */
			stopped: z
				.array(z.enum(["turn", "follow_up"]))
				.min(1)
				.optional(),
			at: z
				.object({
					saved: DateStringSchema,
					handedOver: DateStringSchema.optional(),
					/** The agent's program answered the hand-over. */
					taken: DateStringSchema.optional(),
					/** The agent took a further step since. It doesn't prove a read. */
					wentOn: DateStringSchema.optional(),
					read: DateStringSchema.optional(),
					/** The message was a slash command, and it ran. */
					commandRun: DateStringSchema.optional(),
					turnEnded: DateStringSchema.optional(),
				})
				.strict(),
			why: z
				.object({
					code: z.enum([
						...keysOf<WaitingReason>(WAITING_REASONS),
						...keysOf<UnsureReason>(UNSURE_REASONS),
						...keysOf<NotSentReason>(NOT_SENT_REASONS),
					]),
					since: DateStringSchema,
					text: z.string().min(1),
				})
				.strict()
				.optional(),
			/** What the message moves on at: the agent's next step, its turn's end, the person, or nothing more. */
			next: z.enum(["step", "turn_end", "person", "none"]),
			/** False for an agent that never names the messages a model request held. */
			canProveRead: z.boolean(),
			can: z.array(z.enum(RECEIPT_ACTIONS)),
			/** A repeat of an earlier request: this is that message, as it is now. */
			replayed: z.literal(true).optional(),
		})
		.strict()
		.superRefine((r, ctx) => {
			const wrong = (path: string[], message: string) =>
				ctx.addIssue({ code: "custom", path, message });
			const reasons = REASONS_OF[r.state];
			if (reasons ? !r.why || !(r.why.code in reasons) : r.why)
				wrong(["why"], `why must be a reason for ${r.state}`);
			const finalIf = (canShowProgress: boolean) =>
				isMessageFinal({
					state: r.state,
					turnEnded: !!r.at.turnEnded,
					wentOn: !!r.at.wentOn,
					commandRun: !!r.at.commandRun,
					canShowProgress,
				});
			// The receipt doesn't say whether an agent that can't prove a read can show progress.
			if (
				r.final !== finalIf(true) &&
				(r.canProveRead || r.final !== finalIf(false))
			)
				wrong(["final"], `final must fit the state ${r.state} and its times`);
			if (r.state === "read" && !r.canProveRead)
				wrong(["state"], "read needs an agent that can prove it");
			if ((r.state === "read") !== !!r.at.read)
				wrong(["at", "read"], "at.read goes with the state read");
			if (r.state === "handed_over" && !r.at.handedOver)
				wrong(["at", "handedOver"], "a handed-over message says when");
			const allowed: readonly string[] = messageActions({
				state: r.state,
				how: r.how,
				wentOn: !!r.at.wentOn,
				kept: r.why?.code === "kept",
			});
			if (r.can.some((a) => !allowed.includes(a)))
				wrong(["can"], `not possible while ${r.state}`);
		}),
);
export type MessageReceipt = z.infer<typeof MessageReceiptSchema>;
