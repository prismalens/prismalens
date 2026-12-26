// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fact } from "@/components/kit/fact";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { StatusMark } from "@/components/shell/ThreadStatus";
import { lazyPart } from "@/lib/lazy";
import { capped, needsWords } from "@/lib/thread-list";
import { cn } from "@/lib/utils";

export type BadgeProps = {
	className?: string;
	testId: string;
	side?: "bottom" | "right";
};
export type BadgeFaceProps = {
	/** Threads that wait for an answer; none, and the mark stands alone for what only wants a look. */
	count: number;
	/** An agent waits on an answer; without one, everything here only wants a look. */
	asks: boolean;
	/** All that needs you, in words. */
	says: string;
};

export const BADGE_CLASS =
	"flex items-center gap-1.5 rounded-control font-medium text-text-1 tabular-nums hover:bg-surface-2";

/** How many threads wait for an answer; a failure or a limit shows its mark, and its list says which. */
export function BadgeFace({
	count,
	asks,
}: Pick<BadgeFaceProps, "count" | "asks">) {
	return (
		<>
			<span className="flex" {...fact("status")}>
				<StatusMark status={asks ? "question" : "failed"} />
			</span>
			{count > 0 && <span>{capped(count)}</span>}
		</>
	);
}

/**
 * Needs you where the sidebar's list is off screen. Home carries no queue of its own.
 */
export function NeedsBadge(props: BadgeProps) {
	const { model } = useThreadListModel();
	if (!model.needsCount) return null;
	return (
		<NeedsBadgePart
			{...props}
			count={model.asksCount}
			asks={model.asksCount > 0}
			says={needsWords(model)}
		/>
	);
}

let clickedEarly: string | null = null;
/** True once for the badge a click reached before its code had loaded: it opens on arrival. */
export const takeEarlyClick = (testId: string) => {
	if (clickedEarly !== testId) return false;
	clickedEarly = null;
	return true;
};

/** The popover, its list and the fixes' registry load after the first paint (entry-budget.json). */
export const NeedsBadgePart = lazyPart(
	() => import("./NeedsBadgePopover").then((m) => m.NeedsBadgePopover),
	(p: BadgeProps & BadgeFaceProps) => (
		<button
			type="button"
			aria-label={p.says}
			onPointerEnter={() => void NeedsBadgePart.preload(true)}
			onFocus={() => void NeedsBadgePart.preload(true)}
			onClick={() => {
				clickedEarly = p.testId;
				void NeedsBadgePart.preload(true);
			}}
			className={cn(BADGE_CLASS, p.className)}
			data-testid={p.testId}
			data-asks={p.asks || undefined}
			data-needs-badge
		>
			<BadgeFace count={p.count} asks={p.asks} />
		</button>
	),
	{ afterFirstContent: true },
);
