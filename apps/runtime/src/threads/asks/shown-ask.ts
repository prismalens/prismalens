// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PendingAsk, PendingAskSchema } from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { refusedFields } from "../../shared/utils/orpc-errors.js";

const logger = new Logger({ context: "Asks" });

export const UNSHOWN_TITLE =
	"This request couldn't be shown. Deny it to close it.";
export const UNSHOWN_REFUSAL =
	"This request couldn't be shown, so it can only be denied.";

/** Asks served as a stand-in; each is named in the log once, as its lists are read every few seconds. */
const unshown = new Set<string>();

export const isUnshown = (askId: string): boolean => unshown.has(askId);

/**
 * The ask as every route serves it. One whose shape is refused comes back as a card the person can
 * only deny, so it neither takes the other asks with it nor disappears. The log names the refused
 * fields, never a value: that can be a command.
 */
export function shownAsk(
	threadId: string,
	askId: string,
	raw: unknown,
	openedAt?: Date,
): PendingAsk {
	const stored = safeParseJsonObject(raw);
	const parsed = PendingAskSchema.safeParse(stored);
	if (parsed.success) return parsed.data;
	if (!unshown.has(askId)) {
		unshown.add(askId);
		logger.warn(
			`Ask ${askId} of thread ${threadId} cannot be shown: ${refusedFields(parsed.error.issues, PendingAskSchema)}`,
		);
	}
	const source = PendingAskSchema.shape.source.safeParse(stored?.source);
	return {
		askId,
		threadId,
		kind: "permission",
		requiresHost: true,
		source: source.success
			? source.data
			: { kind: "tool", tool: "unknown", requestId: askId },
		title: UNSHOWN_TITLE,
		openedAt: (openedAt ?? clock.date()).toISOString(),
		permission: { toolKind: null, options: [] },
	};
}
