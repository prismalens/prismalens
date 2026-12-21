// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, Lock, Pencil, Play, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { HostOnlyNote } from "@/components/schedules/HostOnlyNote";
import { ScheduleDialog } from "@/components/schedules/ScheduleDialog";
import {
	Facts,
	LatestNote,
	Note,
	TickRow,
} from "@/components/schedules/ScheduleParts";
import { whenText } from "@/components/schedules/schedule-time";
import { useOlderTicks } from "@/components/schedules/use-older-ticks";
import { Confirm } from "@/components/shared/Confirm";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { LayoutToggles } from "@/components/shell/LayoutToggles";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import { useToast } from "@/hooks/use-toast";
import {
	useDeleteSchedule,
	useRunScheduleNow,
	useSchedule,
	useSetScheduleEnabled,
} from "@/lib/api/hooks/use-schedules-orpc";
import {
	useThreadAskState,
	useThreadStatuses,
} from "@/lib/api/hooks/use-threads-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { runStatusInfo } from "@/lib/thread-status";

export const Route = createFileRoute("/_authenticated/schedules/$id")({
	component: ScheduleHistoryPage,
});

/** A schedule and every slot it decided, each linking to its run (#979). */
function ScheduleHistoryPage() {
	const { id } = Route.useParams();
	const { data, isLoading, error, refetch } = useSchedule(id);
	const navigate = useNavigate();
	const { toast } = useToast();
	const runNow = useRunScheduleNow();
	const toggle = useSetScheduleEnabled();
	const remove = useDeleteSchedule();
	const [editing, setEditing] = useState(false);
	const [duplicating, setDuplicating] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const older = useOlderTicks(id, (e) =>
		toast({
			title: "Could not load older runs",
			description: getErrorMessage(e),
			variant: "destructive",
		}),
	);
	usePageTitle(data?.schedule.name ?? "Schedule");

	const runStatuses = useThreadStatuses(
		[...(data?.ticks ?? []), ...older.ticks].flatMap((t) =>
			t.run ? [t.run.id] : [],
		),
	);
	const { statusFor } = useThreadAskState();
	if (isLoading) return <Loading />;
	if (error && !data) {
		const missing = (error as { code?: string }).code === "NOT_FOUND";
		return missing ? (
			<NotFound
				text="This schedule no longer exists."
				back={
					<Link to="/settings" search={{ tab: "triggers" }}>
						Triggers
					</Link>
				}
			/>
		) : (
			<Problem text={getErrorMessage(error)} onRetry={() => void refetch()} />
		);
	}
	if (!data) return null;
	const { schedule: s, ticks, canEdit, hostName } = data;
	const headerCtx = {
		href: `${window.location.origin}/schedules/${s.id}`,
		open: () => {},
		runNow: () => start(),
		setEnabled: (enabled: boolean) =>
			toggle.mutate(
				{ id: s.id, enabled },
				{
					onError: (e) =>
						toast({
							title: "Schedule not updated",
							description: getErrorMessage(e),
							variant: "destructive",
						}),
				},
			),
		edit: () => setEditing(true),
		duplicate: () => setDuplicating(true),
		remove: () => setDeleting(true),
		facts: {
			is: {
				enabled: s.enabled,
				editable: !!canEdit,
				busy: runNow.isPending || toggle.isPending || !!s.liveRunId,
				page: true,
			},
		},
	};
	const latest = ticks[0];
	const start = () =>
		runNow.mutate(
			{ id: s.id },
			{
				onError: (e) =>
					toast({
						title: "Not started",
						description: getErrorMessage(e),
						variant: "destructive",
					}),
			},
		);

	return (
		<div className="flex h-full min-h-0 flex-col">
			<Surface id="schedule.header" ctx={headerCtx}>
				<header
					data-title-row
					className="flex min-h-(--header-h) shrink-0 items-center gap-2 bg-surface-1 py-1.5 pr-3 pl-2"
				>
					<Button
						variant="ghost"
						size="icon-lg"
						aria-label="Back to Schedules"
						asChild
					>
						<Link to="/schedules">
							<ChevronLeft />
						</Link>
					</Button>
					<h1 className="min-w-0 flex-1 truncate text-title">{s.name}</h1>
					{canEdit ? (
						<>
							<Button
								variant="secondary"
								onClick={start}
								disabled={runNow.isPending || !!s.liveRunId}
							>
								<Play />
								<span className="max-sm:sr-only">Run now</span>
							</Button>
							<Button variant="secondary" onClick={() => setEditing(true)}>
								<Pencil />
								<span className="max-sm:sr-only">Edit</span>
							</Button>
							<SurfaceMore id="schedule.header" ctx={headerCtx} align="end" />
						</>
					) : (
						<span className="inline-flex items-center gap-1.5 text-meta text-text-3">
							<Lock className="size-3.5" />
							<span className="max-sm:sr-only">View only</span>
						</span>
					)}
					<LayoutToggles />
				</header>
			</Surface>

			<div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 @container">
				<div className="mx-auto grid max-w-(--reading-w) gap-5 pt-1">
					{!canEdit && <HostOnlyNote hostName={hostName} />}
					{!s.enabled && s.pausedReason && (
						<Note tone="warn" icon={<TriangleAlert />}>
							{s.pausedReason}
						</Note>
					)}
					{latest && (
						<LatestNote
							tick={latest}
							schedule={s}
							canEdit={canEdit}
							onRun={start}
						/>
					)}
					<Facts schedule={s} />
					<section>
						<h2 className="mb-1.5 ml-1 text-heading text-text-2">Runs</h2>
						{ticks.length === 0 ? (
							<p className="px-1 text-body text-text-3">
								No runs yet. The first is{" "}
								{whenText(s.nextRunAt) || "when you resume it"}.
							</p>
						) : (
							<div className="flex flex-col" data-testid="schedule-ticks">
								{[...ticks, ...older.ticks].map((t) => (
									<TickRow
										key={t.id}
										tick={t}
										info={
											t.run
												? statusFor(
														t.run.id,
														runStatuses.data?.statuses[t.run.id] ??
															runStatusInfo(t.run.status),
													)
												: undefined
										}
									/>
								))}
							</div>
						)}
						{!older.done && (older.cursor ?? data.nextCursor) && (
							<Button
								variant="ghost"
								className="mt-2"
								disabled={older.loading}
								onClick={() => older.more(older.cursor ?? data.nextCursor)}
							>
								Show older runs
							</Button>
						)}
					</section>
				</div>
			</div>

			{canEdit && (
				<>
					<ScheduleDialog
						open={editing}
						onOpenChange={setEditing}
						editing={s}
						canSetHostZone
					/>
					<ScheduleDialog
						open={duplicating}
						onOpenChange={setDuplicating}
						copyOf={s}
						canSetHostZone
					/>
					<Confirm
						open={deleting}
						onOpenChange={setDeleting}
						title={`Delete ${s.name}?`}
						description="Its runs stay where they are. Nothing runs on this schedule again."
						confirmLabel="Delete"
						onConfirm={async () => {
							await remove.mutateAsync({ id: s.id });
							await navigate({ to: "/schedules" });
						}}
					/>
				</>
			)}
		</div>
	);
}
