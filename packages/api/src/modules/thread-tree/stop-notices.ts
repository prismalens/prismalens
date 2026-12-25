// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	STOP_REASONS,
	type StoppedBy,
	THREAD_STOP_REASONS,
	type ThreadStopReason,
} from "@prismalens/contracts";
import { sanitizeUntrustedLine } from "@prismalens/engine";
import { stoppedByOf } from "../investigations/stopped-by.js";
import { threadLink } from "./tree-text.js";

/** The stored message type of a notice from PrismaLens; it counts against no cap. */
export const NOTICE = "notice";

/** The idempotency key a stop notice is stored under: its reason and the run's end. */
export const noticeKey = (reason: ThreadStopReason, endedAt: Date) =>
	`stop:${reason}:${endedAt.toISOString()}`;

/** The reason a stored notice carries, from its key. */
export function noticeReason(requestId: string): ThreadStopReason | null {
	const reason = requestId.split(":")[1];
	return (THREAD_STOP_REASONS as readonly string[]).includes(reason ?? "")
		? (reason as ThreadStopReason)
		: null;
}

/** Whether a stored notice may wake an idle starter (`STOP_REASONS[reason].wakes`). */
export function noticeWakes(requestId: string): boolean {
	const reason = noticeReason(requestId);
	return !!reason && STOP_REASONS[reason].wakes;
}

/** The app or thread that stopped this one; null for the user and for every other reason. */
export const stopperOf = (
	r: { stoppedBy: string | null },
	reason: ThreadStopReason,
): StoppedBy | null =>
	reason === "user_stop" ? stoppedByOf(r.stoppedBy) : null;

/** The words after "stopped:" for the agent of thread `reader`. Names come from outside. */
export function stopHow(
	r: { stoppedBy: string | null },
	reason: ThreadStopReason,
	reader: string | null,
): string {
	const by = stopperOf(r, reason);
	if (!by) return STOP_REASONS[reason].how;
	if (by.by === "app")
		return `stopped by the connected app "${sanitizeUntrustedLine(by.name)}"`;
	if (by.id === reader) return "stopped by you";
	const title = by.title && sanitizeUntrustedLine(by.title);
	return `stopped by another thread${title ? `, "${title}"` : ""} (${threadLink({ ...by, scheduleId: null })})`;
}

/** One line: which thread stopped and how. Never its results. */
export function noticeLine(
	r: {
		id: string;
		title: string | null;
		scheduleId: string | null;
		stoppedBy: string | null;
		parentId: string | null;
	},
	reason: ThreadStopReason,
): string {
	return `${r.title?.trim() || "A thread you started"} (${threadLink(r)}) stopped: ${stopHow(r, reason, r.parentId)}.`;
}

/** Several stops for one starter, as the one notice its agent reads. */
export function noticeText(lines: readonly string[]): string {
	return lines.length === 1
		? `[PrismaLens] ${lines[0]}`
		: `[PrismaLens] ${lines.length} threads you started stopped:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}
