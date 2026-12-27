// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { agentName, type ThreadRow } from "@prismalens/contracts";
import { AgentMark } from "@/components/agent/AgentMark";
import { causeOf } from "@/components/home/needs-cause";
import { fact } from "@/components/kit/fact";
import { fixActionId, statusWord } from "@/components/kit/Status";
import { PrChip } from "@/components/shell/RowBadges";
import { RowFix } from "@/components/shell/RowFix";
import { rowTitle, StatusMark } from "@/components/shell/ThreadStatus";
import { PR_TONE_WORD } from "@/components/thread/panel/PullRequests";
import type { ListNode } from "@/lib/thread-list";
import {
	heldLine,
	isAskStatus,
	needsYouNow,
	shownStatus,
	statusReason,
	useCronWords,
} from "@/lib/thread-status";

type Pr = NonNullable<ThreadRow["pr"]>;

/** What a PR wants said about it; null when its mark says it all. */
function prNews(pr: Pick<Pr, "tone" | "checks">): string | null {
	const failed = pr.checks?.failed ?? 0;
	if (pr.tone === "failing")
		return failed
			? `${failed} ${failed === 1 ? "check" : "checks"} failing`
			: "Failing";
	if (pr.tone === "attention") return "Needs attention";
	if (pr.tone === "draft") return PR_TONE_WORD.draft;
	return pr.checks?.pending ? "Checks running" : null;
}

/** Last words that only name the PR its own line already shows. */
const namesOnlyPr = (t: ThreadRow) =>
	!!t.pr &&
	new RegExp(
		`^(opened|created) (a )?(pr|pull request) #${t.pr.number}\\.?$`,
		"i",
	).test(t.latestText?.trim() ?? "");

const isOpen = (p: { tone: Pr["tone"] }) =>
	p.tone !== "merged" && p.tone !== "closed";

/** The card a row opens: only what the row leaves out, and the fix for what stopped it. */
export function Peek({
	node,
	now,
	titled,
}: {
	node: ListNode;
	now: number;
	/** The row cuts its title off, so the card says it in full. */
	titled: boolean;
}) {
	useCronWords();
	const t = node.thread;
	const shows = shownStatus(t, node.info.status);
	const listed = t.pr?.stack ?? (t.pr ? [t.pr] : []);
	const open = listed.filter(isOpen);
	const ended = (tone: Pr["tone"]) =>
		listed.filter((p) => p.tone === tone).length;
	const merged = ended("merged");
	const closed = ended("closed");
	const more = (t.pr?.count ?? 0) - listed.length;
	const held = heldLine(t);
	const why = shows === "paused" ? held : statusReason(t, node.info, now);
	const last = t.latestText?.trim();
	// An ask is answered in its own card. A stop with no fix of its own offers its failing PR's.
	const fix =
		shows === "paused"
			? "needs.resumeLine"
			: needsYouNow(t, node.info) && !isAskStatus(node.info.status)
				? (fixActionId(node.info.status, causeOf(node)) ??
					(t.pr?.tone === "failing" ? "needs.fixChecks" : null))
				: null;
	const facts = [
		t.model ?? (t.harness && agentName(t.harness)),
		t.branch,
		merged > 0 && `${merged} merged`,
		closed > 0 && `${closed} closed`,
		more > 0 && `${more} more ${more === 1 ? "PR" : "PRs"}`,
	].filter(Boolean);
	return (
		<div className="flex flex-col gap-2 text-body">
			{titled && (
				<p dir="auto" className="font-medium text-text-1">
					{rowTitle(node)}
				</p>
			)}
			<p
				className="flex items-center gap-1.5 text-meta text-text-2"
				data-testid="peek-status"
				{...fact("status")}
			>
				<StatusMark status={shows} />
				<span className="flex-1">{statusWord(shows)}</span>
				{fix && <RowFix node={node} id={fix} />}
			</p>
			{why && (
				<p
					dir="auto"
					className="line-clamp-4 text-body text-text-1"
					data-testid="peek-why"
					{...fact("cause")}
				>
					{why}
				</p>
			)}
			{held && held !== why && (
				<p className="text-meta text-text-2" data-testid="peek-held">
					{held}
				</p>
			)}
			{last && last !== why && !namesOnlyPr(t) && (
				<p
					dir="auto"
					className="line-clamp-3 text-meta text-text-2"
					data-testid="peek-latest"
				>
					{last}
				</p>
			)}
			{open.map((p) => {
				const own = p.number === t.pr?.number ? t.pr : p;
				return (
					<p
						key={p.number}
						className="flex min-w-0 items-center gap-1.5 text-meta"
						data-testid="peek-pr"
						{...fact("pr")}
					>
						<PrChip pr={{ ...own, count: 1 }} />
						<span className="min-w-0 truncate text-text-2">
							{prNews(own) ?? (p.title === t.title ? null : p.title)}
						</span>
					</p>
				);
			})}
			{facts.length > 0 && (
				<p
					className="flex min-w-0 items-center gap-1.5 text-meta text-text-3"
					data-testid="peek-agent"
					{...fact("agent")}
				>
					{t.harness && (
						<span className="flex self-start">
							<AgentMark id={t.harness} size="row" />
						</span>
					)}
					<span className="min-w-0 [overflow-wrap:anywhere]">
						{facts.join(" · ")}
					</span>
				</p>
			)}
		</div>
	);
}
