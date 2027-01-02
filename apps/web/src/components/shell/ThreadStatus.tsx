// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Cron words load late and are read from outside React: compiled, the raw expression can stay.

import type {
	ThreadRow,
	ThreadStatus,
	ThreadStatusInfo,
} from "@prismalens/wire";
import { createContext } from "react";
/** How a thread's status is drawn and worded wherever a thread is listed. */
import { fact } from "@/components/kit/fact";
import {
	Status,
	type StatusKind,
	statusIcon,
	statusText,
	statusTint,
	statusWord,
} from "@/components/kit/Status";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { askSubject } from "@/lib/ask-lines";
import { MARKS } from "@/lib/marks";
import { relTime } from "@/lib/rel-time";
import type { ListNode } from "@/lib/thread-list";
import { rowLine } from "@/lib/thread-rows";
import { infoReason, statusReason, useCronWords } from "@/lib/thread-status";
import { toolTitle } from "@/lib/tool-title";
import { cn } from "@/lib/utils";

/**
 * Whether a row reads as unread (bold title). The list's default is the feed's
 * `unseen`; the read-state lane feeds its server-synced answer through this seam.
 */
export const RowUnread = createContext<(t: ThreadRow) => boolean>(
	(t) => t.unseen,
);

/** One status as a shape in its colour, the word for screen readers (#1101 category 2 item 1). */
export function StatusMark({
	status,
	quiet = false,
	className,
}: {
	status: StatusKind;
	/** Working, with no event for a while: the moon stands in for the ring (#1101 category 2 item 5). */
	quiet?: boolean;
	className?: string;
}) {
	const Moon = MARKS.reason.icons.quiet;
	if (quiet)
		return (
			<span className={cn(GLYPH_COL, className)}>
				<Moon aria-hidden className={cn(GLYPH, "text-text-3")} />
			</span>
		);
	const Icon = statusIcon(status);
	if (!Icon)
		return (
			<span className={cn(GLYPH_COL, className)}>
				<Ring />
			</span>
		);
	return (
		<span className={cn(GLYPH_COL, className)}>
			<Icon aria-hidden className={cn(GLYPH, statusTint(status))} />
		</span>
	);
}

/**
 * A thread's status as its shape and word, with the reason on hover, for every
 * surface outside the list (the header, the panel roster, schedule runs).
 */
export function StatusLabel({
	info,
	now,
	className,
	kind = info.status,
}: {
	info: ThreadStatusInfo;
	now: number;
	className?: string;
	/** The kit kind drawn, when it is not the server's status: a settled thread. */
	kind?: StatusKind;
}) {
	useCronWords();
	const reason = infoReason(info, now);
	return (
		<Hint label={reason ?? statusWord(kind)} when={!!reason}>
			{/* The kit's Status: one icon, colour and word for a state everywhere (sheet §0.6). */}
			<span
				className={cn("inline-flex min-w-0 items-center", className)}
				data-testid="status-label"
				data-state={kind}
			>
				<Status kind={kind} word={statusWord(kind)} />
				{reason && (
					<span className="sr-only" {...fact("cause")}>
						, {reason}
					</span>
				)}
			</span>
		</Hint>
	);
}

/** Only the icon carries colour (sheet §9.1); a word that needs you reads at full strength. */
export const wordTone = (s: ThreadStatus) => statusText(s);

/** The title a row shows until its thread has one of its own. */
export function rowTitle(n: ListNode): string {
	return n.thread.title?.trim() || "New thread";
}

/** The detail line: the status reason, else the live step, the answer or the cause. */
export function detailLine(
	n: ListNode,
	now: number,
	ask?: RowAskEntry,
): string | null {
	// An ask row says what is asked; its age is the row's own time mark (#1101 cat 8 item 1).
	if (ask) return askSubject(ask.ask) ?? toolTitle(ask.ask.title);
	// Times read relative, as everywhere: "Resumes in 2h" (#1101 cat 3).
	return (
		statusReason(n.thread, n.info, now, (iso) => relTime(iso, now)) ??
		rowLine(n.thread)
	);
}
