// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { rowTitle } from "@/components/shell/ThreadStatus";
import { askLine } from "@/lib/ask-lines";
import { threadLink } from "@/lib/thread-rows";
import { isAskStatus } from "@/lib/thread-status";

/**
 * The phone's bar, while a thread off screen waits for an answer: the newest one's name and what
 * it asks, in the place `children` holds otherwise. The bar keeps its height, so nothing under it moves.
 */
export function StripAsk({ children }: { children: ReactNode }) {
	const { model, asks } = useThreadListModel();
	const at = useLocation({ select: (l) => l.pathname });
	const [newest] = model.needs
		.filter((n) => isAskStatus(n.info.status) && !at.endsWith(`/${n.id}`))
		.map((node) => {
			const ask = asks.get(node.id)?.find((a) => !a.ended)?.ask;
			return {
				node,
				says: askLine(ask) ?? node.thread.waitingAsk?.title ?? null,
				at: ask ? Date.parse(ask.openedAt) : node.at,
			};
		})
		.sort((a, b) => b.at - a.at);
	if (!newest) return children;
	return (
		<>
			{/* At 200% zoom the bar has no room for a name; the count beside it opens the list. */}
			<span className="hidden min-w-0 max-[280px]:contents">{children}</span>
			<Link
				{...threadLink(newest.node.thread)}
				className="flex min-h-11 min-w-0 flex-1 flex-col justify-center max-[280px]:hidden rounded-control px-2 text-left text-meta hover:bg-surface-2"
				data-testid="strip-ask"
			>
				<span dir="auto" className="truncate font-medium text-text-1">
					{rowTitle(newest.node)}
				</span>
				{newest.says && (
					<span dir="auto" className="truncate text-text-2">
						{newest.says}
					</span>
				)}
			</Link>
		</>
	);
}
