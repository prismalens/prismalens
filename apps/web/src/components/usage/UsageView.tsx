// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	USAGE_RANGES,
	type UsageLimits,
	type UsageRange,
	type UsageSummary,
} from "@prismalens/wire";
import { FolderGit2, Layers } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { useAgentName } from "@/components/agent/agent-names";
import { fact } from "@/components/kit/fact";
import { MARKS } from "@/components/kit/marks";
import { Picker } from "@/components/kit/Picker";
import { TabPanel, Tabs } from "@/components/kit/Tabs";
import { Hint } from "@/components/shared/Hint";
import { Segmented } from "@/components/shared/Segmented";
import { Loading, Problem } from "@/components/shared/State";
import { useThreadFeed } from "@/lib/api/hooks/use-threads-orpc";
import {
	useLimitReadsOnOpen,
	useUsageLimits,
	useUsageSummary,
} from "@/lib/api/hooks/use-usage-orpc";
import { PriceOverrides } from "./PriceOverrides";
import {
	AgentGap,
	agentsWithLimits,
	UsageLimitsPanel,
	type WaitingThread,
} from "./UsageLimitsPanel";
import { UsageCost, UsageTokens } from "./UsageReport";
import { agentGap } from "./usage-math";

export type UsageTab = "tokens" | "cost" | "limits";

/** What a panel shows while its query is in flight, failed or done. */
export type Loadable<T> =
	| { status: "loading" }
	| { status: "error"; retry?: () => void }
	| { status: "ready"; data: T };

const ALL = "all";
const RANGE_WORD: Record<UsageRange, string> = {
	"24h": "24 hours",
	"7d": "7 days",
	"30d": "30 days",
};

function Loaded<T>({
	state,
	what,
	children,
}: {
	state: Loadable<T>;
	what: string;
	children: (data: T) => ReactNode;
}) {
	if (state.status === "loading") return <Loading rows={4} />;
	if (state.status === "error")
		return <Problem text={`${what} did not load.`} onRetry={state.retry} />;
	return children(state.data);
}

/** The Usage view from data: range and scope, then Tokens, Cost and Limits. */
export function UsagePanel({
	range,
	onRangeChange,
	project,
	onProjectChange,
	agent,
	onAgentChange,
	tab: asked,
	onTabChange,
	summary,
	limits,
	now,
	waiting = [],
	onWaitingRetry,
	onRefresh,
	reading,
	prices,
}: {
	range: UsageRange;
	onRangeChange: (range: UsageRange) => void;
	project?: string;
	onProjectChange: (project: string | undefined) => void;
	agent?: string;
	onAgentChange: (agent: string | undefined) => void;
	tab: UsageTab;
	onTabChange: (tab: UsageTab) => void;
	summary: Loadable<UsageSummary>;
	limits: Loadable<UsageLimits>;
	now: number;
	waiting?: readonly WaitingThread[];
	/** Set when the held threads did not load; asks for them again. */
	onWaitingRetry?: () => void;
	/** Reads one agent's limits again, and the agents reading now. */
	onRefresh?: (agent: string) => void;
	reading?: readonly string[];
	/** Settings → Usage → Prices under the Cost tab, drawn by the live view. */
	prices?: ReactNode;
}) {
	const scope = summary.status === "ready" ? summary.data : undefined;
	// Offered once something is known to show there; a failed load shows its retry.
	const hasLimits =
		limits.status === "error" ||
		!!onWaitingRetry ||
		(limits.status === "ready" &&
			agentsWithLimits(limits.data, waiting).length > 0);
	// Its last row can go while Limits is open: the tab then stays until the reader leaves it.
	const agentName = useAgentName();
	const [onLimits, setOnLimits] = useState(false);
	const offersLimits = hasLimits || (onLimits && asked === "limits");
	const tab = asked === "limits" && !offersLimits ? "tokens" : asked;
	if (onLimits !== (tab === "limits")) setOnLimits(tab === "limits");
	return (
		<div className="grid min-w-0 gap-3" data-testid="usage-view">
			{/* Limits are about now, for every agent: a range or a scope would change nothing there. */}
			{tab !== "limits" && (
				<div className="flex flex-wrap items-center gap-1 max-sm:[&_button]:min-h-11">
					<Hint label={`Last ${RANGE_WORD[range]}`}>
						<span className="mr-1 inline-flex">
							<Segmented
								label="Range"
								value={range}
								onChange={onRangeChange}
								options={USAGE_RANGES.map((r) => ({ value: r, label: r }))}
								className="max-sm:[&_button]:h-10"
								testId="usage-range"
							/>
						</span>
					</Hint>
					<Picker
						label="Project"
						side="bottom"
						value={project ?? ALL}
						onChange={(v) => onProjectChange(v === ALL ? undefined : v)}
						options={[
							{ id: ALL, name: "All projects", icon: Layers },
							...(scope?.projects ?? []).map((p) => ({
								id: p.id,
								name: p.name,
								icon: FolderGit2,
							})),
						]}
						testId="usage-project"
					/>
					<Picker
						label="Agent"
						side="bottom"
						value={agent ?? ALL}
						onChange={(v) => onAgentChange(v === ALL ? undefined : v)}
						options={[
							{ id: ALL, name: "All agents", icon: MARKS.agent.icon },
							...(scope?.agents ?? []).map((id) => ({
								id,
								name: agentName(id),
								mark: <AgentMark id={id} size="row" />,
							})),
						]}
						testId="usage-agent"
					/>
				</div>
			)}
			<div className="max-sm:[&_[role=tab]]:min-h-11">
				<Tabs
					label="Usage"
					value={tab}
					onValueChange={(v) => onTabChange(v as UsageTab)}
					items={[
						{ value: "tokens", label: "Tokens", testId: "usage-tab-tokens" },
						{ value: "cost", label: "Cost", testId: "usage-tab-cost" },
						...(offersLimits
							? [
									{
										value: "limits",
										label: "Limits",
										testId: "usage-tab-limits",
									},
								]
							: []),
					]}
				>
					<TabPanel value="tokens">
						<Loaded state={summary} what="Usage">
							{(s) => <UsageTokens summary={s} />}
						</Loaded>
					</TabPanel>
					<TabPanel value="cost">
						<Loaded state={summary} what="Usage">
							{(s) => <UsageCost summary={s} />}
						</Loaded>
						{prices}
					</TabPanel>
					<TabPanel value="limits">
						{onWaitingRetry && (
							<Problem
								text="Held threads did not load."
								onRetry={onWaitingRetry}
							/>
						)}
						<Loaded state={limits} what="Limits">
							{(l) => (
								<UsageLimitsPanel
									limits={l}
									now={now}
									waiting={waiting}
									{...(onRefresh ? { onRefresh } : {})}
									{...(reading ? { reading } : {})}
								/>
							)}
						</Loaded>
					</TabPanel>
				</Tabs>
			</div>
			{scope && tab !== "limits" && <AgentGaps summary={scope} />}
		</div>
	);
}

/** One short line per agent in scope whose usage data is partial or absent (sheet §7). */
function AgentGaps({ summary }: { summary: UsageSummary }) {
	const agentName = useAgentName();
	const silent = new Set(summary.silentAgents);
	const priced = new Set(
		summary.models.filter((m) => m.cost.estimate !== null).map((m) => m.agent),
	);
	const rows = summary.agents.filter(
		(a) => silent.has(a) || agentGap(a, priced.has(a)),
	);
	if (rows.length === 0) return null;
	return (
		<ul className="flex flex-wrap gap-x-4 gap-y-1" data-testid="usage-gaps">
			{rows.map((a) => (
				<li
					key={a}
					className="inline-flex min-w-0 items-center gap-1.5 has-[[data-clear-space]]:gap-2"
				>
					<AgentMark id={a} size="page" />
					<span className="text-meta text-text-2" {...fact("agent")}>
						{agentName(a)}
					</span>
					<AgentGap agent={a} silent={silent.has(a)} priced={priced.has(a)} />
				</li>
			))}
		</ul>
	);
}

function toLoadable<T>(q: {
	data: T | undefined;
	isError: boolean;
	refetch: () => unknown;
}): Loadable<T> {
	if (q.data !== undefined) return { status: "ready", data: q.data };
	if (q.isError) return { status: "error", retry: () => void q.refetch() };
	return { status: "loading" };
}

/** Tokens, cost and usage windows from what the agents reported (#1101 cat 17). */
export function UsageView() {
	const [range, setRange] = useState<UsageRange>("7d");
	const [project, setProject] = useState<string>();
	const [agent, setAgent] = useState<string>();
	const [tab, setTab] = useState<UsageTab>("tokens");
	const summary = useUsageSummary({ range, project, agent });
	// Read whatever tab is open: they decide whether Limits is offered.
	const limits = useUsageLimits();
	const { refresh, reading } = useLimitReadsOnOpen(limits.data);
	// Its own read: the sidebar's feed holds only the pages scrolled to.
	const feed = useThreadFeed({ limited: true, limit: 100 });
	const waiting = useMemo(
		() =>
			(feed.data?.pages ?? []).flatMap((p) =>
				p.units.flatMap((u) => u.threads.filter((t) => t.limit)),
			),
		[feed.data],
	);
	const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = feed;
	const { fetchNextPage } = feed;
	useEffect(() => {
		if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
			void fetchNextPage();
	}, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
	const waitingRetry = isFetchNextPageError
		? () => void fetchNextPage()
		: feed.isError && !feed.data
			? () => void feed.refetch()
			: undefined;
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (tab !== "limits") return;
		setNow(Date.now());
		const id = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(id);
	}, [tab]);
	return (
		<UsagePanel
			range={range}
			onRangeChange={setRange}
			project={project}
			onProjectChange={setProject}
			agent={agent}
			onAgentChange={setAgent}
			tab={tab}
			onTabChange={setTab}
			summary={toLoadable(summary)}
			limits={toLoadable(limits)}
			now={now}
			waiting={waiting}
			{...(waitingRetry ? { onWaitingRetry: waitingRetry } : {})}
			onRefresh={refresh}
			reading={reading}
			prices={<PriceOverrides agents={summary.data?.agents ?? []} />}
		/>
	);
}
