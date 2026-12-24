// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { fact } from "@/components/kit/fact";
import { statusWord } from "@/components/kit/Status";
import { Hint } from "@/components/shared/Hint";
import { StatusMark } from "@/components/shell/ThreadStatus";
import type { ListNode } from "@/lib/thread-list";
import { isAskStatus, statusReason } from "@/lib/thread-status";
import { cn } from "@/lib/utils";

/** The thread after `at` in `of`, round to the first. */
export const after = (of: readonly ListNode[], at: string | null) =>
	of[(of.findIndex((n) => n.id === at) + 1) % Math.max(of.length, 1)];

const says = (n: ListNode | undefined, now: number) =>
	n &&
	`${n.thread.title ?? "New thread"} (${n.thread.projectName ?? "No project"}): ${statusReason(n.thread, n.info, now) ?? statusWord(n.info.status)}`;

/** What needs the person, always in the same three places: a zero is dim, never gone. */
export function ListBar({
	needs,
	count,
	answers,
	at,
	now,
	leaves,
	onGo,
}: {
	needs: readonly ListNode[];
	/** Every thread that needs you, past what loaded too. */
	count: number;
	/** Of those, the ones waiting on an answer. */
	answers: number;
	/** The one last gone to. */
	at: string | null;
	now: number;
	/** Going there opens its thread, which closes the drawer the list may stand in. */
	leaves: (n: ListNode) => boolean;
	onGo: (n: ListNode) => void;
}) {
	const asks = needs.filter((n) => isAskStatus(n.info.status));
	const stops = needs.filter((n) => !isAskStatus(n.info.status));
	const look = Math.max(count - answers, 0);
	const nextStop = after(stops, at);
	const part = (
		to: ListNode | undefined,
		testId: string,
		label: string,
		className: string,
		children: ReactNode,
	) => (
		<Hint label={says(to, now) ?? label} when={!!to}>
			<button
				type="button"
				disabled={!to}
				aria-label={label}
				{...(to && leaves(to) ? { "data-go": "" } : {})}
				onClick={() => to && onGo(to)}
				className={cn(
					"flex items-center rounded-control px-2 tabular-nums outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:text-text-3 disabled:[&_svg]:opacity-45 disabled:[&_svg]:grayscale",
					className,
				)}
				data-testid={testId}
			>
				{children}
			</button>
		</Hint>
	);
	return (
		<div className="sticky top-0 z-20 -mx-1 mb-1 bg-sidebar px-2">
			<fieldset
				aria-label="Needs you"
				{...fact("status")}
				className="flex h-8 min-w-0 items-stretch rounded-control bg-surface-2 text-text-1 touch:h-11"
				data-testid="needs-bar"
			>
				{part(
					asks[0],
					"needs-bar-answer",
					`${answers} to answer`,
					"gap-2",
					<>
						<StatusMark status="question" />
						{answers} to answer
					</>,
				)}
				{part(
					nextStop,
					"needs-bar-look",
					`${look} ${look === 1 ? "needs" : "need"} a look`,
					"mr-auto gap-1",
					<>
						<StatusMark status="failed" />
						{look}
					</>,
				)}
				{part(
					after(needs, at),
					"needs-bar-next",
					"Next",
					"gap-1 text-meta text-text-2",
					<>
						Next
						<ChevronRight aria-hidden className="size-3.5" />
					</>,
				)}
			</fieldset>
		</div>
	);
}
