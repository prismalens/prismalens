// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary } from "@prismalens/contracts";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { DetailsStarted } from "./DetailsStarted";
import { PanelStack } from "./PanelStack";
import { PullRequestList, type PullRequestView } from "./PullRequests";

const PR_ORDER: Partial<Record<PullRequestView["tone"], number>> = {
	failing: 0,
	attention: 1,
	ready: 2,
	open: 3,
	unknown: 4,
	draft: 5,
};

/** The thread's pull requests, open ones first and a failing one at the top. */
export function PullRequestsTab({
	prs,
	failed,
	onRetry,
	onOpen,
}: {
	/** Undefined until they are read. */
	prs: readonly PullRequestView[] | undefined;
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
			<PullRequestList
				prs={[...prs].sort(
					(a, b) => (PR_ORDER[a.tone] ?? 9) - (PR_ORDER[b.tone] ?? 9),
				)}
				onOpen={onOpen}
			/>
		</PanelStack>
	);
}

/** Every sub-agent the thread started: failed, then working, then finished. */
export function SubagentsTab({
	agents,
	harness,
	failed,
	onRetry,
	onOpen,
}: {
	agents: readonly SubagentSummary[] | undefined;
	/** The thread's own agent, which ran them. */
	harness: string | null;
	failed: boolean;
	onRetry: () => void;
	onOpen: (sessionId: string) => void;
}) {
	if (!agents)
		return failed ? (
			<div className="px-3 py-2">
				<Problem text="Sub-agents didn't load" onRetry={onRetry} />
			</div>
		) : (
			<Loading rows={3} />
		);
	if (!agents.length) return <Empty className="px-4" text="No sub-agents" />;
	return (
		<PanelStack>
			<DetailsStarted
				started={[]}
				subagents={agents}
				harness={harness}
				onOpenSubagent={onOpen}
			/>
		</PanelStack>
	);
}
