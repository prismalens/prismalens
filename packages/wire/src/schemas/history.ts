// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A schedule's messages by day: what `/messages` takes, and the count of those a page leaves out. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

function isZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export const historyQuery = () => ({
	/** The IANA zone the days are cut in. */
	tz: z.string().max(64).refine(isZone, "Not a time zone.").optional(),
	/** Only the messages whose `at` falls on this day in `tz`. */
	day: z.iso.date().optional(),
});

export const dayHasZone = (q: { tz?: string; day?: string }) =>
	!q.day || !!q.tz;

export const OlderMessagesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		total: z.number().int().nonnegative(),
		/** Newest day first; a day with no message is not listed. */
		days: z.array(
			z.object({ day: z.string(), count: z.number().int().positive() }),
		),
	}),
);
export type OlderMessages = z.infer<typeof OlderMessagesSchema>;
