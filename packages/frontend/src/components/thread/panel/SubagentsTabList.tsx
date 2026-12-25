// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentState, SubagentSummary } from "@prismalens/contracts";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { Mark } from "@/components/kit/MarkBadges";
import { MARKS } from "@/components/kit/marks";
import { Status, type StatusKind } from "@/components/kit/Status";
import { Hint } from "@/components/shared/Hint";
import { useSecondClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/format-time";
import { cn } from "@/lib/utils";

const ROW =
	"flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-body outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent";

const STATUS: Record<SubagentState, StatusKind> = {
	running: "working",
	completed: "done",
	failed: "failed",
	cancelled: "interrupted",
};

type Band = "failed" | "running" | "finished";
const BANDS: readonly Band[] = ["failed", "running", "finished"];
const bandOf = (s: SubagentSummary): Band =>
	s.state === "failed" || s.state === "running" ? s.state : "finished";

/** Failed, then running, then the rest, each oldest first. */
const inOrder = (agents: readonly SubagentSummary[]) =>
	agents.toSorted(
		(a, b) =>
			BANDS.indexOf(bandOf(a)) - BANDS.indexOf(bandOf(b)) ||
			(a.startedAt ?? "").localeCompare(b.startedAt ?? ""),
	);

/** Running: elapsed on the shared clock; ended: its duration; else nothing. */
function RowTime({ agent }: { agent: SubagentSummary }) {
	if (!agent.startedAt) return null;
	if (agent.state === "running") return <Elapsed from={agent.startedAt} />;
	if (!agent.endedAt) return null;
	const s = (Date.parse(agent.endedAt) - Date.parse(agent.startedAt)) / 1000;
	return Number.isFinite(s) ? <TimeText>{formatElapsed(s)}</TimeText> : null;
}

function Elapsed({ from }: { from: string }) {
	const now = useSecondClock();
	if (now === null) return null;
	return <TimeText>{formatElapsed((now - Date.parse(from)) / 1000)}</TimeText>;
}

const TimeText = ({ children }: { children: ReactNode }) => (
	<span className="shrink-0 text-meta text-text-3 tabular-nums">
		{children}
	</span>
);

function Row({
	agent,
	harness,
	onOpen,
}: {
	agent: SubagentSummary;
	harness: string | null;
	onOpen: (sessionId: string) => void;
}) {
	const Icon = MARKS.startedBy.icons.subagent;
	return (
		<button
			type="button"
			className={ROW}
			onClick={() => onOpen(agent.sessionId)}
			data-testid="subagent-item"
			data-state={bandOf(agent)}
			data-id={agent.sessionId}
		>
			<span className="flex shrink-0 items-center gap-1">
				{harness && <AgentMark id={harness} className="size-3.5 mr-1" />}
				<Status kind={STATUS[agent.state]} showWord={false} fact={null} />
				<Mark
					label="Sub-agent"
					className="shrink-0 text-text-3"
					testId="mark-subagent"
				>
					<Icon aria-hidden className="size-3 shrink-0" />
				</Mark>
			</span>
			<Hint label={agent.title}>
				<span
					className={cn(
						"min-w-0 flex-1 truncate",
						agent.state === "failed" ? "text-danger" : "text-text-1",
					)}
					data-testid="subagent-item-title"
				>
					{agent.title}
				</span>
			</Hint>
			<RowTime agent={agent} />
		</button>
	);
}

/** The Sub-agents tab's list, from stored state; finished ones fold under "Finished {n}". */
export function SubagentsTabList({
	subagents,
	harness,
	onOpenSubagent,
}: {
	subagents: readonly SubagentSummary[];
	/** The thread's own agent, which ran them. */
	harness: string | null;
	onOpenSubagent: (sessionId: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const items = inOrder(subagents);
	const finished = items.filter((a) => bandOf(a) === "finished");
	const draw = (a: SubagentSummary) => (
		<Row
			key={a.sessionId}
			agent={a}
			harness={harness}
			onOpen={onOpenSubagent}
		/>
	);
	return (
		<div className="flex flex-col" data-testid="subagent-items">
			{items.filter((a) => bandOf(a) !== "finished").map(draw)}
			{finished.length > 0 && (
				<button
					type="button"
					className={cn(ROW, "text-meta text-text-2")}
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					data-testid="subagents-finished-toggle"
				>
					<ChevronRight
						aria-hidden
						className={cn(
							"size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
							open && "rotate-90",
						)}
					/>
					<span className="flex-1">Finished {finished.length}</span>
				</button>
			)}
			{open && finished.map(draw)}
		</div>
	);
}
