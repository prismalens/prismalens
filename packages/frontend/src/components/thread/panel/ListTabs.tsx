// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate } from "@tanstack/react-router";
import { ListFilter } from "lucide-react";
import { Hint } from "@/components/shared/Hint";
import { Empty, Loading, Problem } from "@/components/shared/State";
import {
	useRevokeTreeAllowance,
	useThreadLinks,
} from "@/lib/api/hooks/use-thread-tree-orpc";
import { PanelStack } from "./PanelStack";
import { PullRequestList, type PullRequestView } from "./PullRequests";
import { PanelSection, StartedSection, startedHeading } from "./ThreadSections";
import { startedCount } from "./thread-details";

/** The Pull requests tab: every one this thread opened or was given. */
export function PullRequestsTab({
	prs,
	failed,
	onRetry,
	onOpen,
}: {
	/** Undefined until they are read. */
	prs: PullRequestView[] | undefined;
	failed: boolean;
	onRetry: () => void;
	onOpen: (prId: string) => void;
}) {
	if (!prs)
		return failed ? (
			<div className="px-3 py-2">
				<Problem text="Pull requests didn't load" onRetry={onRetry} />
			</div>
		) : (
			<Loading rows={3} />
		);
	if (!prs.length) return <Empty className="px-4" text="No pull requests" />;
	return (
		<PanelStack>
			<PullRequestList prs={prs} onOpen={onOpen} />
		</PanelStack>
	);
}

/** The Sub-agents tab: who started this thread, then every sub-agent and thread it started. */
export function SubagentsTab({
	threadId,
	live,
	isHost,
	harness,
	onOpen,
}: {
	threadId: string;
	live: boolean;
	isHost: boolean;
	/** The thread's own agent, which ran its sub-agents. */
	harness: string | null;
	onOpen: (sessionId: string) => void;
}) {
	const links = useThreadLinks(threadId, live);
	const revoke = useRevokeTreeAllowance();
	const navigate = useNavigate();
	const l = links.data;
	if (!l)
		return links.isError ? (
			<div className="px-3 py-2" data-testid="threads-failed">
				<Problem
					text="Sub-agents didn't load"
					onRetry={() => void links.refetch()}
				/>
			</div>
		) : (
			<Loading rows={3} />
		);
	if (!l.startedBy && !l.started.length && !l.subagents?.length && !l.allowance)
		return <Empty className="px-4" text="No sub-agents" />;
	const filter = () =>
		void navigate({
			to: "/threads/$id",
			params: { id: threadId },
			search: (prev) => ({ ...prev, by: threadId }),
		});
	return (
		<PanelStack>
			<PanelSection
				id="threads"
				title={startedHeading(startedCount(l).running)}
				aside={
					l.started.length > 0 && (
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
					)
				}
			>
				<StartedSection
					links={l}
					isHost={isHost}
					harness={harness}
					onRevoke={() => revoke.mutate({ id: threadId })}
					onOpenSubagent={onOpen}
				/>
			</PanelSection>
		</PanelStack>
	);
}
