// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	INCIDENT_STATUS_LABEL,
	type IncidentStatus,
	type IncidentWithRelations,
	isIncidentEnded,
	SEVERITY_LABEL,
} from "@prismalens/contracts";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, MoreHorizontal } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { DRAFT, type RunRef } from "@/components/incidents/record-context";
import { fact } from "@/components/kit/fact";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import type { SurfaceSection } from "@/components/kit/SurfaceMenus";
import { Hint } from "@/components/shared/Hint";
import {
	LayoutToggles,
	useRightPanelControl,
} from "@/components/shell/LayoutToggles";
import { type MenuThread, useThreadCtx } from "@/components/shell/ThreadMenu";
import { Button } from "@/components/ui/button";
import { useEscapeBack } from "@/hooks/use-escape-back";
import { useNow } from "@/hooks/use-now";
import { usePageTitle } from "@/hooks/use-page-title";
import { useToast } from "@/hooks/use-toast";
import { orpc } from "@/lib/api/orpc-client";
import { download } from "@/lib/download";
import { getErrorMessage } from "@/lib/get-error-message";
import { readableTitle } from "@/lib/title";
import { isPlainChat } from "@/lib/trigger";
import { cn } from "@/lib/utils";
import type { IncidentCtx } from "./incident.actions";
import { RunsMenu } from "./RunsMenu";
import { firingWord } from "./run-labels";

/**
 * A conversation's header (#811): back home, `INC-1 WalkGrouped / Run 2`, severity, firing;
 * then the page's own control, the incident's other runs and the menu.
 */
export function IncidentHeader({
	incident,
	view,
	reportRunId,
	onInvestigateAgain,
	trailing,
	details,
	runs = [],
	current,
	thread,
}: {
	incident: IncidentWithRelations;
	view: string;
	/** A run with a report: the menu exports it as Markdown. */
	reportRunId?: string | null;
	/** A reported run: start a new run with its report quoted. */
	onInvestigateAgain?: (() => unknown) | null;
	/** The page's own state before the menu, e.g. the run strip. */
	trailing?: ReactNode;
	/** The run's details panel: its toggle sits in the header (#1176 F1); its flags ride on the ⋯. */
	details?: {
		open: boolean;
		onToggle: () => void;
		label: string;
		flagged: number;
		warns: string[];
	};
	/** The incident's runs, newest first; more than one and the header lists them. */
	runs?: RunRef[];
	/** The run in view, or `DRAFT`. */
	current?: string | null;
	/** The open thread: its section leads the ⋯ menu, then the incident's (#1101). */
	thread?: MenuThread;
}) {
	// A chat carries no incident number, in the tab title or for screen readers (#1020 D10).
	usePageTitle(
		isPlainChat(incident)
			? `${incident.title} / ${view}`
			: `INC-${incident.number} ${readableTitle(incident.title)} / ${view}`,
	);
	const navigate = useNavigate();
	useEscapeBack(useCallback(() => void navigate({ to: "/new" }), [navigate]));
	const now = useNow(30_000);
	const { toast } = useToast();
	const firing = firingWord(incident.alerts ?? [], now);
	// A chat started from Home is not an incident: no severity or firing (#1020 D10).
	const chat = isPlainChat(incident);
	const merged = incident.mergedInto;
	const exportReport = useMutation({
		...orpc.investigations.exportMarkdown.mutationOptions(),
		onSuccess: ({ filename, markdown }) => download(filename, markdown),
		onError: (error) =>
			toast({
				title: "Export failed",
				description: getErrorMessage(error),
				variant: "destructive",
			}),
	});

	useRightPanelControl(
		details
			? {
					open: details.open,
					toggle: details.onToggle,
					controls: "run-details",
					phone: true,
				}
			: null,
	);
	const flagged = !!details && !details.open && details.flagged > 0;
	const warned = !!details && !details.open && details.warns.length > 0;
	const moreLabel = [
		"Incident actions",
		...(flagged && details
			? [
					`${details.flagged} flagged ${details.flagged === 1 ? "item" : "items"}`,
				]
			: []),
		...(warned && details ? details.warns : []),
	].join(", ");
	const ctx: IncidentCtx = {
		id: incident.id,
		toggleDetails: () => details?.onToggle(),
		detailsLabel: details?.label ?? "Details",
		newConversation: () =>
			void navigate({
				to: "/incidents/$id/conversation",
				params: { id: incident.id },
				search: { thread: DRAFT },
			}),
		investigateAgain: () => onInvestigateAgain?.(),
		exportReport: () => reportRunId && exportReport.mutate({ id: reportRunId }),
		openMerged: () =>
			merged &&
			void navigate({
				to: "/incidents/$id/conversation",
				params: { id: merged.id },
			}),
		facts: {
			is: {
				hasRun: !!details,
				detailsOpen: !!details?.open,
				canInvestigateAgain: !!onInvestigateAgain,
				hasReport: !!reportRunId && !exportReport.isPending,
				merged: !!merged,
			},
		},
	};
	return (
		<Surface id="incident.header" ctx={ctx}>
			<header
				className="@container flex h-(--header-h) min-w-0 shrink-0 items-center gap-3 bg-surface-1 pr-3 pl-2 whitespace-nowrap"
				data-testid="incident-header"
				data-title-row
			>
				<Hint label="Back">
					<Button variant="text" size="icon" className="shrink-0" asChild>
						<Link to="/new" aria-label="Back" data-testid="incident-back">
							<ChevronLeft className="size-4" />
						</Link>
					</Button>
				</Hint>
				<h1 className="min-w-[104px] shrink truncate text-title">
					{!chat && <span className="sr-only">INC-{incident.number} </span>}
					<span data-testid="crumb-incident" {...fact("title")} dir="auto">
						{chat ? incident.title : readableTitle(incident.title)}
					</span>
				</h1>
				<span aria-hidden className="shrink-0 text-text-3 max-sm:hidden">
					/
				</span>
				<span
					className="shrink-0 text-body font-semibold max-sm:hidden"
					aria-current="page"
					data-testid="crumb-view"
				>
					{view}
				</span>
				{!chat && (
					<span
						className="shrink-0 rounded-control bg-surface-2 px-2 text-meta font-medium"
						style={{ color: `var(--sev-${incident.severity})` }}
						data-testid="header-severity"
						{...fact("severity")}
					>
						{SEVERITY_LABEL[incident.severity]}
					</span>
				)}
				{chat ? null : merged ? (
					<Link
						to="/incidents/$id/conversation"
						params={{ id: merged.id }}
						className="shrink-0 text-text-3 underline-offset-2 hover:text-text-1 hover:underline max-sm:hidden"
						data-testid="header-state"
						{...fact("status")}
					>
						Merged into INC-{merged.number}
					</Link>
				) : isIncidentEnded(incident.status) ? (
					<span
						className="shrink-0 text-text-3 max-sm:hidden"
						data-testid="header-state"
						{...fact("status")}
					>
						{INCIDENT_STATUS_LABEL[incident.status as IncidentStatus]}
					</span>
				) : (
					firing && (
						// By the header's width, not the window's: the open panel narrows it, and says what's firing (#1238).
						<span
							className={cn(
								"flex shrink-0 items-center gap-1.5 @max-2xl:hidden",
								firing.firing ? "text-danger" : "text-text-3",
							)}
							data-testid="header-firing"
							{...fact("firing")}
						>
							{firing.firing && (
								<span
									aria-hidden
									className="size-[7px] rounded-full bg-danger"
								/>
							)}
							{firing.text}
						</span>
					)
				)}
				<span className="flex-1" />
				{trailing}
				{runs.length > 1 && (
					<RunsMenu incidentId={incident.id} runs={runs} current={current} />
				)}
				<ThreadSection thread={thread}>
					{(lead) => (
						<SurfaceMore
							id="incident.header"
							ctx={ctx}
							lead={lead}
							align="end"
							trigger={
								<button
									type="button"
									aria-label={moreLabel}
									className="relative flex size-7 shrink-0 items-center justify-center rounded-control bg-surface-2 text-text-2 outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-3"
									data-testid="header-more"
								>
									<MoreHorizontal className="size-4" aria-hidden />
									{/* The details panel's flags stay in sight while it is shut. */}
									{flagged && (
										<span
											aria-hidden
											className="absolute top-[3px] right-[3px] size-[7px] rounded-full bg-danger"
											data-testid="details-flag"
										/>
									)}
									{warned && (
										<span
											aria-hidden
											className={cn(
												"absolute top-[3px] size-[7px] rounded-full bg-warn",
												flagged ? "right-[12px]" : "right-[3px]",
											)}
											data-testid="details-warn"
										/>
									)}
								</button>
							}
						/>
					)}
				</ThreadSection>
				<LayoutToggles />
			</header>
		</Surface>
	);
}

/** Stands in while no run is open, so the menu keeps its place in the tree. */
const NO_THREAD: MenuThread = {
	id: "",
	title: null,
	status: "completed",
	incidentId: null,
	scheduleId: null,
	repositoryId: null,
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
};

/**
 * The thread's own menu section, with its rename dialog; none without a thread.
 * One component for both: a remount when the run loads would close an open ⋯.
 */
function ThreadSection({
	thread,
	children,
}: {
	thread?: MenuThread;
	children: (lead: readonly SurfaceSection[]) => ReactNode;
}) {
	const { ctx, dialog } = useThreadCtx(thread ?? NO_THREAD);
	return (
		<>
			{children(thread ? [{ id: "thread.header", ctx }] : [])}
			{dialog}
		</>
	);
}
