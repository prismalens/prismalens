// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The messages that wait for a thread's agent, in the order they go, and what holds them (#1334). */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { QuoteSchema, ReferenceRefSchema } from "./composer.js";
import { MessageHowSchema } from "./message-state.js";
import { MESSAGE_ACTIONS } from "./message-state-values.js";
import { AttachmentRefSchema, MessageOriginSchema } from "./thread-run.js";

export const LineMessageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		messageId: z.string(),
		text: z.string(),
		/** Says what it is in a few words, for a message no person typed. */
		label: z.string().nullable(),
		origin: MessageOriginSchema,
		/** When it was saved. */
		at: z.string(),
		how: MessageHowSchema,
		/** Whose Send now put it before the line; null for one that waits its turn. */
		nowBy: MessageOriginSchema.nullable(),
		attachments: z.array(AttachmentRefSchema),
		quotes: z.array(QuoteSchema),
		references: z.array(ReferenceRefSchema),
		/** The edit a person has open on it, on one device; the line passes it by until that ends. */
		editId: z.string().nullable(),
		/** When a person last changed it. */
		editedAt: z.string().nullable(),
		/** Why it hasn't gone yet: a code, and the words for the person. */
		why: z.object({ code: z.string(), text: z.string() }),
		/** What a person may do with it now. */
		can: z.array(z.enum(MESSAGE_ACTIONS)),
		/** What Send now does while the turn takes messages: it goes in, waits for the turn's end, or stops it. */
		now: z.enum(["joins", "waits", "stops"]).optional(),
	}),
);
export type LineMessage = z.infer<typeof LineMessageSchema>;

/** A message its agent may not have read: it stays until a person sends it again or dismisses it, or, kept by its agent, goes with the next turn. */
export const UnsureMessageSchema = /* @__PURE__ */ lazySchema(() =>
	LineMessageSchema.pick({
		messageId: true,
		text: true,
		label: true,
		origin: true,
		at: true,
		attachments: true,
		quotes: true,
		references: true,
		why: true,
		can: true,
	}).extend({
		/** When it was handed to the agent. */
		handedAt: z.string(),
	}),
);
export type UnsureMessage = z.infer<typeof UnsureMessageSchema>;

/** A message the agent was given while it works, and hasn't said it read. */
export const HandedMessageSchema = /* @__PURE__ */ lazySchema(() =>
	UnsureMessageSchema.omit({ can: true }),
);
export type HandedMessage = z.infer<typeof HandedMessageSchema>;

/** What Retry on a failed run sends when it isn't "Try that again.": the message its agent gave no sign of reading, or the first that waits, which no agent took. */
export const RetrySendsSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["unread", "waiting"]),
);
export type RetrySends = z.infer<typeof RetrySendsSchema>;

/** Waiting messages one read of the line carries. */
export const LINE_PAGE = 100;

export const ThreadLineSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Set while the line is held: only Continue lets it go on. What a person sends now passes it. */
		paused: z
			.object({
				by: MessageOriginSchema,
				cause: z.enum(["stop", "failed_run"]),
				since: z.string(),
			})
			.nullable(),
		/** One page, in the order they go. */
		messages: z.array(LineMessageSchema),
		/** Set while more wait: ask again with it as `after`. */
		after: z.string().uuid().optional(),
		/** The turn that runs takes a message while it works, so Send now needn't stop it. */
		takesNow: z.literal(true).optional(),
		/** With `takesNow`: a picture can go into it as well. */
		takesPictures: z.literal(true).optional(),
		/** Oldest first; absent when there is none. */
		handed: z.array(HandedMessageSchema).optional(),
		/** Oldest first; absent when there is none. */
		unsure: z.array(UnsureMessageSchema).optional(),
		/** The messages already sent again, which can't be sent again twice; absent when there is none. */
		sentAgain: z.array(z.string()).optional(),
		/** Failed only, and absent when Retry sends "Try that again.". */
		retrySends: RetrySendsSchema.optional(),
		/** With `unread`: the message Retry sends again. */
		resends: HandedMessageSchema.optional(),
	}),
);
export type ThreadLine = z.infer<typeof ThreadLineSchema>;
