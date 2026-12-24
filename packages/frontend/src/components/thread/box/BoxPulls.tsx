// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PullRequest, prLabel } from "@prismalens/contracts";
import { GitPullRequest } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { checksTitle, prIcon } from "../panel/PullRequests";
import { checksFixMessage } from "../panel/pr-fix";
import type { useDetailsCard } from "../panel/use-details-card";
import { useAgentRequest } from "../send-turn";
import { headerPr, PrSurface } from "../ThreadPrChip";
import { GitStep } from "./BoxGit";
import { BoxAct, BoxRow } from "./BoxRow";
import { prSays, prTone, worstTone } from "./box-readings";

type Card = ReturnType<typeof useDetailsCard>;

/** The thread's pull requests: the one its sidebar row leads with, the rest behind "+N". */
export function PullRows({
	prs,
	ownIds,
	card,
	onOpen,
	onRefresh,
}: {
	prs: PullRequest[];
	/** The ones on this thread's own branch, which its agent may be asked to fix. */
	ownIds: readonly string[];
	card: Card;
	onOpen: (prId: string) => void;
	onRefresh: () => void;
}) {
	const [open, setOpen] = useState(false);
	const lead = headerPr(prs);
	if (!lead)
		return (
			<BoxRow
				id="pr"
				icon={GitPullRequest}
				label="No pull request"
				quiet
				act={
					card.canGit && (
						<GitStep row="pr" ctx={card.ctx} primary={card.primary} />
					)
				}
			/>
		);
	const rest = prs.filter((p) => p.id !== lead.id).reverse();
	const hidden = open ? undefined : worstTone(rest.map(prTone));
	const line = (pr: PullRequest, first: boolean) => (
		<PrSurface
			key={pr.id}
			pr={pr}
			onOpen={onOpen}
			onRefresh={onRefresh}
			own={ownIds.includes(pr.id)}
		>
			<div>
				<PullRow
					pr={pr}
					own={ownIds.includes(pr.id)}
					card={card}
					onOpen={() => onOpen(pr.id)}
					first={first}
				/>
			</div>
		</PrSurface>
	);
	return (
		<>
			{line(lead, true)}
			{open && rest.map((pr) => line(pr, false))}
			{rest.length > 0 && (
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					data-testid="details-pr-more"
					className="flex h-7 items-center rounded-control px-2 pl-8 text-left text-meta text-text-3 outline-none hover:bg-row-hover hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:h-11"
				>
					{open ? "Show fewer" : `${rest.length} more`}
					{hidden && (
						<span
							className={cn(
								"ml-1",
								hidden === "danger" ? "text-danger" : "text-warn",
							)}
						>
							· {hidden === "danger" ? "one failing" : "one needs attention"}
						</span>
					)}
				</button>
			)}
		</>
	);
}

function PullRow({
	pr,
	own,
	card,
	onOpen,
	first,
}: {
	pr: PullRequest;
	own: boolean;
	card: Card;
	onOpen: () => void;
	first: boolean;
}) {
	const ask = useAgentRequest();
	const [sent, setSent] = useState(false);
	const tone = prTone(pr);
	const says = prSays(pr);
	const { ctx } = card;
	// The Git steps are about the branch's own pull request, whichever leads the list.
	const branchs = ctx.pr?.number === pr.number && ctx.pr.repo === pr.repo;
	const step =
		branchs &&
		(ctx.facts.is?.resolveConflicts ||
			ctx.facts.is?.fixChecks ||
			ctx.facts.is?.markReady);
	return (
		<BoxRow
			id={first ? "pr" : `pr-${pr.number}`}
			factId={first ? "pr" : undefined}
			icon={prIcon(pr.tone)}
			tone={tone}
			wash
			label={
				<span className="truncate">
					<span className="tabular-nums">{prLabel(pr.host, pr.number)}</span>{" "}
					<span className={tone ? "text-text-1" : "text-text-2"}>{says}</span>
				</span>
			}
			hint={[pr.title, says].filter(Boolean).join(" · ")}
			meta={checksTitle(pr.checks) ?? undefined}
			onOpen={onOpen}
			act={
				step ? (
					<GitStep row="pr" ctx={ctx} primary={card.primary} idle={false} />
				) : (
					own &&
					pr.tone === "failing" && (
						<BoxAct
							label={sent ? "Sent" : "Fix"}
							hint={`Ask the agent to fix ${prLabel(pr.host, pr.number)}`}
							tone="danger"
							off={sent}
							onSelect={() => {
								setSent(true);
								void ask(checksFixMessage(pr));
							}}
						/>
					)
				)
			}
		/>
	);
}
