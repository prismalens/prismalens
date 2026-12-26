// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PlanEntry, ThreadLinks } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { Check, Circle, CircleDot } from "lucide-react";
import type { ReactNode } from "react";
import { linkStates } from "@/components/investigation/transcript/link-states";
import { StartedByMark } from "@/components/kit/MarkBadges";
import { Status } from "@/components/kit/Status";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DetailsStarted } from "./DetailsStarted";

/** One titled section of a panel tab. */
export function PanelSection({
	id,
	title,
	aside,
	children,
}: {
	id: string;
	title: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			id={`panel-section-${id}`}
			aria-label={title}
			className="flex flex-col gap-1.5"
			data-testid={`panel-section-${id}`}
		>
			<h3 className="flex items-baseline gap-2 px-2 text-meta font-medium text-text-2">
				<span className="flex-1" data-testid={`panel-section-${id}-title`}>
					{title}
				</span>
				{aside}
			</h3>
			{children}
		</section>
	);
}

const START_WORD = {
	ask: "New threads ask you",
	allow: "Agents start threads freely",
	never: "Agents may not start threads",
} as const;

/** The Started section's heading: "Started · {r} running", or "Started" when nothing runs (#1176 D16). */
export function startedHeading(r: number): string {
	return r > 0 ? `Started · ${r} running` : "Started";
}

/**
 * The panel's Started section (#1176 D16): who started this thread above, then every
 * sub-agent and thread started from it, from stored state, then the caps it runs under.
 */
export function StartedSection({
	links,
	isHost,
	harness = null,
	onRevoke,
	onOpenSubagent,
}: {
	links: ThreadLinks;
	isHost: boolean;
	/** The thread's own agent, which ran its sub-agents. */
	harness?: string | null;
	onRevoke?: () => void;
	onOpenSubagent?: (sessionId: string) => void;
}) {
	// The caps count only agent starts; a person's fork, side question or fix is not one.
	const running = links.started.filter(
		(l) => l.state === "running" && (l.via ?? "agent") === "agent",
	).length;
	const by = links.startedBy;
	const subagents = links.subagents ?? [];
	return (
		<div className="flex flex-col" data-testid="started-section">
			{by && (
				<Link
					to="/threads/$id"
					params={{ id: by.id }}
					className="flex h-7 min-w-0 items-center gap-2 rounded-control px-2 text-body hover:bg-surface-3"
					data-testid="thread-links-started-by"
				>
					<StartedByMark by={by} />
					<span className="min-w-0 flex-1 truncate text-text-1">
						{by.title ?? "Thread"}
					</span>
					<Status
						kind={by.status ?? linkStates.get(by.state).status}
						showWord={false}
						fact={null}
					/>
				</Link>
			)}
			{(links.started.length > 0 || subagents.length > 0) && (
				<DetailsStarted
					started={links.started}
					subagents={subagents}
					harness={harness}
					{...(onOpenSubagent ? { onOpenSubagent } : {})}
				/>
			)}
			<p
				className="flex h-7 items-center gap-x-1.5 px-2 text-meta text-text-3"
				data-testid="thread-tree-limits"
			>
				<span>
					{running} of {links.limits.perStarter} running
				</span>
				<span className="flex-1" />
				<Hint
					label={START_WORD[links.limits.agentsStartThreads]}
					when={!links.allowance}
				>
					<Link
						to="/settings"
						search={{ tab: "agent" }}
						className="text-text-2 hover:text-text-1"
					>
						Limits
					</Link>
				</Hint>
			</p>
			{links.allowance && (
				<p
					className="flex h-7 items-center gap-2 px-2 text-meta text-text-2"
					data-testid="thread-tree-allowance"
				>
					<span className="flex-1">Agents may start threads here</span>
					{isHost && onRevoke && (
						<Button variant="text" size="sm" onClick={onRevoke}>
							Revoke
						</Button>
					)}
				</p>
			)}
		</div>
	);
}

const PLAN_ICON = {
	completed: Check,
	in_progress: CircleDot,
	pending: Circle,
} as const;

export function PlanSection({ plan }: { plan: PlanEntry[] }) {
	return (
		<ol
			className="m-0 flex list-none flex-col gap-0.5 p-0 px-2"
			data-testid="plan"
		>
			{plan.map((p, i) => {
				const Icon = PLAN_ICON[p.status];
				return (
					<li
						// Plan entries carry no id; their order is the agent's.
						// biome-ignore lint/suspicious/noArrayIndexKey: the agent's list order is the identity
						key={i}
						className="flex items-start gap-2"
						data-status={p.status}
					>
						<span className={cn(GLYPH_COL, "mt-0.5")}>
							<Icon
								className={cn(
									GLYPH,
									p.status === "completed" ? "text-ok" : "text-text-3",
								)}
								aria-hidden
							/>
						</span>
						<span
							className={cn(
								"min-w-0 flex-1",
								p.status === "completed" ? "text-text-3" : "text-text-1",
							)}
						>
							{p.content}
						</span>
					</li>
				);
			})}
		</ol>
	);
}
