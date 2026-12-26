// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PullRequest,
	RunUsage,
	ThreadContext,
	ThreadSession,
	ThreadState,
} from "@prismalens/contracts";
import {
	Bot,
	FileDiff,
	FolderGit2,
	Gauge,
	GitBranch,
	Layers,
	ListChecks,
	Monitor,
	Unplug,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Problem } from "@/components/shared/State";
import {
	useThreadCommands,
	useThreadJobs,
} from "@/lib/api/hooks/use-scheduled-orpc";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { useUsageLimits } from "@/lib/api/hooks/use-usage-orpc";
import { openContextMeter } from "@/lib/context-meter";
import { cn } from "@/lib/utils";
import type { BoxItemId } from "@/registry/closed/box-item";
import { PlanSection } from "../panel/ThreadSections";
import { boxFacts } from "../panel/thread-details";
import type { useDetailsCard } from "../panel/use-details-card";
import { tokenCount } from "../session/session-words";
import { CommandRows } from "./BoxCommands";
import { BoxFrame } from "./BoxFrame";
import { GitStep, MoreGit, RepoPick } from "./BoxGit";
import { PullRows } from "./BoxPulls";
import { BoxRow, BoxUnread } from "./BoxRow";
import { ScheduleRows } from "./BoxSchedules";
import { BoxStandIn } from "./BoxStandIn";
import { SubagentRows } from "./BoxSubagents";
import { LimitRow, UsageRow, usageTotals, useLimit } from "./BoxUsage";
import { useBoxPrefs } from "./box-prefs";
import { contextTone, toolsMissing } from "./box-readings";
import { useKeptRows, useLastInTurn, useTurn } from "./turn-rows";

export interface DetailsBoxProps {
	threadId: string;
	live: boolean;
	context: ThreadContext | undefined;
	/** The context read failed and nothing was kept from before. */
	failed: boolean;
	onRetry: () => void;
	card: ReturnType<typeof useDetailsCard>;
	project?: string | null;
	/** The repo URL or folder the worktree came from. */
	source?: string | null;
	agent: string | null | undefined;
	/** The live context reading; null when the agent reported none. */
	usage: RunUsage | null | undefined;
	/** Where the agent compacts by itself, in percent. */
	autoAt?: number | null;
	/** The message box shows its context meter, which the Context row opens. */
	meter: boolean;
	session?: ThreadSession;
	toolConnections?: ThreadState["toolConnections"];
	/** A list of every sub-agent stands beside the box, so its row keeps only a failure's mark. */
	subagentsListed?: boolean;
	onOpenDiff?: () => void;
	onOpenPr: (prId: string) => void;
	onOpenSubagent: (sessionId: string) => void;
	onOpenSubagents: () => void;
	/** Its rows are drawn, so a place that opens it can land on one. */
	onDrawn?: () => void;
	className?: string;
}

/**
 * The details box: what the thread works on, its code and its agent, always in one order. A row
 * is there when it has something to say, and one that came in a turn stays until another begins.
 */
export function DetailsBox(p: DetailsBoxProps) {
	const { context, card } = p;
	const { shows } = useBoxPrefs();
	const links = useThreadLinks(p.threadId, p.live);
	const commands = useThreadCommands(p.threadId);
	const jobs = useThreadJobs(p.threadId);
	const limits = useUsageLimits(!!p.agent);
	const turn = useTurn(p.threadId, p.live);
	const facts = context
		? boxFacts({
				context,
				repo: card.repo,
				project: p.project,
				source: p.source,
			})
		: null;
	const changed =
		!!facts?.changes && facts.changes.added + facts.changes.removed > 0;
	// Work Git counts no lines for, such as an empty new file, shows once it can be committed.
	const commit = !p.live && card.canGit && !!card.repo?.dirty;
	const changes = useLastInTurn(changed || commit || null, turn);
	const plan = useLastInTurn(context?.plan?.length ? context.plan : null, turn);
	const limit = useLimit(p.agent, limits.data, turn);
	const timed = useKeptRows(jobs.list.data?.jobs ?? [], turn);
	const running = useKeptRows(commands.list.data?.commands ?? [], turn);
	const { onDrawn } = p;
	// Every row's first read is in, or failed, so the box draws once and whole.
	const drawn =
		!!context &&
		[links, commands.list, jobs.list, limits].every(
			(q) => !q.isLoading || q.failureCount > 0,
		);
	useEffect(() => {
		if (drawn) onDrawn?.();
	}, [drawn, onDrawn]);
	if (p.failed && !context)
		return (
			<section
				aria-label="Details"
				data-testid="details-card"
				className={cn("px-3.5 py-1.5", p.className)}
			>
				<div data-testid="details-failed">
					<Problem text="Details didn't load" onRetry={p.onRetry} />
				</div>
			</section>
		);
	if (!drawn || !facts || !context)
		return <BoxStandIn className={p.className} />;
	/** One item's row, unless the person hid it or it has nothing to say. */
	const row = (id: BoxItemId, el: ReactNode): ReactNode =>
		shows(id) &&
		el && (
			<div key={id} className="contents">
				{el}
			</div>
		);
	const git = (el: ReactNode) => (
		<Surface id="thread.details" ctx={card.ctx}>
			<div>{el}</div>
		</Surface>
	);

	const f = facts;
	const workspace = [
		row(
			"place",
			f.place &&
				git(
					<BoxRow
						id="place"
						factId="folder"
						icon={FolderGit2}
						label={
							<Text overflow="truncate" told testId="details-place-name">
								{f.place.name}
							</Text>
						}
						value={f.gone ? "Folder removed" : undefined}
						hint={f.place.name}
						meta={f.place.path}
					/>,
				),
		),
		row(
			"machine",
			<BoxRow
				id="machine"
				factId="host"
				icon={Monitor}
				label={f.machine}
				value={f.elsewhere ? "Another machine" : undefined}
				hint={f.machine}
			/>,
		),
	].filter(Boolean);

	const unread = !f.changes && !f.gone && card.repos.length > 0;
	const code = [
		row(
			"branch",
			(f.branch || f.detached) && git(<BranchRow facts={f} card={card} />),
		),
		row(
			"changes",
			(changes || unread) &&
				git(
					<BoxRow
						id="changes"
						factId="changes"
						icon={FileDiff}
						label={unread ? "Changes unknown" : "Changes"}
						quiet={unread}
						value={
							f.changes &&
							(changed || !commit) && (
								<span className="font-mono text-mono">
									<span className="text-ok">+{f.changes.added}</span>{" "}
									<span className="text-danger">−{f.changes.removed}</span>
								</span>
							)
						}
						onOpen={changed ? p.onOpenDiff : undefined}
						act={
							card.canGit && (
								<GitStep row="changes" ctx={card.ctx} primary={card.primary} />
							)
						}
					/>,
				),
		),
		row(
			"pr",
			context.pullRequests.length > 0 && (
				<PullRows
					prs={context.pullRequests as PullRequest[]}
					ownIds={context.ownPrIds ?? []}
					card={card}
					onOpen={p.onOpenPr}
					onRefresh={p.onRetry}
				/>
			),
		),
	].filter(Boolean);

	const l = links.data;
	const reading = p.usage ?? context.usage?.context ?? null;
	const used = context.usage;
	const own = context.kind === "schedule";
	const agents = [
		row(
			"context",
			reading && reading.size > 0 && (
				<BoxRow
					id="context"
					factId="context"
					icon={Layers}
					label="Context"
					tone={contextTone(reading, p.autoAt)}
					value={
						<ToneText tone={contextTone(reading, p.autoAt)}>
							{tokenCount(reading.used)}/{tokenCount(reading.size)}
						</ToneText>
					}
					onOpen={p.meter ? openContextMeter : undefined}
				/>
			),
		),
		row(
			"usage",
			used && usageTotals(used) && (
				<UsageRow usage={used} session={p.session} />
			),
		),
		row(
			"limits",
			limit ? (
				<LimitRow limit={limit} />
			) : (
				p.agent && limits.isError && !limits.data && (
					<BoxUnread
						id="limits"
						icon={Gauge}
						what="Plan limits"
						onRetry={() => void limits.refetch()}
					/>
				)
			),
		),
		row(
			"schedule",
			(own ||
				timed.rows.length > 0 ||
				(jobs.list.isError && !jobs.list.data)) && (
				<ScheduleRows actions={jobs} context={context} kept={timed} />
			),
		),
		row(
			"subagents",
			l?.subagents?.length ? (
				<SubagentRows
					links={l}
					listed={!!p.subagentsListed}
					turn={turn}
					onOpen={p.onOpenSubagent}
					onOpenAll={p.onOpenSubagents}
				/>
			) : (
				links.isError && !l && (
					<BoxUnread
						id="subagents"
						icon={Bot}
						what="Sub-agents"
						onRetry={() => void links.refetch()}
					/>
				)
			),
		),
	].filter(Boolean);
	// Rows that hold only sometimes come last, so the ones above keep their places.
	const sometimes = [
		row(
			"commands",
			(running.rows.length > 0 ||
				(commands.list.isError && !commands.list.data)) && (
				<CommandRows commands={commands} kept={running} />
			),
		),
		row("plan", plan && <PlanRow plan={plan.value} />),
		toolsMissing(p.toolConnections) && (
			<BoxRow
				key="tools"
				id="tools"
				icon={Unplug}
				tone="warn"
				label="Tools not connected"
				hint="No tool connection reached the agent in this thread's last turn."
			/>
		),
	].filter(Boolean);

	return (
		<BoxFrame
			className={p.className}
			blocks={{
				...(workspace.length
					? {
							workspace: {
								body: workspace,
								end: shows("place") && card.folder && (
									<div className="min-w-0">{card.folder}</div>
								),
							},
						}
					: {}),
				...(code.length
					? {
							code: {
								body: code,
								end: card.canGit && (
									<>
										{card.repos.length > 1 && (
											<RepoPick
												repos={card.repos}
												current={card.repo?.name}
												onPick={card.selectRepo}
											/>
										)}
										<MoreGit ctx={card.ctx} />
									</>
								),
							},
						}
					: {}),
				...(agents.length + sometimes.length
					? {
							agents: {
								body: (
									<>
										{agents}
										{sometimes}
									</>
								),
							},
						}
					: {}),
			}}
		/>
	);
}

/** A reading in its state's colour; at rest it stays as quiet as every other value. */
export const ToneText = ({
	tone,
	children,
}: {
	tone: "danger" | "warn" | undefined;
	children: ReactNode;
}) => (
	<span
		className={
			tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : ""
		}
	>
		{children}
	</span>
);

function BranchRow({
	facts: f,
	card,
}: {
	facts: ReturnType<typeof boxFacts>;
	card: DetailsBoxProps["card"];
}) {
	const act = card.canGit && (
		<GitStep row="branch" ctx={card.ctx} primary={card.primary} />
	);
	if (f.branch) {
		const sync = [
			f.sync?.ahead && `${f.sync.ahead} to push`,
			f.sync?.behind && `${f.sync.behind} to pull`,
		]
			.filter(Boolean)
			.join(", ");
		return (
			<BoxRow
				id="branch"
				factId="branch"
				icon={GitBranch}
				label={f.branch}
				value={
					sync && (
						<span className="flex gap-1.5" data-testid="details-sync">
							{!!f.sync?.ahead && <span aria-hidden>↑{f.sync.ahead}</span>}
							{!!f.sync?.behind && <span aria-hidden>↓{f.sync.behind}</span>}
							<span className="sr-only">{sync}</span>
						</span>
					)
				}
				hint={f.branch}
				meta={sync || undefined}
				act={act}
			/>
		);
	}
	if (f.detached) {
		const words = f.detached.from
			? `Run copy of ${f.detached.from} at ${f.detached.tip}`
			: `Detached at ${f.detached.tip}`;
		return (
			<BoxRow
				id="branch"
				factId="branch"
				icon={GitBranch}
				label={
					<Text overflow="truncate" told testId="details-detached">
						{words}
					</Text>
				}
				hint={words}
				meta="No branch yet. Commits here can't be pushed until one is made."
				act={act}
			/>
		);
	}
	return null;
}

function PlanRow({ plan }: { plan: NonNullable<ThreadContext["plan"]> }) {
	const [open, setOpen] = useState(false);
	const done = plan.filter((e) => e.status === "completed").length;
	return (
		<BoxRow
			id="plan"
			icon={ListChecks}
			label="Plan"
			value={`${done} of ${plan.length}`}
			open={open}
			onOpen={() => setOpen((o) => !o)}
		>
			<div className="py-1 pl-1">
				<PlanSection plan={plan} />
			</div>
		</BoxRow>
	);
}
