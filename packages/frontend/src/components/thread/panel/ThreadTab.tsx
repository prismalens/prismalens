// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import type {
	HarnessStatus,
	ThreadContext,
	ThreadSession,
	ThreadState,
} from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ListFilter } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect } from "react";
import { Hint } from "@/components/shared/Hint";
import { Loading, Problem } from "@/components/shared/State";
import { usePanelPullRequests } from "@/lib/api/hooks/use-thread-pull-requests";
import {
	useRevokeTreeAllowance,
	useThreadLinks,
} from "@/lib/api/hooks/use-thread-tree-orpc";
import { PanelStack } from "./PanelStack";
import { F2Cap, f2Mode, F2Tab } from "@/design/f2-live";
import { PullRequestList, type PullRequestView } from "./PullRequests";
import {
	PanelSection,
	PlanSection,
	SessionSection,
	StartedSection,
	startedHeading,
} from "./ThreadSections";
import { startedCount } from "./thread-details";

/**
 * The Details tab (#1024): the folder row with its opener, pull requests, what the thread
 * started, the plan, steps and its session, each absent when empty. `section` scrolls
 * one into view.
 */
export function ThreadTab({
	threadId,
	context,
	contextFailed = false,
	onRetryContext,
	harness,
	live,
	session,
	access,
	toolConnections,
	steps,
	section,
	focusPr,
	onOpenPr,
	onOpenSubagent,
	place,
	code,
}: {
	threadId: string;
	context: ThreadContext | undefined;
	/** The context read failed; Retry reads it again. */
	contextFailed?: boolean;
	onRetryContext?: () => void;
	/** The thread's agent, for its name and its models' names. */
	harness?: HarnessStatus | undefined;
	live: boolean;
	session?: ThreadSession;
	access?: AccessLevel | null;
	toolConnections?: ThreadState["toolConnections"];
	/** The run's steps, filtered and timestamped; absent when it ran none. */
	steps?: ReactNode;
	section?: string;
	focusPr?: string;
	/** Opens one PR's view in the panel (sheet §4). */
	onOpenPr: (prId: string) => void;
	/** Opens one sub-agent's pane from its stored summary (#1176 D16). */
	onOpenSubagent?: (sessionId: string) => void;
	/** The box's folder row and opener, which the docked box hides while this pane is open. */
	place?: ReactNode;
	/** The box's own rows, which the tab draws in the same frame. */
	code?: Pick<ComponentProps<typeof F2Tab>, "rows" | "changes" | "step"> | undefined;
}) {
	const links = useThreadLinks(threadId, live);
	const navigate = useNavigate();
	const revoke = useRevokeTreeAllowance();
	const pulls = usePanelPullRequests(
		threadId,
		(context?.pullRequests.length ?? 0) > 0,
	);
	useEffect(() => {
		if (!section) return;
		document
			.getElementById(`panel-section-${section}`)
			?.scrollIntoView({ block: "start" });
	}, [section]);
	if (!context)
		return contextFailed ? (
			<div className="px-2" data-testid="details-failed">
				<Problem text="Details didn't load" onRetry={onRetryContext} />
			</div>
		) : (
			<Loading rows={3} />
		);
	const prs = (pulls.data?.pullRequests ??
		context.pullRequests) as PullRequestView[];
	const l = links.data;
	const hasLinks =
		!!l &&
		((!!l.startedBy && !f2Mode()) ||
			l.started.length > 0 ||
			(l.subagents?.length ?? 0) > 0 ||
			!!l.allowance);
	const filter = () =>
		void navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({ ...prev, by: threadId }),
		} as never);
	const workspacePart = place && (
				<PanelSection key="workspace" id="workspace" title="Workspace">
					{place}
				</PanelSection>
			);
	const filterEnd = !!l?.started.length && (
							<Hint label="Show only these in the list">
								<button
									type="button"
									aria-label="Show only these in the list"
									onClick={filter}
									className="flex size-5 shrink-0 items-center justify-center self-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1"
									data-testid="details-started-filter"
								>
									<ListFilter aria-hidden className="size-3.5" />
								</button>
							</Hint>
	);
	const startedBody = l && (
					<StartedSection
						links={l}
						threadId={threadId}
						isHost={context.machine.isHost}
						harness={context.agent.harness}
						onRevoke={() => revoke.mutate({ id: threadId })}
						{...(onOpenSubagent ? { onOpenSubagent } : {})}
					/>
	);
	const startedPart = l && hasLinks && (
				<PanelSection
					key="agents"
					id="threads"
					title={startedHeading(startedCount(l).running)}
					aside={filterEnd}
				>
					{startedBody}
				</PanelSection>
			);
	const prList = prs.length > 0 && (
		<F2Cap unfold={section === "pull-requests"} items={[...prs].sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.number - a.number)}>{(shown) => <PullRequestList prs={shown} focusId={focusPr} onOpen={onOpenPr} />}</F2Cap>
	);
	return (
		<PanelStack>
			{f2Mode() && code ? <F2Tab {...code} prs={prList} agents={l ? hasLinks && startedBody : <Loading rows={2} />} filter={filterEnd} /> : workspacePart}
			{!f2Mode() && prList && (
				<PanelSection id="pull-requests" title="Pull requests">
					{prList}
				</PanelSection>
			)}
			{links.isError && !l && (
				<PanelSection id="threads" title="Started">
					<div className="px-2" data-testid="threads-failed">
						<Problem
							text="Threads didn't load"
							onRetry={() => void links.refetch()}
						/>
					</div>
				</PanelSection>
			)}
			{!f2Mode() && startedPart}
			{context.plan && context.plan.length > 0 && (
				<PanelSection id="plan" title="Plan">
					<PlanSection plan={context.plan} />
				</PanelSection>
			)}
			{steps && (
				<PanelSection id="steps" title="Steps">
					{steps}
				</PanelSection>
			)}
			<PanelSection id="machine" title="Session">
				<SessionSection
					context={context}
					session={session}
					harness={harness}
					access={access}
					toolConnections={toolConnections}
				/>
			</PanelSection>
		</PanelStack>
	);
}
