// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RunUsage,
	ThreadContext,
	ThreadState,
} from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
	Bot,
	Copy,
	FolderOpen,
	Gauge,
	Info,
	ListChecks,
	Unplug,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { MenuEntry } from "@/components/kit/Menu";
import { Problem } from "@/components/shared/State";
import {
	useThreadCommands,
	useThreadJobs,
} from "@/lib/api/hooks/use-scheduled-orpc";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { copyText } from "@/lib/clipboard";
import { openContextMeter } from "@/lib/context-meter";
import { cn } from "@/lib/utils";
import { PlanSection } from "../panel/ThreadSections";
import type { useDetailsCard } from "../panel/use-details-card";
import { CommandRows } from "./BoxCommands";
import { ContextRow } from "./BoxContext";
import { BoxFrame } from "./BoxFrame";
import { ProjectLine } from "./BoxProject";
import { Repos } from "./BoxRepos";
import { BoxRow, BoxUnread } from "./BoxRow";
import { ScheduleRows } from "./BoxSchedules";
import { BoxStandIn } from "./BoxStandIn";
import { SubagentRows } from "./BoxSubagents";
import { useBoxPrefs } from "./box-prefs";
import { currentSubagents, toolsMissing } from "./box-readings";
import { useKeptRows, useLastInTurn, useTurn } from "./turn-rows";

export interface DetailsBoxProps {
	threadId: string;
	live: boolean;
	context: ThreadContext | undefined;
	/** The context read failed and nothing was kept from before. */
	failed: boolean;
	onRetry: () => void;
	card: ReturnType<typeof useDetailsCard>;
	/** The thread's project; without one the box says No project. */
	project?: { id: string; name: string; iconUrl?: string | null } | null;
	agent: string | null | undefined;
	/** The live context reading; null when the agent reported none. */
	usage: RunUsage | null | undefined;
	/** Where the agent compacts by itself, in percent; null for an agent that never says. */
	autoAt?: number | null;
	/** The message box shows its context meter, which says what fills it. */
	meter: boolean;
	/** When the person last sent a message, which the sub-agents shown belong to. */
	lastMessageAt?: string | null;
	toolConnections?: ThreadState["toolConnections"];
	/** A list of every sub-agent stands beside the box, so the box doesn't say them twice. */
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
 * The details box: what the thread works on, how full its agent is and what it started. What each
 * row says, its states and its ways in are answered in `details.surface.ts`, beside this file.
 */
export function DetailsBox(p: DetailsBoxProps) {
	const { context, card } = p;
	const { shows } = useBoxPrefs();
	const links = useThreadLinks(p.threadId, p.live);
	const commands = useThreadCommands(p.threadId);
	const jobs = useThreadJobs(p.threadId);
	const navigate = useNavigate();
	const turn = useTurn(p.threadId, p.live);
	const plan = useLastInTurn(context?.plan?.length ? context.plan : null, turn);
	const timed = useKeptRows(jobs.list.data?.jobs ?? [], turn);
	const running = useKeptRows(commands.list.data?.commands ?? [], turn);
	const { onDrawn } = p;
	// Every row's first read is in, or failed, so the box draws once and whole.
	const drawn =
		!!context &&
		[links, commands.list, jobs.list].every(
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
				<div data-testid="details-failed" data-part="box" data-is="failed">
					<Problem text="Details didn't load" onRetry={p.onRetry} />
				</div>
			</section>
		);
	if (!drawn || !context)
		return <BoxStandIn className={p.className} project={p.project} />;

	const cwd = context.workspace?.cwd;
	const { project } = p;
	const projectMenu: MenuEntry[] = [
		...(project
			? [
					{
						id: "box-project",
						label: "Open project",
						icon: FolderOpen,
						onSelect: () =>
							void navigate({
								to: "/projects/$id",
								params: { id: project.id },
							}),
					},
				]
			: []),
		...(cwd
			? [
					{
						id: "box-path",
						label: "Copy path",
						icon: Copy,
						onSelect: () => void copyText(cwd),
					},
				]
			: []),
	];

	const read = p.usage ?? context.usage?.context ?? null;
	const reading = read && read.size > 0 ? read : null;
	// Its place is taken while the first number is out, or it would push what stands below it.
	const first = p.live && !!p.autoAt && !context.usage?.turns;
	const agent = p.agent ?? null;
	const contextMenu: MenuEntry[] = [
		{
			id: "box-usage",
			label: "Open usage",
			icon: Gauge,
			onSelect: () =>
				void navigate({ to: "/settings", search: { tab: "usage" } } as never),
		},
		...(p.meter
			? [
					{
						id: "box-meter",
						label: "What fills it",
						icon: Info,
						onSelect: openContextMeter,
					},
				]
			: []),
	];

	const subs = currentSubagents(
		links.data?.subagents ?? [],
		p.lastMessageAt ?? null,
	);
	const schedules =
		context.kind === "schedule" ||
		timed.rows.length > 0 ||
		(jobs.list.isError && !jobs.list.data);
	const going =
		running.rows.length > 0 || (commands.list.isError && !commands.list.data);
	const tools = toolsMissing(p.toolConnections);
	const may = shows("running");

	return (
		<BoxFrame
			className={p.className}
			blocks={{
				project: {
					menu: projectMenu,
					body: (
						<>
							<ProjectLine
								project={project ?? null}
								context={context}
								card={card}
								live={p.live}
							/>
							<Repos
								threadId={p.threadId}
								context={context}
								card={card}
								onOpenDiff={p.onOpenDiff}
								onOpenPr={p.onOpenPr}
								onRefresh={p.onRetry}
							/>
						</>
					),
				},
				...(agent && (reading || first)
					? {
							context: {
								menu: contextMenu,
								body: (
									<ContextRow
										agent={agent}
										reading={reading}
										autoAt={p.autoAt}
									/>
								),
							},
						}
					: {}),
				...(schedules
					? {
							schedules: {
								body: (
									<ScheduleRows actions={jobs} context={context} kept={timed} />
								),
							},
						}
					: {}),
				...(links.isError && !links.data
					? {
							subagents: {
								body: (
									<BoxUnread
										id="subagents-unread"
										icon={Bot}
										what="Sub-agents"
										onRetry={() => void links.refetch()}
									/>
								),
							},
						}
					: agent && subs.length > 0 && !p.subagentsListed
						? {
								subagents: {
									body: (
										<SubagentRows
											subagents={subs}
											agent={agent}
											onOpen={p.onOpenSubagent}
											onOpenAll={p.onOpenSubagents}
										/>
									),
								},
							}
						: {}),
				...((may && (going || plan)) || tools
					? {
							running: {
								always: tools,
								body: (
									<>
										{may && going && (
											<CommandRows commands={commands} kept={running} />
										)}
										{may && plan && <PlanRow plan={plan.value} />}
										{tools && (
											<BoxRow
												id="tools"
												part="tools"
												is="missing"
												icon={Unplug}
												tone="warn"
												label="Tools not connected"
												hint="No tool connection reached the agent in this thread's last turn."
											/>
										)}
									</>
								),
							},
						}
					: {}),
			}}
		/>
	);
}

function PlanRow({ plan }: { plan: NonNullable<ThreadContext["plan"]> }) {
	const [open, setOpen] = useState(false);
	const done = plan.filter((e) => e.status === "completed").length;
	return (
		<BoxRow
			id="plan"
			part="plan"
			is="some"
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
