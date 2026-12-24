// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { agentName, type ThreadStatus } from "@prismalens/contracts";
import * as P from "@radix-ui/react-popover";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { causeOf } from "@/components/home/needs-cause";
import { useNeedsCtx } from "@/components/home/use-needs-ctx";
import { fact } from "@/components/kit/fact";
import { AgentBadge, StartedByMark } from "@/components/kit/MarkBadges";
import { ContextMenu } from "@/components/kit/Menu";
import { FAMILY_CLASS, SURFACE } from "@/components/kit/Popover";
import { entryOf, surfaceEntries } from "@/components/kit/registry";
import { fixActionId, Status } from "@/components/kit/Status";
import { Time } from "@/components/kit/Time";
import { type RowAskEntry, useRowAsk } from "@/components/shell/RowAsk";
import { RowAsk } from "@/components/shell/RowAskCard";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { detailLine, StatusMark } from "@/components/shell/ThreadStatus";
import { useAskKeys } from "@/components/shell/use-row-pop";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import type { ListNode } from "@/lib/thread-list";
import { threadLink } from "@/lib/thread-rows";
import { isAskStatus } from "@/lib/thread-status";
import { cn } from "@/lib/utils";

/** The badge's list with its fixes: loads with the popover, so the shell carries no registry. */
export function NeedsPopoverList() {
	const { model, asks } = useThreadListModel();
	const now = useNow(30_000) ?? 0;
	return <NeedsList needs={model.needs} asks={asks} now={now} />;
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
	return (
		<div className="flex flex-col gap-2" data-testid="needs-list">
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
						<h3 className="flex h-6 items-center gap-2 px-1.5 font-medium text-meta text-text-3">
							<StatusMark status={mark} />
							<span className="flex-1">{word}</span>
							<span className="tabular-nums">{rows.length}</span>
						</h3>
						<ul className="flex flex-col">
							{rows.map((n) => (
								<NeedsRow
									key={n.id}
									node={n}
									asks={asks.get(n.id) ?? []}
									now={now}
								/>
							))}
						</ul>
					</section>
				);
			})}
			{needs.length === 0 && (
				<p className="px-1.5 py-1 text-body text-text-3">Nothing needs you</p>
			)}
		</div>
	);
}

/** One thread that needs you: its status, title, cause, marks and age, and its one fix. */
function NeedsRow({
	node,
	asks,
	now,
}: {
	node: ListNode;
	asks: RowAskEntry[];
	now: number;
}) {
	const entry = asks[0];
	const state = useRowAsk(entry);
	const [asking, setAsking] = useState(false);
	useAskKeys(asking && state.can, state);
	const ctx = useNeedsCtx(node, () => setAsking(true));
	const t = node.thread;
	const title = t.title?.trim() || (t.kind === "chat" ? "Thread" : "Run");
	const agent = t.harness ? agentName(t.harness) : null;
	const link = threadLink(t);
	// The same registered fix as the sidebar row's (`RowFix`), by the same rule.
	const fixId = fixActionId(node.info.status, causeOf(node));
	const own = fixId ? entryOf(fixId, ctx) : null;
	const found = own ?? entryOf("needs.open", ctx) ?? null;
	const fix = found && !("separator" in found) ? found : null;
	const detail = detailLine(node, now, entry);
	const button = fix && (
		<Button
			size="sm"
			variant="secondary"
			disabled={fix.disabled}
			onClick={fix.id === "answer" ? undefined : fix.onSelect}
			className="max-w-44"
			data-testid="needs-fix"
			data-fix={fix.id}
			// The registered action it runs, the one the sidebar row's `RowFix` runs too.
			data-action={own ? fixId : "needs.open"}
		>
			{fix.icon && <fix.icon aria-hidden />}
			<span className="truncate">{fix.label}</span>
		</Button>
	);
	const action =
		fix?.id === "answer" && entry && state.can ? (
			<P.Root open={asking} onOpenChange={setAsking}>
				<P.Trigger asChild>{button}</P.Trigger>
				<P.Portal>
					<P.Content
						side="bottom"
						align="end"
						sideOffset={6}
						collisionPadding={8}
						aria-label="Waiting ask"
						data-float="pop"
						className={cn(SURFACE, FAMILY_CLASS.card, "p-2.5")}
						data-testid="needs-ask-card"
					>
						<RowAsk
							state={state}
							ended={entry.ended}
							accessLevel={entry.accessLevel}
							now={now}
							count={asks.length}
							openHref={ctx.open}
						/>
					</P.Content>
				</P.Portal>
			</P.Root>
		) : fix?.id === "answer" ? (
			// An ask this device can't answer opens the thread.
			entryOf("needs.open", ctx) && (
				<Button size="sm" variant="secondary" onClick={ctx.open}>
					Open
				</Button>
			)
		) : (
			button
		);
	return (
		<ContextMenu
			label={`${title} actions`}
			entries={surfaceEntries("needs.card", "context", ctx)}
		>
			<li
				className="group/row relative flex min-w-0 items-center gap-3 rounded-control px-1.5 py-1.5 hover:bg-surface-2"
				data-testid="needs-row"
				data-id={node.id}
				data-status={node.info.status}
			>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex min-w-0 items-center gap-2">
						<Link
							{...link}
							className="min-w-0 truncate text-body font-medium text-text-1 outline-none after:absolute after:inset-0 after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-accent"
							{...fact("title")}
						>
							{title}
						</Link>
						<Time
							at={node.at}
							now={now || null}
							className="ml-auto shrink-0 text-meta text-text-3"
							past
						/>
					</span>
					<span className="flex min-w-0 items-center gap-1.5 text-meta">
						<Status kind={node.info.status} className="shrink-0" />
						{t.harness && agent && (
							<AgentBadge
								agent={t.harness}
								label={agent}
								model={t.model}
								inRow
							/>
						)}
						{t.startedBy && <StartedByMark by={t.startedBy} />}
					</span>
					{detail && (
						<p
							className="line-clamp-2 text-meta text-text-2"
							{...fact("cause")}
						>
							{detail}
						</p>
					)}
				</div>
				{action && <div className="relative z-10 shrink-0">{action}</div>}
			</li>
		</ContextMenu>
	);
}
