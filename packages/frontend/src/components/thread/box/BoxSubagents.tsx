// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary, ThreadLinks } from "@prismalens/contracts";
import { Bot } from "lucide-react";
import { useState } from "react";
import { Status, type StatusKind, statusWord } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { useNow } from "@/hooks/use-now";
import { ageWord } from "@/lib/thread-status";
import { useAgentRequest } from "../send-turn";
import { BoxAct, BoxRow } from "./BoxRow";
import { useSubagentSeats } from "./turn-rows";

const STATUS: Record<SubagentSummary["state"], StatusKind> = {
	running: "working",
	failed: "failed",
	completed: "done",
	cancelled: "stopped",
};
const ORDER = ["running", "failed", "completed", "cancelled"] as const;

/** The most lines the sub-agents may take under their row, "N more" included. */
const MOST = 7;
const MOST_PHONE = 5;

/** How many are in each state; finished ones the read left out count as done. */
function tally(links: ThreadLinks) {
	const subs = links.subagents ?? [];
	const of = Object.fromEntries(
		ORDER.map((s) => [s, subs.filter((x) => x.state === s).length]),
	) as Record<(typeof ORDER)[number], number>;
	of.completed += Math.max(0, (links.subagentsTotal ?? 0) - subs.length);
	return of;
}

export function SubagentRows({
	links,
	listed,
	turn,
	onOpen,
	onOpenAll,
}: {
	links: ThreadLinks;
	/** The panel's own list is on screen: no totals or rows here, only that one failed. */
	listed: boolean;
	turn: string;
	onOpen: (sessionId: string) => void;
	onOpenAll: () => void;
}) {
	const most = useMediaQuery(PHONE) ? MOST_PHONE : MOST;
	const now = useNow(30_000);
	const subs = links.subagents ?? [];
	const seats = useSubagentSeats(subs, links.subagentsTotal ?? 0, most, turn);
	if (!subs.length) return null;
	const counts = tally(links);
	const words = ORDER.filter((s) => counts[s])
		.map((s) => `${counts[s]} ${statusWord(STATUS[s]).toLowerCase()}`)
		.join(", ");
	const { shown, more } = listed ? { shown: [], more: 0 } : seats;
	return (
		<>
			<BoxRow
				id="subagents"
				icon={Bot}
				label="Sub-agents"
				hint={words}
				value={
					listed ? (
						counts.failed > 0 && (
							<Status kind="failed" showWord={false} fact={null} />
						)
					) : (
						<span className="flex items-center gap-2">
							{ORDER.filter((s) => counts[s]).map((s) => (
								<span
									key={s}
									className="flex items-center gap-0.5"
									data-count={s}
								>
									<Status kind={STATUS[s]} showWord={false} fact={null} />
									{counts[s]}
								</span>
							))}
						</span>
					)
				}
				onOpen={onOpenAll}
			/>
			{shown.map((s) => (
				<SubagentRow
					key={s.sessionId}
					agent={s}
					now={now}
					onOpen={() => onOpen(s.sessionId)}
				/>
			))}
			{more > 0 && (
				<button
					type="button"
					onClick={onOpenAll}
					data-testid="details-subagents-more"
					className="flex h-7 items-center rounded-control px-2 pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:h-11"
				>
					{more} more
				</button>
			)}
		</>
	);
}

function SubagentRow({
	agent: s,
	now,
	onOpen,
}: {
	agent: SubagentSummary;
	now: number | null;
	onOpen: () => void;
}) {
	const ask = useAgentRequest();
	const [sent, setSent] = useState(false);
	const failed = s.state === "failed";
	const age =
		now === null ? "" : ageWord(Date.parse(s.endedAt ?? s.startedAt), now);
	return (
		<Surface
			id="subagent.node"
			ctx={{
				title: s.title,
				target: s.sessionId,
				onOpen,
				facts: { is: { openable: true } },
			}}
		>
			<div data-subagent={s.state}>
				<BoxRow
					id="subagent"
					mark={<Status kind={STATUS[s.state]} showWord={false} fact={null} />}
					label={
						<span className="flex min-w-0" dir="auto">
							<Text overflow="truncate" told>
								{s.title}
							</Text>
						</span>
					}
					tone={failed ? "danger" : undefined}
					wash
					hint={s.title}
					meta={s.children ? `${s.children} started under it` : undefined}
					value={
						<span className="flex items-center gap-2">
							{!!s.children && <span>+{s.children}</span>}
							{age}
						</span>
					}
					onOpen={onOpen}
					act={
						failed && (
							<BoxAct
								label={sent ? "Sent" : "Retry"}
								hint={`Ask the agent to retry ${s.title}`}
								tone="danger"
								off={sent}
								onSelect={() => {
									setSent(true);
									void ask(
										`The sub-agent "${s.title}" failed. Find out why and try it again.`,
									);
								}}
							/>
						)
					}
				/>
			</div>
		</Surface>
	);
}
