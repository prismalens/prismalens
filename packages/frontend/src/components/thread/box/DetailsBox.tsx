// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectSign,
	RunUsage,
	ThreadContext,
} from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Bot, Copy, FolderOpen, Gauge, Info } from "lucide-react";
import { useEffect, useState } from "react";
import type { MenuEntry } from "@/components/kit/Menu";
import { Problem } from "@/components/shared/State";
import { useThreadJobs } from "@/lib/api/hooks/use-scheduled-orpc";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { copyText } from "@/lib/clipboard";
import { openContextMeter } from "@/lib/context-meter";
import { storedScripts } from "@/lib/script-moments";
import type { TerminalStore } from "@/lib/terminal/store";
import { cn } from "@/lib/utils";
import type { useDetailsCard } from "../panel/use-details-card";
import { ContextRow } from "./BoxContext";
import { BoxFrame } from "./BoxFrame";
import { ProjectLine } from "./BoxProject";
import { Repos } from "./BoxRepos";
import { BoxUnread } from "./BoxRow";
import { ScheduleRows } from "./BoxSchedules";
import { ScriptRows } from "./BoxScripts";
import { BoxStandIn } from "./BoxStandIn";
import { SubagentRows } from "./BoxSubagents";
import { awaitsContext, currentSubagents } from "./box-readings";
import { useAtTurnStart, useKeptRows, useTurn } from "./turn-rows";

export interface DetailsBoxProps {
	threadId: string;
	live: boolean;
	context: ThreadContext | undefined;
	/** The context read failed and nothing was kept from before. */
	failed: boolean;
	onRetry: () => void;
	card: ReturnType<typeof useDetailsCard>;
	/** The thread's project; without one the box says No project. */
	project?: {
		id: string;
		name: string;
		iconUrl?: string | null;
		sign?: ProjectSign | null;
		/** A folder with no git: no worktree is made for its threads. */
		plain?: boolean;
	} | null;
	agent: string | null | undefined;
	/** The live context reading; null when the agent reported none. */
	usage: RunUsage | null | undefined;
	/** Where the agent compacts by itself, in percent; null for an agent that never says. */
	autoAt?: number | null;
	/** The first message is being answered, or waits to be: the first context number is on its way. */
	first: boolean;
	/** When the person last sent a message, which the sub-agents shown belong to. */
	lastMessageAt?: string | null;
	/** A list of every sub-agent stands beside the box, so the box doesn't say them twice. */
	subagentsListed?: boolean;
	/** The terminals a script runs in; null where this device opens none. */
	terminal: TerminalStore | null;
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
	const links = useThreadLinks(p.threadId, p.live);
	const jobs = useThreadJobs(p.threadId);
	const navigate = useNavigate();
	const turn = useTurn(p.threadId, p.live);
	const timed = useKeptRows(jobs.list.data?.jobs ?? [], turn);
	const read = p.usage ?? context?.usage?.context ?? null;
	const reading = read && read.size > 0 ? read : null;
	const [addScript, setAddScript] = useState(false);
	const { onDrawn } = p;
	// Every row's first read is in, or failed, so the box draws once and whole.
	const drawn =
		!!context &&
		[links, jobs.list].every((q) => !q.isLoading || q.failureCount > 0);
	// Arriving while the agent works it would push what stands below, so it waits for the next turn.
	const agent = p.agent ?? null;
	const waits = awaitsContext(agent, p.first);
	const contextStands = useAtTurnStart(drawn ? turn : "", !!reading || waits);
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

	const contextMenu: MenuEntry[] = [
		{
			id: "box-usage",
			label: "Open usage",
			icon: Gauge,
			onSelect: () =>
				void navigate({ to: "/settings", search: { tab: "usage" } } as never),
		},
		{
			id: "box-meter",
			label: "What fills it",
			icon: Info,
			onSelect: openContextMeter,
		},
	];

	const subs = currentSubagents(
		links.data?.subagents ?? [],
		p.lastMessageAt ?? null,
	);
	const schedules =
		context.kind === "schedule" ||
		timed.rows.length > 0 ||
		(jobs.list.isError && !jobs.list.data);

	const owner = !!context.machine.isOwner;
	const ofProject = context.kind === "project" ? context : null;
	const scripts = storedScripts(ofProject?.scripts ?? []);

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
								making={p.first && !project?.plain}
							/>
						</>
					),
				},
				...(agent && contextStands && (reading || waits)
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
				...(ofProject && (scripts.length > 0 || (owner && p.terminal))
					? {
							scripts: {
								...(owner
									? {
											add: {
												part: "addScript",
												label: "Add a script",
												onSelect: () => setAddScript(true),
											},
										}
									: {}),
								body: (
									<ScriptRows
										threadId={p.threadId}
										projectId={ofProject.project.id}
										scripts={scripts}
										owner={owner}
										terminal={p.terminal}
										adding={addScript}
										onAdded={() => setAddScript(false)}
									/>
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
			}}
		/>
	);
}
