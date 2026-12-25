// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStatus } from "@prismalens/contracts";
import { useCallback, useState } from "react";
import { fact } from "@/components/kit/fact";
import { Empty } from "@/components/shared/State";
import { ListRow } from "@/components/shell/ListRow";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import {
	RowProviders,
	useThreadListModel,
} from "@/components/shell/ThreadList";
import { StatusMark } from "@/components/shell/ThreadStatus";
import { useCurrentThread } from "@/hooks/use-current-thread";
import { useNow } from "@/hooks/use-now";
import { askLine } from "@/lib/ask-lines";
import type { ListNode } from "@/lib/thread-list";
import { isAskStatus } from "@/lib/thread-status";

/** The badge's list, on the feed; its code loads with the popover. */
export function NeedsPopoverList() {
	const { model, asks } = useThreadListModel();
	const now = useNow(30_000) ?? 0;
	return (
		<RowProviders>
			<NeedsList needs={model.needs} asks={asks} now={now} />
		</RowProviders>
	);
}

const KINDS: readonly {
	mark: ThreadStatus;
	word: string;
	is: (s: ThreadStatus) => boolean;
}[] = [
	{ mark: "question", word: "Questions", is: (s) => s === "question" },
	{ mark: "approval", word: "Approvals", is: (s) => s === "approval" },
	{ mark: "failed", word: "To look at", is: (s) => !isAskStatus(s) },
];

/** The threads the badge counts, by what they need: an answer, an approval or a look. */
export function NeedsList({
	needs,
	asks,
	now,
}: {
	needs: readonly ListNode[];
	asks: ReadonlyMap<string, RowAskEntry[]>;
	now: number;
}) {
	const [answering, setAnswering] = useState<string | null>(null);
	const onAnswering = useCallback(
		(id: string, on: boolean) => setAnswering(on ? id : null),
		[],
	);
	const currentId = useCurrentThread();
	return (
		<div className="flex flex-col gap-2 text-body" data-testid="needs-list">
			{KINDS.map(({ mark, word, is }) => {
				const rows = needs.filter((n) => is(n.info.status));
				if (rows.length === 0) return null;
				return (
					<section
						key={word}
						aria-label={`${word}: ${rows.length}`}
						className="flex flex-col"
						data-testid="needs-kind"
					>
						<h3
							className="flex h-6 items-center gap-2 px-2 font-medium text-meta text-text-3"
							{...fact("status")}
						>
							<StatusMark status={mark} />
							<span className="flex-1">{word}</span>
							<span className="tabular-nums">{rows.length}</span>
						</h3>
						{rows.map((n) => {
							const waiting = asks.get(n.id) ?? [];
							return (
								<ListRow
									key={n.id}
									node={n}
									now={now}
									on={currentId === n.id}
									// The open thread answers in its own message box, once.
									entry={currentId === n.id ? undefined : waiting[0]}
									askId={waiting[0]?.ask.askId ?? null}
									asking={askLine(waiting[0]?.ask)}
									askCount={waiting.length}
									answering={answering === n.id}
									onAnswering={onAnswering}
									leaving={false}
								/>
							);
						})}
					</section>
				);
			})}
			{needs.length === 0 && (
				<Empty text="Nothing needs you" className="px-1.5 py-1" />
			)}
		</div>
	);
}
