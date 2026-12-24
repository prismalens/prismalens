// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import type {
	HarnessStatus,
	PullRequest,
	RunUsage,
	ThreadContext,
	ThreadLinks,
	ThreadSession,
	ThreadState,
} from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
	Bot,
	CalendarClock,
	Coins,
	FileDiff,
	FolderGit2,
	Gauge,
	GitBranch,
	GitPullRequest,
	Layers,
	ListChecks,
	ListFilter,
	Monitor,
	ShieldOff,
	Split,
	Unplug,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { Problem } from "@/components/shared/State";
import { useThreadCommands } from "@/lib/api/hooks/use-scheduled-orpc";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { openContextMeter } from "@/lib/context-meter";
import { cn } from "@/lib/utils";
import type { BoxItemId } from "@/registry/closed/box-item";
import { DetailsStarted } from "../panel/DetailsStarted";
import { PlanSection } from "../panel/ThreadSections";
import { boxFacts } from "../panel/thread-details";
import type { useDetailsCard } from "../panel/use-details-card";
import { tokenCount } from "../session/session-words";
import { CommandRows } from "./BoxCommands";
import { BoxFrame } from "./BoxFrame";
import { GitStep, MoreGit, RepoPick } from "./BoxGit";
import { PullRows } from "./BoxPulls";
import { BoxAct, BoxRow, BoxUnread, BoxWait } from "./BoxRow";
import { ScheduleRows } from "./BoxSchedules";
import { SubagentRows } from "./BoxSubagents";
import { LimitRow, UsageRow } from "./BoxUsage";
import { useBoxPrefs } from "./box-prefs";
import { contextTone, warnings } from "./box-readings";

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
	harness: HarnessStatus | undefined;
	/** The live context reading; null when the agent reported none. */
	usage: RunUsage | null | undefined;
	/** Where the agent compacts by itself, in percent. */
	autoAt?: number | null;
	/** The message box shows its context meter, which the Context row opens. */
	meter: boolean;
	session?: ThreadSession;
	access: AccessLevel | null;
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
 * The details box: what the thread works on, its code and its agent, the same rows in the same
 * places on every thread. An absent fact is a dim stand-in; what holds only sometimes comes last.
 */
export function DetailsBox(p: DetailsBoxProps) {
	const { context, card } = p;
	const { shows } = useBoxPrefs();
	const links = useThreadLinks(p.threadId, p.live);
	const commands = useThreadCommands(p.threadId);
	const { onDrawn } = p;
	const drawn = !!context;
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
	const facts = context
		? boxFacts({
				context,
				repo: card.repo,
				project: p.project,
				source: p.source,
			})
		: null;
	/** One item's row: nothing while hidden, its held place while the context loads. */
	const row = (
		id: BoxItemId,
		icon: typeof Bot,
		draw: (f: NonNullable<typeof facts>, c: ThreadContext) => ReactNode,
	): ReactNode =>
		shows(id) &&
		(facts && context ? (
			<div key={id} className="contents">
				{draw(facts, context)}
			</div>
		) : (
			<BoxWait key={id} icon={icon} />
		));
	const git = (el: ReactNode) => (
		<Surface id="thread.details" ctx={card.ctx}>
			<div>{el}</div>
		</Surface>
	);

	const workspace = [
		row("place", FolderGit2, (f) =>
			git(
				f.place ? (
					<BoxRow
						id="place"
						factId="folder"
						icon={FolderGit2}
						label={
							<span className="truncate" data-testid="details-place-name">
								{f.place.name}
							</span>
						}
						value={f.gone ? "Folder removed" : undefined}
						hint={f.place.path ?? f.place.name}
					/>
				) : (
					<BoxRow id="place" icon={FolderGit2} label="No folder" quiet />
				),
			),
		),
		row("machine", Monitor, (f) => (
			<BoxRow
				id="machine"
				factId="host"
				icon={Monitor}
				label={f.machine}
				value={f.elsewhere ? "Another machine" : undefined}
				hint={f.machine}
			/>
		)),
	].filter(Boolean);

	const code = [
		row("branch", GitBranch, (f) => git(<BranchRow facts={f} card={card} />)),
		row("changes", FileDiff, (f) => {
			const changed = !!f.changes && f.changes.added + f.changes.removed > 0;
			return git(
				<BoxRow
					id="changes"
					factId="changes"
					icon={FileDiff}
					label={
						changed
							? "Changes"
							: f.changes || !card.repos.length
								? "No changes"
								: "Changes unknown"
					}
					quiet={!changed}
					value={
						changed &&
						f.changes && (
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
			);
		}),
		row("pr", GitPullRequest, (_, c) => (
			<PullRows
				prs={c.pullRequests as PullRequest[]}
				ownIds={c.ownPrIds ?? []}
				card={card}
				onOpen={p.onOpenPr}
				onRefresh={p.onRetry}
			/>
		)),
	].filter(Boolean);

	const l = links.data;
	const held = warnings(p);
	const reading = p.usage ?? context?.usage?.context ?? null;
	const agents = [
		row("context", Layers, () =>
			reading && reading.size > 0 ? (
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
			) : (
				<BoxRow id="context" icon={Layers} label="No context yet" quiet />
			),
		),
		row("usage", Coins, (_, c) => (
			<UsageRow usage={c.usage} session={p.session} />
		)),
		row("limits", Gauge, () => <LimitRow agent={p.agent} />),
		row("schedule", CalendarClock, (_, c) => (
			<ScheduleRows threadId={p.threadId} context={c} />
		)),
		row("subagents", Bot, () =>
			l ? (
				<SubagentRows
					links={l}
					listed={!!p.subagentsListed}
					onOpen={p.onOpenSubagent}
					onOpenAll={p.onOpenSubagents}
				/>
			) : links.isError ? (
				<BoxUnread
					id="subagents"
					icon={Bot}
					what="Sub-agents"
					onRetry={() => void links.refetch()}
				/>
			) : (
				<BoxWait icon={Bot} />
			),
		),
	].filter(Boolean);
	// Rows that hold only sometimes come last, so the ones above keep their places.
	const sometimes = [
		shows("commands") &&
			(!!commands.list.data?.commands.length ||
				(commands.list.isError && !commands.list.data)) && (
				<CommandRows key="commands" commands={commands} />
			),
		shows("plan") && !!context?.plan?.length && (
			<PlanRow key="plan" plan={context.plan} />
		),
		shows("started") && !!l?.started.length && (
			<StartedRowGroup
				key="started"
				threadId={p.threadId}
				links={l}
				agent={p.agent ?? null}
			/>
		),
		(held.sandbox || held.tools) && <Warnings key="warnings" box={p} />,
	].filter(Boolean);

	return (
		<BoxFrame
			busy={!context}
			className={p.className}
			blocks={{
				...(workspace.length
					? {
							workspace: {
								body: workspace,
								end: shows("place") && context && (
									<div className="min-w-0">
										{card.folder ?? (
											<BoxAct
												label="Open"
												hint={
													facts?.gone
														? "The folder was removed"
														: context.workspace
															? "Opens only on the thread's own computer"
															: "No folder to open"
												}
												off
											/>
										)}
									</div>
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
					<span className="truncate" data-testid="details-detached">
						{words}
					</span>
				}
				hint={words}
				meta="No branch yet. Commits here can't be pushed until one is made."
				act={act}
			/>
		);
	}
	return (
		<BoxRow id="branch" icon={GitBranch} label="No branch" quiet act={act} />
	);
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

/** Threads started from this one: one line, its links behind it. */
function StartedRowGroup({
	threadId,
	links,
	agent,
}: {
	threadId: string;
	links: ThreadLinks;
	agent: string | null;
}) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const count = (state: string) =>
		links.started.filter((s) => s.state === state).length;
	const failed = count("failed");
	const running = count("running");
	return (
		<BoxRow
			id="started"
			icon={Split}
			label="Threads started"
			value={
				failed
					? `${links.started.length} · ${failed} failed`
					: running
						? `${links.started.length} · ${running} running`
						: links.started.length
			}
			open={open}
			onOpen={() => setOpen((o) => !o)}
		>
			<DetailsStarted started={links.started} harness={agent} />
			<BoxRow
				id="started-filter"
				icon={ListFilter}
				label="Show only these in the list"
				onOpen={() =>
					void navigate({
						to: ".",
						search: (s: Record<string, unknown>) => ({ ...s, by: threadId }),
					} as never)
				}
			/>
		</BoxRow>
	);
}

/** Shown whenever they hold, whatever the person hid. */
function Warnings({ box }: { box: DetailsBoxProps }) {
	const { sandbox, tools } = warnings(box);
	return (
		<>
			{sandbox && (
				<BoxRow
					id="sandbox"
					icon={ShieldOff}
					tone="warn"
					label="No sandbox"
					hint={sandbox}
				/>
			)}
			{tools && (
				<BoxRow
					id="tools"
					icon={Unplug}
					tone="warn"
					label="Tools not connected"
					hint="No tool connection reached the agent in this thread's last turn."
				/>
			)}
		</>
	);
}
